from concurrent.futures import ThreadPoolExecutor

import pytest
from fastapi import HTTPException

from app import ratelimit


def test_concurrent_attempts_cannot_bypass_a_window() -> None:
    ratelimit.reset()

    def attempt() -> bool:
        try:
            ratelimit.check("concurrent-test", limit=1, window_seconds=60)
        except HTTPException:
            return False
        return True

    with ThreadPoolExecutor(max_workers=20) as executor:
        results = list(executor.map(lambda _: attempt(), range(20)))

    assert sum(results) == 1
    ratelimit.reset()


def test_rate_limit_keys_have_a_hard_memory_bound(monkeypatch) -> None:
    ratelimit.reset()
    monkeypatch.setattr(ratelimit, "_MAX_KEYS", 2)

    ratelimit.check("first", limit=10, window_seconds=60)
    ratelimit.check("second", limit=10, window_seconds=60)
    ratelimit.check("login|third", limit=10, window_seconds=60)

    assert list(ratelimit._hits) == ["first", "second"]
    assert list(ratelimit._overflow_hits) == ["login"]
    # A new identity cannot evict an active key or keep resetting the shared
    # overflow allowance with more key churn.
    with pytest.raises(HTTPException) as blocked:
        ratelimit.check("login|fourth", limit=1, window_seconds=60)
    assert blocked.value.status_code == 429
    with pytest.raises(HTTPException) as first_still_limited:
        ratelimit.check("first", limit=1, window_seconds=60)
    assert first_still_limited.value.status_code == 429
    ratelimit.reset()


def test_expired_overflow_bucket_is_pruned_before_an_identity_gets_a_slot(monkeypatch):
    ratelimit.reset()
    monkeypatch.setattr(ratelimit, "_MAX_KEYS", 1)
    monkeypatch.setattr(ratelimit, "_PRUNE_INTERVAL", 1)
    now = [0.0]
    monkeypatch.setattr(ratelimit.time, "monotonic", lambda: now[0])

    ratelimit.check("kept", limit=2, window_seconds=60)
    ratelimit.check("login|overflowed", limit=2, window_seconds=60)
    assert "login" in ratelimit._overflow_hits

    now[0] = 61
    ratelimit.check("fresh", limit=2, window_seconds=60)

    assert ratelimit._overflow_hits == {}
    assert list(ratelimit._hits) == ["fresh"]
    ratelimit.reset()


def test_periodic_cleanup_removes_expired_identity_keys(monkeypatch) -> None:
    ratelimit.reset()
    now = [0.0]
    monkeypatch.setattr(ratelimit.time, "monotonic", lambda: now[0])
    monkeypatch.setattr(ratelimit, "_PRUNE_INTERVAL", 2)

    ratelimit.check("expired-identity", limit=3, window_seconds=60)
    now[0] = 61
    ratelimit.check("active-identity", limit=3, window_seconds=60)

    assert "expired-identity" not in ratelimit._hits
    assert "expired-identity" not in ratelimit._windows
    assert "active-identity" in ratelimit._hits
    ratelimit.reset()
