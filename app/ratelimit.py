"""A sliding-window limiter for the endpoints worth guarding.

ponytail: in-process and in-memory, so each worker counts its own traffic and a
restart forgets everything. That is the right size for one server; move the
window into Redis when you run more than one.
"""

import time
from collections import OrderedDict, deque
from threading import Lock

from fastapi import HTTPException, Request

_MAX_KEYS = 10_000
_hits: OrderedDict[str, deque[float]] = OrderedDict()
_lock = Lock()


def check(key: str, limit: int, window_seconds: int) -> None:
    """Record an attempt, or raise 429 if `key` has used up its allowance."""
    with _lock:
        now = time.monotonic()
        hits = _hits.get(key)
        if hits is None:
            while len(_hits) >= _MAX_KEYS:
                _hits.popitem(last=False)
            hits = deque()
            _hits[key] = hits
        else:
            _hits.move_to_end(key)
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


# One allowance for everything that can call the model, per person, so one
# person holding a key down cannot spend the team's budget.
AI_LIMIT = 30
AI_WINDOW = 60

# One shared allowance for password re-entry on destructive authenticated
# actions. Account-scoped deliberately: changing endpoint or IP cannot reset it.
REAUTH_LIMIT = 5
REAUTH_WINDOW = 600
PROJECT_INVITE_LIMIT = 20
PROJECT_INVITE_WINDOW = 3600
COMPANY_INVITE_LIMIT = 30
COMPANY_INVITE_WINDOW = 3600


def failed_reauthentication(user_id: str) -> None:
    check(f"reauth|{user_id}", limit=REAUTH_LIMIT, window_seconds=REAUTH_WINDOW)


def project_invitation(project_id: str, user_id: str) -> None:
    check(
        f"project-invite|{project_id}|{user_id}",
        limit=PROJECT_INVITE_LIMIT,
        window_seconds=PROJECT_INVITE_WINDOW,
    )


def company_invitation(organization_id: str, user_id: str) -> None:
    check(
        f"company-invite|{organization_id}|{user_id}",
        limit=COMPANY_INVITE_LIMIT,
        window_seconds=COMPANY_INVITE_WINDOW,
    )


def ai_budget(user_id: str) -> None:
    check(f"memory|{user_id}", limit=AI_LIMIT, window_seconds=AI_WINDOW)


def ai_used(user_id: str) -> int:
    """How much of that allowance this person has used in the current window."""
    with _lock:
        cutoff = time.monotonic() - AI_WINDOW
        return sum(1 for hit in _hits.get(f"memory|{user_id}", ()) if hit >= cutoff)


def reset() -> None:
    """Clear every window. For tests."""
    with _lock:
        _hits.clear()
