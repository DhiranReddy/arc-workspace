from concurrent.futures import ThreadPoolExecutor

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
    ratelimit.check("third", limit=10, window_seconds=60)

    assert list(ratelimit._hits) == ["second", "third"]
    ratelimit.reset()
