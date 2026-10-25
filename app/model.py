"""Where a model call goes: Anthropic, or a model running on this machine.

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
from collections.abc import Iterator
from contextvars import ContextVar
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


# Whether the project this work is for lets the model write. A project can
# choose rules only; set wherever the project is read, so every call after it
# in the same request -- or the same background job -- honours the choice.
_allowed: ContextVar[bool] = ContextVar("model_allowed", default=True)
_project: ContextVar[str | None] = ContextVar("model_project", default=None)
_health_lock = threading.Lock()
_health: dict[str, dict] = {}


def allow(allowed: bool, project_id: UUID | str | None = None) -> None:
    _allowed.set(allowed)
    _project.set(str(project_id) if project_id else None)


def _record(project_id: str | None, success: bool, elapsed: float) -> None:
    """Record operational metadata only; prompts and answers never enter telemetry."""
    if not project_id:
        return
    with _health_lock:
        row = _health.setdefault(
            project_id,
            {"calls": 0, "successes": 0, "fallbacks": 0, "total_latency_ms": 0.0},
        )
        row["calls"] += 1
        row["successes" if success else "fallbacks"] += 1
        row["total_latency_ms"] += elapsed * 1000
        row["last_call_at"] = datetime.now(UTC).isoformat()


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
    """lru_cache, kept apart for projects that use the model and those that do
    not, so a written answer cached for one never reaches the other."""

    def wrap(function):
        @functools.lru_cache(maxsize=maxsize)
        def keyed(allowed: bool, *args):
            return function(*args)

        @functools.wraps(function)
        def call(*args):
            return keyed(_allowed.get(), *args)

        call.cache_clear = keyed.cache_clear
        return call

    return wrap


def name() -> str:
    """What to attribute an answer to, for `generated_by`."""
    if settings.model_provider == "local":
        return f"{settings.local_model.split('/')[-1]} (local)"
    return settings.anthropic_model


def configured() -> bool:
    """Whether this server has a model at all, whatever a project chose."""
    return settings.model_provider == "local" or bool(settings.anthropic_api_key)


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

    `options` are Anthropic's (thinking, output_config); the local provider
    ignores them, since it has nothing to map them onto.
    """
    if not _allowed.get():
        return None
    project_id = _project.get()
    started = time.monotonic()
    if not _within_budget(system, prompt):
        _record(project_id, False, time.monotonic() - started)
        return None
    max_tokens = _output_budget(max_tokens)
    if settings.model_provider == "local":
        answer = _ask_local(system, prompt, max_tokens)
    else:
        answer = _ask_anthropic(system, prompt, max_tokens, **options)
    _record(project_id, bool(answer), time.monotonic() - started)
    return answer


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
        if getattr(response, "stop_reason", None) == "refusal":
            logger.warning("The model refused: %s", getattr(response, "stop_details", None))
            return None
        text = "".join(
            block.text
            for block in getattr(response, "content", [])
            if getattr(block, "type", None) == "text"
            and isinstance(getattr(block, "text", None), str)
        ).strip()
        return text or None
    except Exception:
        logger.warning("The model call failed; answering from rules", exc_info=True)
        return None


def _ask_local(system: str, prompt: str, max_tokens: int) -> str | None:
    try:
        from mlx_lm import generate, load
        from mlx_lm.sample_utils import make_sampler
    except ImportError:
        logger.warning("MODEL_PROVIDER=local needs mlx-lm (pip install mlx-lm) on Apple silicon")
        return None
    try:
        with _one_at_a_time:
            return _generate_locally(system, prompt, max_tokens, load, generate, make_sampler)
    except Exception:
        logger.warning("The local model failed; answering from rules", exc_info=True)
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


def _generate_locally(system, prompt, max_tokens, load, generate, make_sampler) -> str | None:
    model, tokenizer, chat = _loaded(load, system, prompt)
    text = generate(
        model,
        tokenizer,
        prompt=chat,
        # A small model is slow and rambles; this is a ceiling, not a target.
        max_tokens=min(max_tokens, settings.local_model_max_tokens),
        sampler=make_sampler(temp=0.2),
    ).strip()
    return text or None


def stream(system: str, prompt: str, max_tokens: int = 1000) -> Iterator[str]:
    """The answer as it is written, piece by piece. Nothing at all when there is
    no model, or it failed before a word -- which is the caller's cue to answer
    without one.

    Generated on a thread of its own and handed over through a queue: a local
    model must not be driven from whichever pool thread asks for the next piece.
    """
    if not _allowed.get():
        return
    project_id = _project.get()
    started = time.monotonic()
    if not _within_budget(system, prompt):
        _record(project_id, False, time.monotonic() - started)
        return
    max_tokens = _output_budget(max_tokens)
    produce = _stream_local if settings.model_provider == "local" else _stream_anthropic
    pieces: queue.Queue = queue.Queue()
    wrote = False
    completed = False

    def work() -> None:
        try:
            for piece in produce(system, prompt, max_tokens):
                pieces.put(("piece", piece))
        except Exception:
            logger.warning("The model failed mid-answer", exc_info=True)
        finally:
            pieces.put(("done", None))

    threading.Thread(target=work, daemon=True).start()
    deadline = started + settings.model_timeout_seconds
    while True:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            logger.warning("The model stream timed out; ending the answer")
            break
        try:
            kind, piece = pieces.get(timeout=remaining)
        except queue.Empty:
            logger.warning("The model stream timed out; ending the answer")
            break
        if kind == "done":
            completed = True
            break
        wrote = True
        yield piece
    _record(project_id, wrote and completed, time.monotonic() - started)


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
    with client.messages.stream(
        model=settings.anthropic_model,
        max_tokens=max_tokens,
        system=system,
        messages=[{"role": "user", "content": prompt}],
    ) as answer:
        yield from answer.text_stream


def _stream_local(system: str, prompt: str, max_tokens: int) -> Iterator[str]:
    try:
        from mlx_lm import load, stream_generate
        from mlx_lm.sample_utils import make_sampler
    except ImportError:
        logger.warning("MODEL_PROVIDER=local needs mlx-lm (pip install mlx-lm) on Apple silicon")
        return
    with _one_at_a_time:
        model, tokenizer, chat = _loaded(load, system, prompt)
        for response in stream_generate(
            model,
            tokenizer,
            prompt=chat,
            max_tokens=min(max_tokens, settings.local_model_max_tokens),
            sampler=make_sampler(temp=0.2),
        ):
            yield response.text
