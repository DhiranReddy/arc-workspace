"""Hosted model calls: request shapes, and every way they can fail.

app/planner.py and app/narrator.py are tested elsewhere with the model stubbed
out. This covers the part that stub replaces, so a wrong parameter or an
unhandled response shape is caught here rather than in production.
"""

import json
import logging
import threading
import time
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import pytest

from app import model, narrator, planner


def fake_client(blocks=None, stop_reason='end_turn'):
    """A stand-in for anthropic.Anthropic that records how it was called."""
    response = SimpleNamespace(
        content=blocks if blocks is not None else [SimpleNamespace(type='text', text='ok')],
        stop_reason=stop_reason,
        stop_details=None,
    )
    client = MagicMock()
    client.messages.create.return_value = response
    return client


def call_ask(module, facts='{}', **kwargs):
    client = fake_client(**kwargs)
    with (
        patch.object(model.settings, 'model_provider', 'anthropic'),
        patch.object(model.settings, 'anthropic_api_key', 'sk-ant-test'),
        patch('anthropic.Anthropic', return_value=client),
    ):
        result = module._ask(facts) if module is planner else module._generate(facts)
    return result, client


def test_nvidia_uses_the_openai_compatible_chat_api_and_closes_the_client() -> None:
    client = MagicMock()
    client.chat.completions.create.return_value = SimpleNamespace(
        choices=[
            SimpleNamespace(
                finish_reason="stop",
                message=SimpleNamespace(content="NVIDIA answer"),
            )
        ]
    )
    with (
        patch.object(model.settings, "nvidia_api_key", "nvapi-test"),
        patch.object(model.settings, "nvidia_model", "nvidia/test-model"),
        patch.object(model.settings, "model_timeout_seconds", 17.0),
        patch.object(model.settings, "model_max_retries", 1),
        patch("openai.OpenAI", return_value=client) as constructor,
    ):
        assert model._ask_nvidia("system", "prompt", 240) == "NVIDIA answer"

    assert constructor.call_args.kwargs == {
        "api_key": "nvapi-test",
        "base_url": "https://integrate.api.nvidia.com/v1",
        "timeout": 17.0,
        "max_retries": 1,
    }
    assert client.chat.completions.create.call_args.kwargs == {
        "model": "nvidia/test-model",
        # Raised to the floor: reasoning must not starve a short answer.
        "max_tokens": 2048,
        "messages": [
            {"role": "system", "content": "system"},
            {"role": "user", "content": "prompt"},
        ],
        "extra_body": {"chat_template_kwargs": {"enable_thinking": False}},
    }
    client.close.assert_called_once()


def test_nvidia_answers_without_the_reasoning_before_them() -> None:
    client = MagicMock()
    client.chat.completions.create.return_value = SimpleNamespace(
        choices=[
            SimpleNamespace(
                finish_reason="stop",
                message=SimpleNamespace(content='<think>a {draft} idea</think>\n{"title": "x"}'),
            )
        ]
    )
    with (
        patch.object(model.settings, "nvidia_api_key", "nvapi-test"),
        patch("openai.OpenAI", return_value=client),
    ):
        assert model._ask_nvidia("system", "prompt", 700) == '{"title": "x"}'


def test_nvidia_requires_a_key_and_rejects_truncated_output() -> None:
    with (
        patch.object(model.settings, "nvidia_api_key", None),
        patch("openai.OpenAI") as constructor,
    ):
        assert model._ask_nvidia("system", "prompt", 20) is None
    constructor.assert_not_called()

    client = MagicMock()
    client.chat.completions.create.return_value = SimpleNamespace(
        choices=[
            SimpleNamespace(
                finish_reason="length",
                message=SimpleNamespace(content='{"partial":'),
            )
        ]
    )
    with (
        patch.object(model.settings, "nvidia_api_key", "nvapi-test"),
        patch("openai.OpenAI", return_value=client),
    ):
        assert model._ask_nvidia("system", "prompt", 20) is None


def test_model_dispatches_to_nvidia_when_selected() -> None:
    with (
        patch.object(model.settings, "model_provider", "nvidia"),
        patch.object(model.settings, "nvidia_api_key", "nvapi-test"),
        patch.object(model, "_ask_nvidia", return_value="answer") as ask_nvidia,
    ):
        assert model.ask("system", "prompt", max_tokens=123) == "answer"

    ask_nvidia.assert_called_once_with("system", "prompt", 123)


# -- the request ---------------------------------------------------------

def test_the_planner_asks_the_model_we_intend_with_thinking_on() -> None:
    _, client = call_ask(planner)
    sent = client.messages.create.call_args.kwargs

    assert sent['model'] == 'claude-opus-5'
    # Sizing work and matching it to people is judgement, so thinking is on.
    assert sent['thinking'] == {'type': 'adaptive'}
    assert sent['messages'] == [{'role': 'user', 'content': '{}'}]
    assert 'JSON' in sent['system']


def test_the_narrative_runs_at_low_effort_because_the_reasoning_is_done() -> None:
    narrator._generate.cache_clear()
    _, client = call_ask(narrator)
    sent = client.messages.create.call_args.kwargs

    assert sent['model'] == 'claude-opus-5'
    assert sent['output_config'] == {'effort': 'low'}


# -- reading the reply ---------------------------------------------------

def test_json_wrapped_in_a_fence_is_still_read() -> None:
    fenced = '```json\n{"assignments": []}\n```'
    result, _ = call_ask(planner, blocks=[SimpleNamespace(type='text', text=fenced)])

    assert json.loads(result) == {'assignments': []}


def test_thinking_blocks_are_not_mistaken_for_the_answer() -> None:
    blocks = [
        SimpleNamespace(type='thinking', thinking='weighing the options'),
        SimpleNamespace(type='text', text='{"assignments": []}'),
    ]
    result, _ = call_ask(planner, blocks=blocks)

    assert result == '{"assignments": []}'


@pytest.mark.parametrize('module', [planner, narrator], ids=['planner', 'narrator'])
def test_a_refusal_falls_back_rather_than_being_treated_as_content(module) -> None:
    if module is narrator:
        narrator._generate.cache_clear()
    result, _ = call_ask(module, stop_reason='refusal')

    assert result is None


def test_provider_refusal_details_never_reach_logs(caplog) -> None:
    client = fake_client(stop_reason='refusal')
    client.messages.create.return_value.stop_details = 'private prompt marker'
    with (
        patch.object(model.settings, 'anthropic_api_key', 'sk-ant-test'),
        patch('anthropic.Anthropic', return_value=client),
        caplog.at_level(logging.WARNING, logger='app.model'),
    ):
        assert model._ask_anthropic('system', 'prompt', 20) is None

    assert 'private prompt marker' not in caplog.text
    assert 'The model refused the request' in caplog.text


@pytest.mark.parametrize('module', [planner, narrator], ids=['planner', 'narrator'])
def test_a_failed_call_falls_back_instead_of_raising(module) -> None:
    if module is narrator:
        narrator._generate.cache_clear()
    client = MagicMock()
    client.messages.create.side_effect = RuntimeError('overloaded')
    with (
        patch.object(model.settings, 'anthropic_api_key', 'sk-ant-test'),
        patch('anthropic.Anthropic', return_value=client),
    ):
        result = module._ask('{}') if module is planner else module._generate('{}')

    assert result is None


@pytest.mark.parametrize('module', [planner, narrator], ids=['planner', 'narrator'])
def test_no_api_key_means_no_call_at_all(module) -> None:
    if module is narrator:
        narrator._generate.cache_clear()
    with (
        patch.object(model.settings, 'anthropic_api_key', None),
        patch('anthropic.Anthropic') as constructor,
    ):
        result = module._ask('{}') if module is planner else module._generate('{}')

    assert result is None
    assert not constructor.called


def test_disabled_ai_capability_never_calls_a_configured_provider() -> None:
    model.allow(True, "rules-only-project")
    try:
        with (
            patch.object(model.settings, "ai_enabled", False),
            patch.object(model.settings, "anthropic_api_key", "sk-ant-test"),
            patch("anthropic.Anthropic") as constructor,
        ):
            assert model.configured() is False
            assert model.ask("system", "prompt") is None
            assert list(model.stream("system", "prompt")) == []

        assert not constructor.called
    finally:
        model.allow(False)


def test_an_empty_reply_is_treated_as_no_answer() -> None:
    result, _ = call_ask(planner, blocks=[SimpleNamespace(type='text', text='   ')])
    assert result is None


def test_a_malformed_reply_falls_back_instead_of_raising() -> None:
    result, _ = call_ask(planner, blocks=[SimpleNamespace(unexpected='shape')])
    assert result is None


def test_hosted_calls_have_bounded_time_retries_and_output() -> None:
    client = fake_client()
    with (
        patch.object(model.settings, 'anthropic_api_key', 'sk-ant-test'),
        patch.object(model.settings, 'model_timeout_seconds', 17.0),
        patch.object(model.settings, 'model_max_retries', 1),
        patch.object(model.settings, 'model_max_output_tokens', 800),
        patch('anthropic.Anthropic', return_value=client) as constructor,
    ):
        assert model.ask('system', 'prompt', max_tokens=4000) == 'ok'

    assert constructor.call_args.kwargs == {
        'api_key': 'sk-ant-test', 'timeout': 17.0, 'max_retries': 1,
    }
    assert client.messages.create.call_args.kwargs['max_tokens'] == 800


def test_truncated_non_streaming_provider_answer_is_rejected_for_rules_fallback() -> None:
    client = fake_client(blocks=[SimpleNamespace(type='text', text='{"partial":')])
    client.messages.create.return_value.stop_reason = 'max_tokens'
    with (
        patch.object(model.settings, 'anthropic_api_key', 'sk-ant-test'),
        patch('anthropic.Anthropic', return_value=client),
    ):
        assert model._ask_anthropic('system', 'prompt', 40) is None


def test_truncated_hosted_stream_is_marked_incomplete_after_final_chunk() -> None:
    final = SimpleNamespace(stop_reason='max_tokens')

    class Answer:
        text_stream = iter(['{"partial":'])

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return False

        def get_final_message(self):
            return final

        def close(self):
            pass

    messages = SimpleNamespace(stream=lambda **_kwargs: Answer())
    client = SimpleNamespace(messages=messages, close=lambda: None)
    with (
        patch.object(model.settings, 'anthropic_api_key', 'sk-ant-test'),
        patch('anthropic.Anthropic', return_value=client),
    ):
        stream = model._stream_anthropic('system', 'prompt', 40)
        assert next(stream) == '{"partial":'
        with pytest.raises(RuntimeError, match='output limit'):
            next(stream)


@pytest.mark.parametrize(
    ('responses', 'expected'),
    [
        ([SimpleNamespace(text='complete', finish_reason='stop')], 'complete'),
        ([SimpleNamespace(text='partial', finish_reason='length')], None),
    ],
)
def test_non_streamed_local_answers_reject_output_limit(responses, expected) -> None:
    local = SimpleNamespace()
    with (
        patch.object(model.settings, 'local_model_max_tokens', 100),
        patch('app.model._loaded', return_value=(local, local, 'chat')),
    ):
        result = model._generate_locally(
            'system',
            'prompt',
            200,
            MagicMock(),
            lambda *_args, **_kwargs: iter(responses),
            lambda **_kwargs: 'sampler',
        )
    assert result == expected


def test_oversized_input_never_reaches_the_provider() -> None:
    with (
        patch.object(model.settings, 'anthropic_api_key', 'sk-ant-test'),
        patch.object(model.settings, 'model_max_input_chars', 1000),
        patch('anthropic.Anthropic') as constructor,
    ):
        assert model.ask('system', 'x' * 1000) is None
    assert not constructor.called


def test_a_hung_stream_returns_at_the_configured_deadline() -> None:
    def hung(*_args):
        time.sleep(1)
        yield 'too late'

    with (
        patch.object(model.settings, 'model_provider', 'anthropic'),
        patch.object(model.settings, 'anthropic_api_key', 'sk-ant-test'),
        patch.object(model.settings, 'model_timeout_seconds', 0.05),
        patch('app.model._stream_anthropic', side_effect=hung),
    ):
        started = time.monotonic()
        assert list(model.stream('system', 'prompt')) == []
        assert time.monotonic() - started < 0.5


def test_a_timed_out_stream_signals_the_producer_to_stop() -> None:
    stopped = threading.Event()

    def producer(*_args):
        try:
            while True:
                yield 'piece'
        finally:
            stopped.set()

    with (
        patch.object(model.settings, 'model_provider', 'anthropic'),
        patch.object(model.settings, 'anthropic_api_key', 'sk-ant-test'),
        patch.object(model.settings, 'model_timeout_seconds', 0.05),
        patch('app.model._stream_anthropic', side_effect=producer),
    ):
        list(model.stream('system', 'prompt'))
    assert stopped.wait(0.5)


def test_the_narrative_is_asked_for_once_per_distinct_sprint_state() -> None:
    """The dashboard re-renders constantly; each render must not cost a call."""
    narrator._generate.cache_clear()
    client = fake_client(blocks=[SimpleNamespace(type='text', text='All on track.')])
    with (
        patch.object(model.settings, 'anthropic_api_key', 'sk-ant-test'),
        patch('anthropic.Anthropic', return_value=client),
    ):
        first = narrator._generate('{"sprint": "06"}')
        again = narrator._generate('{"sprint": "06"}')
        changed = narrator._generate('{"sprint": "07"}')

    assert first == again == 'All on track.'
    assert changed == 'All on track.'
    assert client.messages.create.call_count == 2  # not 3


# -- which model answers -------------------------------------------------

def test_the_provider_decides_who_answers_and_what_it_is_called() -> None:
    with patch.object(model.settings, 'model_provider', 'nvidia'):
        assert model.name() == model.settings.nvidia_model
        with patch.object(model.settings, 'nvidia_api_key', None):
            assert model.available() is False

    with patch.object(model.settings, 'model_provider', 'anthropic'):
        assert model.name() == 'claude-opus-5'
        with patch.object(model.settings, 'anthropic_api_key', None):
            assert model.available() is False
            assert model.ask('system', 'prompt') is None

    with patch.object(model.settings, 'model_provider', 'local'):
        assert model.name() == 'Qwen2.5-7B-Instruct-4bit (local)'
        # A local model needs no key to be available.
        with patch.object(model.settings, 'anthropic_api_key', None):
            assert model.available() is True


def test_model_health_evicts_old_project_rows_at_a_fixed_bound() -> None:
    previous = model._health
    try:
        model._health = model.OrderedDict()
        model._MAX_HEALTH_PROJECTS = 2
        model._record("first", True, 0)
        model._record("second", True, 0)
        model._record("first", True, 0)
        model._record("third", False, 0)

        assert list(model._health) == ["first", "third"]
        assert model.health("first")["calls"] == 2
        assert model.health("second")["calls"] == 0
        assert model.health("third")["fallbacks"] == 1
    finally:
        model._health = previous
        model._MAX_HEALTH_PROJECTS = 1000


def test_a_local_model_is_asked_plainly_and_capped() -> None:
    with (
        patch.object(model.settings, 'model_provider', 'local'),
        patch.object(model.settings, 'local_model_max_tokens', 800),
        patch('app.model._ask_local', return_value='answered') as local,
    ):
        answer = model.ask('system', 'prompt', max_tokens=4000, thinking={'type': 'adaptive'})

    # Anthropic's options mean nothing here, so they are not passed on.
    assert answer == 'answered'
    assert local.call_args.args == ('system', 'prompt', 4000)


def test_the_local_model_falls_back_rather_than_raising() -> None:
    # A stand-in for mlx_lm, which exists only on a Mac that installed it --
    # patching the real one made this test pass there and fail everywhere else.
    broken = SimpleNamespace(load=MagicMock(side_effect=RuntimeError('no weights here')))
    with (
        patch.object(model.settings, 'model_provider', 'local'),
        patch.object(model, '_local', ()),
        patch.dict('sys.modules', {'mlx_lm': broken, 'mlx_lm.sample_utils': SimpleNamespace()}),
    ):
        assert model.ask('system', 'prompt') is None


def test_the_local_model_not_installed_falls_back_rather_than_raising() -> None:
    # Which is the case on Linux, in Docker, and on any machine without MLX.
    with (
        patch.object(model.settings, 'model_provider', 'local'),
        patch.dict('sys.modules', {'mlx_lm': None}),
    ):
        assert model.ask('system', 'prompt') is None
