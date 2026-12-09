"""Where a model call goes: NVIDIA, Anthropic, or a model running on this machine.

One door for all four callers -- the planner, the narrator, the work memory and
the reviews -- so a team can try the product with a local model and see real
written output without an API key, and `generated_by` always says which model
actually answered.

The local provider runs a Hugging Face model through MLX on Apple silicon. It
is for trying things out: a 3B model follows instructions far less reliably
than Opus, so the guardrails that re-check every answer matter more, not less.
Everything still falls back to the rule-based path when no model answers.
"""

import functools
import logging
import queue
import threading
import time
from collections import OrderedDict
from collections.abc import Iterator
from contextvars import ContextVar, copy_context
from datetime import UTC, datetime
from uuid import UUID

from .config import settings

logger = logging.getLogger(__name__)

# Loaded once, on the first local call: reading the weights takes a few seconds.
_local: tuple = ()
# One answer at a time. MLX is not safe to call from two threads at once, and
# the endpoints run in a pool of them.
# ponytail: requests queue behind one another; a server with several people
# asking at once wants a hosted model.
_one_at_a_time = threading.Lock()
_STREAM_QUEUE_SIZE = 32
_STREAM_CHUNK_CHARS = 4096
_STREAM_MAX_CHARS = 128_000
_stream_slots = threading.BoundedSemaphore(settings.model_max_concurrent_streams)
_active_stream: ContextVar = ContextVar("active_model_stream", default=None)


class _StreamControl:
    def __init__(self, deadline, cancelled=None):
        self.deadline = deadline
        self.cancelled = cancelled
        self.stop = threading.Event()
        self.lock = threading.Lock()
        self.closers = []

    def stopped(self):
        return (
            self.stop.is_set()
            or (self.cancelled is not None and self.cancelled.is_set())
            or (time.monotonic() >= self.deadline)
        )

    def register(self, close):
        with self.lock:
            if not self.stopped():
                self.closers.append(close)
                return
        close()

    def cancel(self):
        with self.lock:
            self.stop.set()
            closers, self.closers = self.closers, []
        for close in reversed(closers):
            try:
                close()
            except Exception as error:
                logger.warning("Model stream cleanup failed (%s)", type(error).__name__)


# Whether the project this work is for lets the model write. This starts
# fail-closed: a route or background job must bind a project policy before it
# can call a provider. That prevents a newly added asynchronous path from
# silently bypassing a project's Rules-mode choice.
_allowed: ContextVar[bool] = ContextVar("model_allowed", default=False)
_project: ContextVar[str | None] = ContextVar("model_project", default=None)
_scope: ContextVar[tuple[str, str] | None] = ContextVar("model_scope", default=None)
_health_lock = threading.Lock()
_MAX_HEALTH_PROJECTS = 1000
_health: OrderedDict[str, dict] = OrderedDict()
_cache_lock = threading.Lock()
_cache_generation = 0
_scope_slots_lock = threading.Lock()
_scope_active: dict[str, int] = {}


def allow(
    allowed: bool,
    project_id: UUID | str | None = None,
    organization_id: UUID | str | None = None,
) -> None:
    _allowed.set(allowed)
    _project.set(str(project_id) if project_id else None)
    if organization_id:
        _scope.set(("organization", str(organization_id)))
    elif project_id:
        # Personal/standalone projects still receive a durable budget; they
        # simply cannot be charged to an organization that does not exist.
        _scope.set(("project", str(project_id)))
    else:
        _scope.set(None)


def _acquire_scope_slot(scope: tuple[str, str] | None) -> None:
    """Bound concurrent provider work per durable usage scope.

    The selected release topology permits one app process. The in-memory
    active counter therefore covers every request in the supported runtime,
    while request/token totals are persisted by the store across restarts.
    """
    if scope is None:
        return
    key = f"{scope[0]}:{scope[1]}"
    with _scope_slots_lock:
        active = _scope_active.get(key, 0)
        if active >= settings.ai_scope_max_concurrent_calls:
            from fastapi import HTTPException

            raise HTTPException(
                status_code=429,
                detail="This workspace has reached its concurrent AI request limit.",
                headers={"Retry-After": "1"},
            )
        _scope_active[key] = active + 1


def _release_scope_slot(scope: tuple[str, str] | None) -> None:
    if scope is None:
        return
    key = f"{scope[0]}:{scope[1]}"
    with _scope_slots_lock:
        active = _scope_active.get(key, 0)
        if active <= 1:
            _scope_active.pop(key, None)
        else:
            _scope_active[key] = active - 1


def _reserve_scope_usage(scope: tuple[str, str] | None, input_chars: int, max_tokens: int) -> bool:
    """Reserve persisted usage before an external provider sees the prompt."""
    if scope is None:
        # Direct unit calls without a bound project deliberately retain the
        # historical no-provider-accounting behavior. Routes and jobs bind a
        # project through ``allow`` before invoking a model function.
        return False
    from .store import store

    store.reserve_ai_usage(UUID(scope[1]), scope[0], input_chars, max_tokens)
    return True


def _settle_scope_usage(scope: tuple[str, str] | None, success: bool, elapsed: float) -> None:
    if scope is None:
        return
    from .store import store

    store.settle_ai_usage(UUID(scope[1]), scope[0], success, elapsed)


def reset_scope_limits() -> None:
    """Clear only transient per-process concurrency state (used by tests)."""
    with _scope_slots_lock:
        _scope_active.clear()


def _record(project_id: str | None, success: bool, elapsed: float) -> None:
    """Record operational metadata only; prompts and answers never enter telemetry."""
    if not project_id:
        return
    with _health_lock:
        row = _health.get(project_id)
        if row is None:
            row = {"calls": 0, "successes": 0, "fallbacks": 0, "total_latency_ms": 0.0}
            _health[project_id] = row
        else:
            _health.move_to_end(project_id)
        row["calls"] += 1
        row["successes" if success else "fallbacks"] += 1
        row["total_latency_ms"] += elapsed * 1000
        row["last_call_at"] = datetime.now(UTC).isoformat()
        while len(_health) > _MAX_HEALTH_PROJECTS:
            _health.popitem(last=False)


def health(project_id: UUID | str) -> dict:
    """Aggregate health since this server process started, with no work content."""
    with _health_lock:
        row = dict(_health.get(str(project_id), {}))
    calls = int(row.get("calls", 0))
    return {
        "calls": calls,
        "successes": int(row.get("successes", 0)),
        "fallbacks": int(row.get("fallbacks", 0)),
        "average_latency_ms": round(row.get("total_latency_ms", 0.0) / calls) if calls else 0,
        "last_call_at": row.get("last_call_at"),
        "scope": "since server start",
    }


def cached(maxsize: int):
    """Cache successful answers by policy and model config, never fallbacks.

    A provider outage must not cache ``None`` (or an empty query expansion)
    indefinitely: the next request should be able to use a recovered provider.
    """

    def wrap(function):
        @functools.lru_cache(maxsize=maxsize)
        def keyed(allowed: bool, scope: tuple, generation: int, *args):
            del scope, generation  # They partition entries; the function uses live config.
            return function(*args)

        @functools.wraps(function)
        def call(*args):
            global _cache_generation
            with _cache_lock:
                generation = _cache_generation
            scope = (
                settings.model_provider,
                settings.nvidia_model,
                settings.anthropic_model,
                settings.local_model,
                settings.model_max_input_chars,
                settings.model_max_output_tokens,
                configured(),
            )
            allowed = _allowed.get()
            value = keyed(allowed, scope, generation, *args)
            if allowed and (value is None or isinstance(value, frozenset) and not value):
                with _cache_lock:
                    if generation == _cache_generation:
                        _cache_generation += 1
            return value

        def clear():
            global _cache_generation
            keyed.cache_clear()
            with _cache_lock:
                _cache_generation += 1

        call.cache_clear = clear
        return call

    return wrap


def name() -> str:
    """What to attribute an answer to, for `generated_by`."""
    if settings.model_provider == "local":
        return f"{settings.local_model.split('/')[-1]} (local)"
    if settings.model_provider == "nvidia":
        return settings.nvidia_model
    return settings.anthropic_model


def configured() -> bool:
    """Whether this server has a model at all, whatever a project chose."""
    if not settings.ai_enabled:
        return False
    if settings.model_provider == "local":
        return True
    if settings.model_provider == "nvidia":
        return bool(settings.nvidia_api_key)
    return bool(settings.anthropic_api_key)


def available() -> bool:
    return _allowed.get() and configured()


def _within_budget(system: str, prompt: str) -> bool:
    """Reject unexpectedly large assembled prompts instead of silently billing for them."""
    size = len(system) + len(prompt)
    if size <= settings.model_max_input_chars:
        return True
    logger.warning(
        "Model input exceeded the configured character budget (%d > %d); answering from rules",
        size,
        settings.model_max_input_chars,
    )
    return False


def _output_budget(requested: int) -> int:
    return min(max(1, requested), settings.model_max_output_tokens)


def ask(system: str, prompt: str, max_tokens: int = 1000, **options) -> str | None:
    """One model call, or None when there is no model or it could not answer.

    `options` are provider-specific; NVIDIA and the local provider ignore
    Anthropic-only options they cannot map.
    """
    if not _allowed.get():
        return None
    project_id = _project.get()
    started = time.monotonic()
    if not _within_budget(system, prompt):
        _record(project_id, False, time.monotonic() - started)
        return None
    max_tokens = _output_budget(max_tokens)
    scope = _scope.get()
    provider_configured = configured()
    if not provider_configured:
        _record(project_id, False, time.monotonic() - started)
        return None
    if provider_configured:
        _acquire_scope_slot(scope)
    reserved = False
    answer = None
    try:
        if provider_configured:
            reserved = _reserve_scope_usage(scope, len(system) + len(prompt), max_tokens)
        if settings.model_provider == "local":
            answer = _ask_local(system, prompt, max_tokens)
        elif settings.model_provider == "nvidia":
            answer = _ask_nvidia(system, prompt, max_tokens)
        else:
            answer = _ask_anthropic(system, prompt, max_tokens, **options)
        return answer
    finally:
        elapsed = time.monotonic() - started
        _record(project_id, bool(answer), elapsed)
        if reserved:
            _settle_scope_usage(scope, bool(answer), elapsed)
        if provider_configured:
            _release_scope_slot(scope)


# Nemotron reasons before it answers, and the reasoning counts against
# max_tokens: a 700-token story draft ran out before a word of JSON came back,
# so drafting, retros and notes all fell back to rules while the 4000-token
# callers worked. Every prompt here asks for a short structured answer, so
# reasoning is switched off, and the floor covers a model that ignores that.
_NVIDIA_MIN_OUTPUT_TOKENS = 2048


def _nvidia_request(system: str, prompt: str, max_tokens: int) -> dict:
    return {
        "model": settings.nvidia_model,
        "max_tokens": max(
            max_tokens, min(_NVIDIA_MIN_OUTPUT_TOKENS, settings.model_max_output_tokens)
        ),
        "messages": [
            {"role": "system", "content": system},
            {"role": "user", "content": prompt},
        ],
        "extra_body": {"chat_template_kwargs": {"enable_thinking": False}},
    }


def _without_reasoning(text) -> str | None:
    """The answer, without a <think> block a reasoning model put before it."""
    if not isinstance(text, str):
        return None
    text = text.rsplit("</think>", 1)[-1].strip()
    return text or None


def _ask_nvidia(system: str, prompt: str, max_tokens: int) -> str | None:
    if not settings.nvidia_api_key:
        return None
    try:
        from openai import OpenAI
    except ImportError:
        logger.info("openai is not installed; answering from rules")
        return None
    try:
        client = OpenAI(
            api_key=settings.nvidia_api_key,
            base_url="https://integrate.api.nvidia.com/v1",
            timeout=settings.model_timeout_seconds,
            max_retries=settings.model_max_retries,
        )
        try:
            response = client.chat.completions.create(**_nvidia_request(system, prompt, max_tokens))
        finally:
            client.close()
        choices = getattr(response, "choices", [])
        if not choices:
            return None
        choice = choices[0]
        if getattr(choice, "finish_reason", None) == "length":
            logger.warning("The NVIDIA model response reached its output limit")
            return None
        text = _without_reasoning(getattr(getattr(choice, "message", None), "content", None))
        if not text:
            logger.warning("The NVIDIA model returned no answer text")
        return text
    except Exception as error:
        logger.warning(
            "The NVIDIA model call failed (%s); answering from rules", type(error).__name__
        )
        return None


def _ask_anthropic(system: str, prompt: str, max_tokens: int, **options) -> str | None:
    if not settings.anthropic_api_key:
        return None
    try:
        import anthropic
    except ImportError:
        logger.info("anthropic is not installed; answering from rules")
        return None
    try:
        client = anthropic.Anthropic(
            api_key=settings.anthropic_api_key,
            timeout=settings.model_timeout_seconds,
            max_retries=settings.model_max_retries,
        )
        response = client.messages.create(
            model=settings.anthropic_model,
            max_tokens=max_tokens,
            system=system,
            messages=[{"role": "user", "content": prompt}],
            **options,
        )
        stop_reason = getattr(response, "stop_reason", None)
        if stop_reason == "refusal":
            logger.warning("The model refused the request")
            return None
        if stop_reason == "max_tokens":
            logger.warning("The model response reached its output limit")
            return None
        text = "".join(
            block.text
            for block in getattr(response, "content", [])
            if getattr(block, "type", None) == "text"
            and isinstance(getattr(block, "text", None), str)
        ).strip()
        return text or None
    except Exception as error:
        logger.warning("The model call failed (%s); answering from rules", type(error).__name__)
        return None


def _ask_local(system: str, prompt: str, max_tokens: int) -> str | None:
    try:
        from mlx_lm import load, stream_generate
        from mlx_lm.sample_utils import make_sampler
    except ImportError:
        logger.warning("MODEL_PROVIDER=local needs mlx-lm (pip install mlx-lm) on Apple silicon")
        return None
    try:
        if not _one_at_a_time.acquire(timeout=settings.model_timeout_seconds):
            return None
        try:
            return _generate_locally(
                system, prompt, max_tokens, load, stream_generate, make_sampler
            )
        finally:
            _one_at_a_time.release()
    except Exception as error:
        logger.warning("The local model failed (%s); answering from rules", type(error).__name__)
        return None


def _loaded(load, system: str, prompt: str) -> tuple:
    """The local model, its tokenizer, and the conversation as it reads it."""
    global _local
    if not _local:
        logger.info("Loading %s -- the first answer waits for this", settings.local_model)
        _local = load(settings.local_model)
    model, tokenizer = _local
    chat = tokenizer.apply_chat_template(
        [{"role": "system", "content": system}, {"role": "user", "content": prompt}],
        add_generation_prompt=True,
        tokenize=False,
    )
    return model, tokenizer, chat


def _generate_locally(
    system, prompt, max_tokens, load, stream_generate, make_sampler
) -> str | None:
    model, tokenizer, chat = _loaded(load, system, prompt)
    generation = stream_generate(
        model,
        tokenizer,
        prompt=chat,
        # A small model is slow and rambles; this is a ceiling, not a target.
        max_tokens=min(max_tokens, settings.local_model_max_tokens),
        sampler=make_sampler(temp=0.2),
    )
    parts = []
    try:
        for response in generation:
            if getattr(response, "finish_reason", None) in {"length", "max_tokens"}:
                logger.warning("Local model response reached its output limit")
                return None
            text = getattr(response, "text", None)
            if isinstance(text, str):
                parts.append(text)
        return "".join(parts).strip() or None
    finally:
        close = getattr(generation, "close", None)
        if close:
            close()


def stream(
    system: str,
    prompt: str,
    max_tokens: int = 1000,
    *,
    cancelled=None,
    outcome=None,
    project_id=None,
) -> Iterator[str]:
    """The answer as it is written, piece by piece. Nothing at all when there is
    no model, or it failed before a word -- which is the caller's cue to answer
    without one.

    Generated on a thread of its own and handed over through a queue: a local
    model must not be driven from whichever pool thread asks for the next piece.
    """
    if outcome is not None:
        outcome["complete"] = False
    if not _allowed.get() or (cancelled is not None and cancelled.is_set()):
        return
    project_id = str(project_id) if project_id is not None else _project.get()
    started = time.monotonic()
    if not _within_budget(system, prompt):
        _record(project_id, False, time.monotonic() - started)
        return
    max_tokens = _output_budget(max_tokens)
    scope = _scope.get()
    provider_configured = configured()
    if not provider_configured:
        _record(project_id, False, time.monotonic() - started)
        return
    if provider_configured:
        _acquire_scope_slot(scope)
    reserved = False
    try:
        if provider_configured:
            reserved = _reserve_scope_usage(scope, len(system) + len(prompt), max_tokens)
    except Exception:
        if provider_configured:
            _release_scope_slot(scope)
        raise
    if not _stream_slots.acquire(blocking=False):
        if provider_configured:
            _release_scope_slot(scope)
        if reserved:
            _settle_scope_usage(scope, False, time.monotonic() - started)
        _record(project_id, False, time.monotonic() - started)
        return
    control = _StreamControl(started + settings.model_timeout_seconds, cancelled)
    if settings.model_provider == "local":
        produce = _stream_local
    elif settings.model_provider == "nvidia":
        produce = _stream_nvidia
    else:
        produce = _stream_anthropic
    pieces: queue.Queue = queue.Queue(maxsize=_STREAM_QUEUE_SIZE)
    completed = False

    def put(kind, piece=None):
        while not control.stopped():
            try:
                pieces.put((kind, piece), timeout=0.1)
                return True
            except queue.Full:
                continue
        return False

    def work() -> None:
        iterator = None
        success = False
        total = 0
        token = _active_stream.set(control)
        try:
            if control.stopped():
                return
            iterator = iter(produce(system, prompt, max_tokens))
            for piece in iterator:
                if control.stopped():
                    return
                if not isinstance(piece, str):
                    raise ValueError("Invalid model stream chunk")
                total += len(piece)
                if total > _STREAM_MAX_CHARS:
                    raise ValueError("Model stream exceeded output budget")
                for offset in range(0, len(piece), _STREAM_CHUNK_CHARS):
                    if not put("piece", piece[offset : offset + _STREAM_CHUNK_CHARS]):
                        return
            success = not control.stopped()
        except Exception as error:
            logger.warning("The model stream failed (%s)", type(error).__name__)
        finally:
            try:
                close = getattr(iterator, "close", None)
                if close:
                    try:
                        close()
                    except Exception as error:
                        success = False
                        logger.warning("Model iterator cleanup failed (%s)", type(error).__name__)
                put("done" if success else "failed")
            finally:
                _active_stream.reset(token)
                _stream_slots.release()
                elapsed = time.monotonic() - started
                _record(project_id, success, elapsed)
                if reserved:
                    _settle_scope_usage(scope, success, elapsed)
                if provider_configured:
                    _release_scope_slot(scope)

    worker = threading.Thread(
        target=copy_context().run, args=(work,), daemon=True, name="arc-model-stream"
    )
    try:
        worker.start()
    except Exception:
        _stream_slots.release()
        if provider_configured:
            _release_scope_slot(scope)
        if reserved:
            _settle_scope_usage(scope, False, time.monotonic() - started)
        raise
    try:
        while not control.stopped():
            try:
                kind, piece = pieces.get(
                    timeout=min(0.1, max(0.001, control.deadline - time.monotonic()))
                )
            except queue.Empty:
                continue
            if control.stopped():
                break
            if kind in {"done", "failed"}:
                completed = kind == "done"
                break
            yield piece
    finally:
        control.cancel()
        if outcome is not None:
            outcome["complete"] = completed


def _stream_nvidia(system: str, prompt: str, max_tokens: int) -> Iterator[str]:
    if not settings.nvidia_api_key:
        return
    try:
        from openai import OpenAI
    except ImportError:
        return
    client = OpenAI(
        api_key=settings.nvidia_api_key,
        base_url="https://integrate.api.nvidia.com/v1",
        timeout=settings.model_timeout_seconds,
        max_retries=settings.model_max_retries,
    )
    control = _active_stream.get()
    answer = None
    try:
        if control:
            control.register(client.close)
            if control.stopped():
                return
        answer = client.chat.completions.create(
            **_nvidia_request(system, prompt, max_tokens), stream=True
        )
        if control:
            control.register(answer.close)
            if control.stopped():
                return
        for chunk in answer:
            if control and control.stopped():
                return
            choices = getattr(chunk, "choices", [])
            if not choices:
                continue
            choice = choices[0]
            if getattr(choice, "finish_reason", None) == "length":
                raise RuntimeError("NVIDIA model stream reached its output limit")
            content = getattr(getattr(choice, "delta", None), "content", None)
            if isinstance(content, str) and content:
                yield content
    finally:
        if answer is not None:
            answer.close()
        client.close()


def _stream_anthropic(system: str, prompt: str, max_tokens: int) -> Iterator[str]:
    if not settings.anthropic_api_key:
        return
    try:
        import anthropic
    except ImportError:
        return
    client = anthropic.Anthropic(
        api_key=settings.anthropic_api_key,
        timeout=settings.model_timeout_seconds,
        max_retries=settings.model_max_retries,
    )
    control = _active_stream.get()
    try:
        if control:
            control.register(client.close)
            if control.stopped():
                return
        with client.messages.stream(
            model=settings.anthropic_model,
            max_tokens=max_tokens,
            system=system,
            messages=[{"role": "user", "content": prompt}],
        ) as answer:
            if control:
                control.register(answer.close)
                if control.stopped():
                    return
            yield from answer.text_stream
            # The stream can produce plausible-looking partial prose or JSON
            # before the provider reports that it hit max_tokens. Let the
            # caller mark that answer incomplete instead of committing it.
            final_message = answer.get_final_message()
            if getattr(final_message, "stop_reason", None) == "max_tokens":
                raise RuntimeError("Model stream reached its output limit")
    finally:
        client.close()


def _stream_local(system: str, prompt: str, max_tokens: int) -> Iterator[str]:
    try:
        from mlx_lm import load, stream_generate
        from mlx_lm.sample_utils import make_sampler
    except ImportError:
        logger.warning("MODEL_PROVIDER=local needs mlx-lm (pip install mlx-lm) on Apple silicon")
        return
    control = _active_stream.get()
    deadline = control.deadline if control else time.monotonic() + settings.model_timeout_seconds
    while not _one_at_a_time.acquire(timeout=0.1):
        if (control and control.stopped()) or time.monotonic() >= deadline:
            return
    generation = None
    try:
        if control and control.stopped():
            return
        model, tokenizer, chat = _loaded(load, system, prompt)
        generation = stream_generate(
            model,
            tokenizer,
            prompt=chat,
            max_tokens=min(max_tokens, settings.local_model_max_tokens),
            sampler=make_sampler(temp=0.2),
        )
        for response in generation:
            if control and control.stopped():
                break
            yield response.text
            if getattr(response, "finish_reason", None) in {"length", "max_tokens"}:
                raise RuntimeError("Local model stream reached its output limit")
    finally:
        try:
            close = getattr(generation, "close", None)
            if close:
                close()
        finally:
            _one_at_a_time.release()
