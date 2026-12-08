from concurrent.futures import ThreadPoolExecutor

import pytest
from fastapi import HTTPException
from starlette.requests import Request

from app import ratelimit


def _request(host: str) -> Request:
    return Request(
        {
            "type": "http",
            "http_version": "1.1",
            "method": "POST",
            "scheme": "http",
            "path": "/auth/login",
            "raw_path": b"/auth/login",
            "query_string": b"",
            "headers": [],
            "client": (host, 1234),
            "server": ("arc.test", 80),
        }
    )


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


def test_auth_account_limit_blocks_attempts_distributed_across_addresses() -> None:
    ratelimit.reset()
    options = dict(limit=10, identity_limit=2, ip_limit=20, window_seconds=900)
    ratelimit.authentication_attempt(
        _request("198.51.100.1"), "login", "member@example.test", **options
    )
    ratelimit.authentication_attempt(
        _request("198.51.100.2"), "login", "member@example.test", **options
    )
    with pytest.raises(HTTPException) as blocked:
        ratelimit.authentication_attempt(
            _request("198.51.100.3"), "login", "member@example.test", **options
        )
    assert blocked.value.status_code == 429


def test_auth_ip_limit_bounds_identity_churn_without_low_nat_allowance() -> None:
    ratelimit.reset()
    options = dict(limit=10, identity_limit=20, ip_limit=2, window_seconds=900)
    ratelimit.authentication_attempt(
        _request("198.51.100.10"), "login", "one@example.test", **options
    )
    ratelimit.authentication_attempt(
        _request("198.51.100.10"), "login", "two@example.test", **options
    )
    with pytest.raises(HTTPException) as blocked:
        ratelimit.authentication_attempt(
            _request("198.51.100.10"), "login", "three@example.test", **options
        )
    assert blocked.value.status_code == 429


def test_single_worker_restart_starts_a_fresh_local_window() -> None:
    ratelimit.reset()
    options = dict(limit=1, identity_limit=10, ip_limit=10, window_seconds=60)
    request = _request("198.51.100.20")
    ratelimit.authentication_attempt(request, "login", "restart@example.test", **options)
    with pytest.raises(HTTPException):
        ratelimit.authentication_attempt(request, "login", "restart@example.test", **options)
    ratelimit.reset()  # Mirrors the process-local window loss on a restart.
    ratelimit.authentication_attempt(request, "login", "restart@example.test", **options)


def test_client_ip_header_names_the_caller_only_when_configured(monkeypatch):
    def caller(header: bytes) -> Request:
        return Request(
            {
                "type": "http",
                "headers": [(b"cf-connecting-ip", header)],
                "client": ("10.1.2.3", 443),
            }
        )

    assert ratelimit.client_key(caller(b"203.0.113.9"), "login") == "ip:10.1.2.3|login"
    monkeypatch.setattr(ratelimit.settings, "client_ip_header", "cf-connecting-ip")
    assert ratelimit.client_key(caller(b" 203.0.113.9 "), "login") == "ip:203.0.113.9|login"
    # A malformed header cannot inject separators into the key.
    assert ratelimit.client_key(caller(b"1.1.1.1|x"), "login") == "ip:10.1.2.3|login"
