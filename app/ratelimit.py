"""A sliding-window limiter for the endpoints worth guarding.

ponytail: in-process and in-memory, so each worker counts its own traffic and a
restart forgets everything. That is the right size for one server; move the
window into Redis when you run more than one.
"""

import time
from collections import defaultdict, deque

from fastapi import HTTPException, Request

_hits: dict[str, deque[float]] = defaultdict(deque)


def check(key: str, limit: int, window_seconds: int) -> None:
    """Record an attempt, or raise 429 if `key` has used up its allowance."""
    now = time.monotonic()
    hits = _hits[key]
    cutoff = now - window_seconds
    while hits and hits[0] < cutoff:
        hits.popleft()
    if len(hits) >= limit:
        retry_after = int(hits[0] + window_seconds - now) + 1
        raise HTTPException(
            status_code=429,
            detail="Too many attempts. Try again shortly.",
            headers={"Retry-After": str(retry_after)},
        )
    hits.append(now)


def client_key(request: Request, *parts: str) -> str:
    """Identify the caller by address plus whatever else scopes the limit.

    Keyed on the account as well as the address so one attacker cannot lock a
    whole office out by hammering from a shared IP.
    """
    host = request.client.host if request.client else "unknown"
    return "|".join((host, *parts))


def ai_budget(user_id: str) -> None:
    """One allowance for everything that can call the model, per person, so one
    person holding a key down cannot spend the team's budget."""
    check(f"memory|{user_id}", limit=30, window_seconds=60)


def reset() -> None:
    """Clear every window. For tests."""
    _hits.clear()
