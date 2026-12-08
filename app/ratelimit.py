"""A sliding-window limiter for the endpoints worth guarding.

ponytail: in-process and in-memory, so each worker counts its own traffic and a
restart forgets everything. That is the right size for one server; move the
window into Redis when you run more than one.
"""

import time
from collections import OrderedDict, deque
from ipaddress import ip_address
from threading import Lock

from fastapi import HTTPException, Request

from .config import settings

_MAX_KEYS = 10_000
_MAX_OVERFLOW_GROUPS = 64
_PRUNE_INTERVAL = 128
_hits: OrderedDict[str, deque[float]] = OrderedDict()
_windows: dict[str, int] = {}
_overflow_hits: dict[str, deque[float]] = {}
_overflow_windows: dict[str, int] = {}
_overflow_limits: dict[str, int] = {}
_checks_since_prune = 0
_lock = Lock()


def _prune_expired(now: float) -> None:
    """Drop inactive identity keys so a long-lived process does not retain them."""
    for cached_key, cached_hits in list(_hits.items()):
        window = _windows.get(cached_key, 0)
        cutoff = now - window
        while cached_hits and cached_hits[0] < cutoff:
            cached_hits.popleft()
        if not cached_hits:
            _hits.pop(cached_key, None)
            _windows.pop(cached_key, None)
    for group, cached_hits in list(_overflow_hits.items()):
        cutoff = now - _overflow_windows.get(group, 0)
        while cached_hits and cached_hits[0] < cutoff:
            cached_hits.popleft()
        if not cached_hits:
            _overflow_hits.pop(group, None)
            _overflow_windows.pop(group, None)
            _overflow_limits.pop(group, None)


def _group(key: str) -> str:
    """Use a stable route family for identities which cannot get a key slot."""
    parts = key.split("|")
    if parts[0].startswith("ip:") and len(parts) > 1:
        return parts[1]
    return parts[0]


def _overflow_group(key: str, limit: int, window_seconds: int) -> str:
    group = _group(key)
    if group not in _overflow_hits and len(_overflow_hits) >= _MAX_OVERFLOW_GROUPS:
        group = "global"
    if group not in _overflow_hits:
        _overflow_hits[group] = deque()
        _overflow_limits[group] = limit
        _overflow_windows[group] = window_seconds
    else:
        # If a route family is used with more than one policy, retain the
        # stricter threshold and longer window while the shared bucket lives.
        _overflow_limits[group] = min(_overflow_limits[group], limit)
        _overflow_windows[group] = max(_overflow_windows[group], window_seconds)
    return group


def check(key: str, limit: int, window_seconds: int) -> None:
    """Record an attempt, or raise 429 if `key` has used up its allowance."""
    global _checks_since_prune
    with _lock:
        now = time.monotonic()
        _checks_since_prune += 1
        if _checks_since_prune >= _PRUNE_INTERVAL:
            _prune_expired(now)
            _checks_since_prune = 0
        hits = _hits.get(key)
        if hits is None:
            # A family that overflowed remains shared until its window expires.
            # Otherwise a newly freed slot could let the same identity restart
            # its allowance immediately.
            group = _group(key)
            if group in _overflow_hits:
                group = _overflow_group(key, limit, window_seconds)
                hits = _overflow_hits[group]
                limit = _overflow_limits[group]
                window_seconds = _overflow_windows[group]
            else:
                if len(_hits) >= _MAX_KEYS:
                    _prune_expired(now)
                if len(_hits) >= _MAX_KEYS:
                    group = _overflow_group(key, limit, window_seconds)
                    hits = _overflow_hits[group]
                    limit = _overflow_limits[group]
                    window_seconds = _overflow_windows[group]
                else:
                    hits = deque()
                    _hits[key] = hits
                    _windows[key] = window_seconds
        else:
            _hits.move_to_end(key)
            _windows[key] = window_seconds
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
    if settings.client_ip_header:
        try:
            host = str(ip_address(request.headers.get(settings.client_ip_header, "").strip()))
        except ValueError:
            pass  # Header absent or malformed: keep the connection's address.
    family = parts[0] if parts else "general"
    return "|".join((f"ip:{host}", family, *parts[1:]))


def authentication_attempt(
    request: Request,
    family: str,
    identity: str,
    *,
    limit: int,
    identity_limit: int,
    ip_limit: int,
    window_seconds: int,
) -> None:
    """Apply pair, account-wide and address-wide limits for auth attempts.

    The account bucket blocks distributed guessing; the larger address bucket
    limits churn while allowing multiple people behind an office NAT.
    """
    check(client_key(request, family), ip_limit, window_seconds)
    check(f"{family}-identity|{identity.lower().strip()}", identity_limit, window_seconds)
    check(client_key(request, family, identity.lower().strip()), limit, window_seconds)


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
    global _checks_since_prune
    with _lock:
        _hits.clear()
        _windows.clear()
        _overflow_hits.clear()
        _overflow_windows.clear()
        _overflow_limits.clear()
        _checks_since_prune = 0
