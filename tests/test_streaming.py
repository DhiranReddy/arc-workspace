"""Resource and disconnect boundaries without external model calls."""

import asyncio
import contextvars
import threading
from contextvars import ContextVar
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import anyio
import pytest

from app import model
from app.streaming import GenerationResponse


@pytest.fixture(autouse=True)
def configured_stub_provider(monkeypatch):
    """Transport tests stub the provider and therefore need no real API key."""
    monkeypatch.setattr(model, "configured", lambda: True)
    monkeypatch.setattr(model.settings, "model_provider", "anthropic")


def test_chunks_are_bounded_and_completion_is_explicit():
    outcome = {}
    with patch.object(model, "_stream_anthropic", return_value=iter(["x" * 10_000])):
        chunks = list(model.stream("system", "prompt", outcome=outcome))
    assert "".join(chunks) == "x" * 10_000
    assert max(map(len, chunks)) <= model._STREAM_CHUNK_CHARS
    assert outcome == {"complete": True}


def test_oversized_output_is_incomplete():
    outcome = {}
    with patch.object(
        model, "_stream_anthropic", return_value=iter(["x" * (model._STREAM_MAX_CHARS + 1)])
    ):
        assert list(model.stream("system", "prompt", outcome=outcome)) == []
    assert outcome == {"complete": False}


def test_request_context_reaches_the_producer():
    context = ContextVar("test_stream_context", default=None)
    token = context.set("project-specific")
    try:

        def produce(*_):
            yield context.get()

        with patch.object(model, "_stream_anthropic", produce):
            assert list(model.stream("system", "prompt")) == ["project-specific"]
    finally:
        context.reset(token)


def test_local_lock_wait_expires_without_loading_a_model():
    lock = threading.Lock()
    lock.acquire()
    slots = threading.BoundedSemaphore(1)
    fake_mlx = SimpleNamespace(load=MagicMock(), stream_generate=MagicMock())
    fake_sampler = SimpleNamespace(make_sampler=MagicMock())
    with (
        patch.dict("sys.modules", {"mlx_lm": fake_mlx, "mlx_lm.sample_utils": fake_sampler}),
        patch.object(model, "_one_at_a_time", lock),
        patch.object(model, "_stream_slots", slots),
        patch.object(model.settings, "model_provider", "local"),
        patch.object(model.settings, "model_timeout_seconds", 0.05),
        patch.object(model, "_loaded") as load,
    ):
        assert list(model.stream("system", "prompt")) == []
        # The producer checks at most every 100ms while waiting for this lock.
        assert slots.acquire(timeout=1)
        slots.release()
        load.assert_not_called()


def test_hosted_sdk_stream_is_closed_on_disconnect():
    cancelled, entered, released, finished = (threading.Event() for _ in range(4))
    client, answer = MagicMock(), MagicMock()
    client.messages.stream.return_value.__enter__.return_value = answer
    answer.close.side_effect = released.set

    def text():
        entered.set()
        assert released.wait(2)
        finished.set()
        yield "late text"

    answer.text_stream = text()

    def consume():
        # New background threads do not inherit ContextVars. Production jobs
        # must bind their project policy before reaching the model boundary.
        model.allow(True)
        list(model.stream("system", "prompt", cancelled=cancelled))

    with (
        patch("anthropic.Anthropic", return_value=client),
        patch.object(model.settings, "anthropic_api_key", "test-key"),
    ):
        consumer = threading.Thread(target=consume)
        consumer.start()
        assert entered.wait(1)
        cancelled.set()
        consumer.join(1)
        assert not consumer.is_alive()
        assert finished.wait(1)
    answer.close.assert_called_once()
    assert client.close.called


def test_nvidia_sdk_stream_is_closed_on_disconnect():
    cancelled, entered, released, finished = (threading.Event() for _ in range(4))

    class Answer:
        def __iter__(self):
            entered.set()
            assert released.wait(2)
            finished.set()
            yield SimpleNamespace(
                choices=[SimpleNamespace(delta=SimpleNamespace(content="late text"))]
            )

        def close(self):
            released.set()

    answer = Answer()
    client = MagicMock()
    client.chat.completions.create.return_value = answer

    def consume():
        model.allow(True)
        list(model.stream("system", "prompt", cancelled=cancelled))

    with (
        patch("openai.OpenAI", return_value=client),
        patch.object(model.settings, "model_provider", "nvidia"),
        patch.object(model.settings, "nvidia_api_key", "test-key"),
    ):
        consumer = threading.Thread(target=consume)
        consumer.start()
        assert entered.wait(1)
        cancelled.set()
        consumer.join(1)
        assert not consumer.is_alive()
        assert finished.wait(1)
    client.close.assert_called()


def test_closing_the_consumer_stops_a_backpressured_producer():
    closed = threading.Event()

    def produce(*_):
        try:
            while True:
                yield "x" * model._STREAM_CHUNK_CHARS
        finally:
            closed.set()

    outcome = {}
    with patch.object(model, "_stream_anthropic", produce):
        stream = model.stream("system", "prompt", outcome=outcome)
        assert next(stream)
        stream.close()
        assert closed.wait(1)
    assert outcome == {"complete": False}


def test_external_cancellation_closes_registered_provider_resources():
    cancelled, started, released, finished = (threading.Event() for _ in range(4))

    def produce(*_):
        model._active_stream.get().register(released.set)
        started.set()
        try:
            assert released.wait(2)
            yield "too late"
        finally:
            finished.set()

    outcome, received = {}, []

    def consume():
        model.allow(True)
        received.extend(model.stream("system", "prompt", cancelled=cancelled, outcome=outcome))

    with patch.object(model, "_stream_anthropic", produce):
        consumer = threading.Thread(target=consume)
        consumer.start()
        assert started.wait(1)
        cancelled.set()
        consumer.join(1)
        assert not consumer.is_alive()
        assert finished.wait(1)
    assert received == []
    assert outcome == {"complete": False}


def test_repeated_stream_cancellation_returns_workers_and_admission_slots_to_baseline():
    slots = threading.BoundedSemaphore(1)
    baseline = sum(thread.name == "arc-model-stream" for thread in threading.enumerate())
    with (
        patch.object(model, "_stream_slots", slots),
        patch.object(model, "_stream_anthropic") as provider,
    ):
        for _ in range(8):
            cancelled, started, released, finished = (threading.Event() for _ in range(4))

            def produce(*_):
                model._active_stream.get().register(released.set)
                started.set()
                try:
                    assert released.wait(1)
                    yield "late text"
                finally:
                    finished.set()

            provider.side_effect = produce

            def consume():
                model.allow(True)
                list(model.stream("system", "prompt", cancelled=cancelled))

            consumer = threading.Thread(target=consume)
            consumer.start()
            assert started.wait(1)
            cancelled.set()
            consumer.join(1)
            assert not consumer.is_alive()
            assert finished.wait(1)
            assert slots.acquire(timeout=1)
            slots.release()

    assert sum(thread.name == "arc-model-stream" for thread in threading.enumerate()) == baseline


def test_timed_out_worker_keeps_its_slot_until_it_actually_exits():
    release, finished = threading.Event(), threading.Event()
    slots = threading.BoundedSemaphore(1)

    def produce(*_):
        try:
            release.wait(2)
            yield "late"
        finally:
            finished.set()

    with (
        patch.object(model, "_stream_anthropic", produce),
        patch.object(model, "_stream_slots", slots),
        patch.object(model.settings, "model_timeout_seconds", 0.05),
    ):
        try:
            assert list(model.stream("system", "prompt")) == []
            assert not slots.acquire(blocking=False)
            assert list(model.stream("system", "prompt")) == []
        finally:
            release.set()
            assert finished.wait(1)
        assert slots.acquire(timeout=1)
        slots.release()


@pytest.mark.parametrize("asgi_version", ["2.0", "2.4"])
def test_asgi_disconnect_stops_waiting_generation_and_closes_iterator(asgi_version):
    cancelled, started, closed = (threading.Event() for _ in range(3))

    def events():
        try:
            started.set()
            assert cancelled.wait(2)
            yield b"late"
        finally:
            closed.set()

    async def exercise():
        async def receive():
            while not started.is_set():
                await asyncio.sleep(0.001)
            return {"type": "http.disconnect"}

        async def send(_):
            pass

        await asyncio.wait_for(
            GenerationResponse(events(), cancelled)(
                {"type": "http", "asgi": {"spec_version": asgi_version}}, receive, send
            ),
            1,
        )

    asyncio.run(exercise())
    assert cancelled.is_set()
    assert closed.is_set()


SEEN: ContextVar[str] = ContextVar("seen", default="lost")


def test_each_step_runs_in_the_context_the_endpoint_built_it_in() -> None:
    # As in production: the endpoint sets model.allow on a pool thread and
    # builds the response there; Starlette then steps it from another thread
    # whose context never saw that. Every streamed answer fell back to rules.
    def endpoint():
        SEEN.set("kept")
        return GenerationResponse((SEEN.get() for _ in range(1)), threading.Event())

    built = []
    builder = threading.Thread(
        target=lambda: built.append(contextvars.copy_context().run(endpoint))
    )
    builder.start()
    builder.join()

    async def first():
        return await anext(built[0].body_iterator)

    stepped = []
    stepper = threading.Thread(target=lambda: stepped.append(anyio.run(first)))
    stepper.start()
    stepper.join()
    assert stepped == ["kept"]
