"""Shutdown waits for scheduled work and releases owned runtime resources."""

import asyncio
import threading
from unittest.mock import patch

import pytest

from app import live, main
from app.postgres_store import PostgresStore
from app.store import MongoStore


def test_lifespan_awaits_scheduler_then_stops_relay_before_closing_mongo() -> None:
    events = []
    store = object.__new__(MongoStore)
    store.database = object()
    store.client = type("Client", (), {"close": lambda self: events.append("mongo-closed")})()
    stop = threading.Event()

    async def scheduler():
        events.append("scheduler-started")
        try:
            await asyncio.Event().wait()
        except asyncio.CancelledError:
            events.append("scheduler-stopped")
            raise

    def relay(database):
        assert database is store.database
        events.append("relay-started")
        return stop

    def stop_relay(received):
        assert received is stop
        events.append("relay-stopped")
        return True

    async def run():
        with (
            patch.object(main, "store", store),
            patch.object(main.settings, "scheduler_enabled", True),
            patch.object(main.live, "relay_through", side_effect=relay),
            patch.object(main.live, "stop_relay", side_effect=stop_relay),
            patch.object(main, "_every_minute", scheduler),
        ):
            async with main.lifespan(main.app):
                await asyncio.sleep(0)
                assert "scheduler-started" in events

    asyncio.run(run())
    assert events == [
        "relay-started",
        "scheduler-started",
        "scheduler-stopped",
        "relay-stopped",
        "mongo-closed",
    ]


def test_postgres_lifespan_does_not_start_mongo_relay() -> None:
    store = object.__new__(PostgresStore)
    store.postgres = True

    async def run():
        with (
            patch.object(main, "store", store),
            patch.object(main.settings, "scheduler_enabled", False),
            patch.object(main.live, "relay_through") as relay,
        ):
            async with main.lifespan(main.app):
                pass
        relay.assert_not_called()

    asyncio.run(run())


def test_live_relay_stop_signals_and_joins_its_thread() -> None:
    started = threading.Event()
    state = {}

    class Collection:
        def insert_one(self, _record):
            return type("Result", (), {"inserted_id": "marker"})()

    def follow(_changes, _marker, stop):
        state["thread"] = threading.current_thread()
        started.set()
        stop.wait(timeout=2)

    with patch.object(live, "_capped", return_value=Collection()), patch.object(
        live, "_follow", side_effect=follow
    ):
        stop = live.relay_through(object())
        try:
            assert started.wait(timeout=1)
            assert live.stop_relay(stop, timeout=1)
            assert stop.is_set()
            assert not state["thread"].is_alive()
        finally:
            live.stop_relay(stop, timeout=1)


def test_scheduler_shutdown_waits_for_an_active_worker_tick() -> None:
    started = threading.Event()
    release = threading.Event()

    def run_due(_now):
        started.set()
        release.wait(timeout=3)

    async def run():
        with patch("app.notify.run_due", side_effect=run_due):
            task = asyncio.create_task(main._every_minute())
            assert await asyncio.to_thread(started.wait, 1)
            task.cancel()
            await asyncio.sleep(0.02)
            assert not task.done()
            release.set()
            with pytest.raises(asyncio.CancelledError):
                await task

    asyncio.run(run())
    assert release.is_set()
