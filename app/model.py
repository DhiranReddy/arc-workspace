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

import logging
import threading

from .config import settings

logger = logging.getLogger(__name__)

# Loaded once, on the first local call: reading the weights takes a few seconds.
_local: tuple = ()
# One answer at a time. MLX is not safe to call from two threads at once, and
# the endpoints run in a pool of them.
# ponytail: requests queue behind one another; a server with several people
# asking at once wants a hosted model.
_one_at_a_time = threading.Lock()


def name() -> str:
    """What to attribute an answer to, for `generated_by`."""
    if settings.model_provider == "local":
        return f"{settings.local_model.split('/')[-1]} (local)"
    return settings.anthropic_model


def available() -> bool:
    return settings.model_provider == "local" or bool(settings.anthropic_api_key)


def ask(system: str, prompt: str, max_tokens: int = 1000, **options) -> str | None:
    """One model call, or None when there is no model or it could not answer.

    `options` are Anthropic's (thinking, output_config); the local provider
    ignores them, since it has nothing to map them onto.
    """
    if settings.model_provider == "local":
        return _ask_local(system, prompt, max_tokens)
    return _ask_anthropic(system, prompt, max_tokens, **options)


def _ask_anthropic(system: str, prompt: str, max_tokens: int, **options) -> str | None:
    if not settings.anthropic_api_key:
        return None
    try:
        import anthropic
    except ImportError:
        logger.info("anthropic is not installed; answering from rules")
        return None
    try:
        client = anthropic.Anthropic(api_key=settings.anthropic_api_key, timeout=60.0)
        response = client.messages.create(
            model=settings.anthropic_model,
            max_tokens=max_tokens,
            system=system,
            messages=[{"role": "user", "content": prompt}],
            **options,
        )
    except Exception:
        logger.warning("The model call failed; answering from rules", exc_info=True)
        return None
    if response.stop_reason == "refusal":
        logger.warning("The model refused: %s", response.stop_details)
        return None
    text = "".join(block.text for block in response.content if block.type == "text").strip()
    return text or None


def _ask_local(system: str, prompt: str, max_tokens: int) -> str | None:
    try:
        from mlx_lm import generate, load
        from mlx_lm.sample_utils import make_sampler
    except ImportError:
        logger.warning(
            "MODEL_PROVIDER=local needs mlx-lm (pip install mlx-lm) on Apple silicon"
        )
        return None
    try:
        with _one_at_a_time:
            return _generate_locally(system, prompt, max_tokens, load, generate, make_sampler)
    except Exception:
        logger.warning("The local model failed; answering from rules", exc_info=True)
        return None


def _generate_locally(system, prompt, max_tokens, load, generate, make_sampler) -> str | None:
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
    text = generate(
        model,
        tokenizer,
        prompt=chat,
        # A small model is slow and rambles; this is a ceiling, not a target.
        max_tokens=min(max_tokens, settings.local_model_max_tokens),
        sampler=make_sampler(temp=0.2),
    ).strip()
    return text or None
