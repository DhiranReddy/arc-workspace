"""Telling open pages that their project changed, so they re-read it.

A teammate moving a card used to reach nobody else until they happened to
change something themselves. Now any change inside a project is announced to
every page watching it -- as "changed" and nothing more. Each page then reads
what it is allowed to see through the ordinary endpoints, so nothing leaks
through the announcement itself.

With MongoDB, a change is written to a small capped collection, and every
process -- each worker, each server -- follows it and tells its own pages. A
capped collection with a tailable cursor, rather than change streams, because
change streams need a replica set and a team server runs one MongoDB. Without
MongoDB there is one process, and it tells its pages directly.
"""

import asyncio
import logging
import re
import threading
import time
from collections.abc import AsyncIterator
from uuid import UUID

from fastapi import HTTPException
from fastapi.concurrency import run_in_threadpool
from pymongo import CursorType

logger = logging.getLogger(__name__)

# How long one stream stays open. The page reconnects straight away; a bounded
# stream is what lets the server restart without waiting on open connections.
STREAM_SECONDS = 30
MAX_STREAMS_PER_USER_PROJECT = 3
MAX_STREAMS_PER_PROJECT = 100
MAX_STREAMS_TOTAL = 1000

_watchers: dict[UUID, set[asyncio.Queue]] = {}
_watcher_counts: dict[tuple[UUID, UUID | None], int] = {}
_loop: asyncio.AbstractEventLoop | None = None

# Requests that change a project, found by the project in their path.
CHANGES = re.compile(r"^/(?:projects|integrations/(?:github|sentry|slack))/([0-9a-f-]{36})(/.*)?$")
ORGANIZATION_CHANGES = re.compile(
    r"^/organizations/([0-9a-f-]{36})/(?:events|time-off|announcements)(?:/.*)?$"
)
# Requests under a project that only ask the model something, only store a
# pasted image, or only autosave one person's private draft: announcing them
# would refresh everyone's screen for nothing -- a draft saves as its author types.
ASKING = re.compile(
    r"/(assistant(/stream)?|stories/draft|split|retro|comments/summary|backlog/estimate"
    r"|attachments|stories/from-notes|stakeholder-update|timer|timer/pause|timer/resume"
    r"|calendar-feed/reset|comment-draft|work-entry-draft|review-drafts/[^/]+/[^/]+)$"
)


# Where changes go when more than one process may be listening: a MongoDB
# collection every process follows. None: this process alone.
_changes = None
_relay_stop: threading.Event | None = None
_relay_thread: threading.Thread | None = None


def publish(project_id: UUID) -> None:
    """Announce a change. Safe to call from any thread: endpoints run in a pool."""
    if _changes is not None:
        try:
            _changes.insert_one({"project_id": str(project_id)})
            return
        except Exception:
            logger.warning("Could not relay a change; telling this process's pages only")
    _deliver(project_id)


def _deliver(project_id: UUID) -> None:
    """Tell this process's pages watching the project."""
    loop = _loop
    if loop is None:
        return
    for queue in list(_watchers.get(project_id, ())):
        # A page re-reads current state, so ten changes before it wakes are no
        # more useful than one. Coalescing also bounds memory during bursts.
        def announce(target=queue):
            if target.empty():
                target.put_nowait("changed")

        try:
            loop.call_soon_threadsafe(announce)
        except RuntimeError:
            # A worker can finish its event loop while a thread is publishing
            # an already-committed change. Invalidation is best effort.
            logger.warning("Live invalidation loop is closed; dropping stale watchers")
            _watchers.pop(project_id, None)
            for key in [key for key in _watcher_counts if key[0] == project_id]:
                del _watcher_counts[key]
            break


def relay_through(database) -> threading.Event:
    """Announce changes through MongoDB, and follow them there, from now on.
    Setting the event it returns stops the following."""
    global _changes, _relay_stop, _relay_thread
    if _relay_thread is not None and _relay_thread.is_alive():
        if not stop_relay(_relay_stop):
            raise RuntimeError("The previous live database relay did not stop")
    changes = _capped(database)
    # Marked before anything is announced, so nothing announced is missed.
    marker = changes.insert_one({"project_id": None}).inserted_id
    _changes = changes
    stop = threading.Event()
    thread = threading.Thread(
        target=_follow, args=(changes, marker, stop), daemon=True, name="live-relay"
    )
    _relay_stop, _relay_thread = stop, thread
    thread.start()
    return stop


def stop_relay(stop: threading.Event | None = None, timeout: float = 3.0) -> bool:
    """Signal and join the database relay; return whether its thread stopped."""
    global _changes, _relay_stop, _relay_thread
    target = stop or _relay_stop
    if target is None:
        return True
    target.set()
    thread = _relay_thread if target is _relay_stop else None
    if thread is not None and thread is not threading.current_thread():
        thread.join(timeout=max(0.0, timeout))
    stopped = thread is None or not thread.is_alive()
    if stopped and target is _relay_stop:
        _changes = None
        _relay_stop = None
        _relay_thread = None
    return stopped


def _capped(database):
    """The changes collection, made capped if it is not there -- or was dropped."""
    if "changes" not in database.list_collection_names():
        database.create_collection("changes", capped=True, size=1_000_000, max=10_000)
    return database["changes"]


def _follow(changes, marker, stop: threading.Event) -> None:
    """Pass every change any process writes on to this process's pages.

    ponytail: if the collection wraps past a cursor that fell behind, the
    cursor dies and is reopened from the end, so a burst of over ten thousand
    changes in a moment can go unannounced. Pages re-read on their next change.
    """
    while not stop.is_set():
        try:
            changes = _capped(changes.database)
            # A marker of this process's own: what comes after it, in the order
            # it was written, is news; what came before it is not. (It also keeps
            # the collection from being empty, which kills a tailable cursor.)
            marker = marker or changes.insert_one({"project_id": None}).inserted_id
            cursor = changes.find(cursor_type=CursorType.TAILABLE_AWAIT).max_await_time_ms(500)
            caught_up = False
            try:
                while cursor.alive and not stop.is_set():
                    for change in cursor:
                        if not caught_up:
                            caught_up = change["_id"] == marker
                        elif change.get("project_id"):
                            _deliver(UUID(change["project_id"]))
                        if stop.is_set():
                            break
            finally:
                cursor.close()
        except Exception:
            logger.warning("Lost the live relay; reconnecting", exc_info=True)
        marker = None  # a fresh one when reconnecting
        time.sleep(1)


def watch(project_id: UUID, watcher_id: UUID | None = None) -> AsyncIterator[str]:
    """A bounded SSE stream, with only a few open tabs per person and project."""
    global _loop
    key = (project_id, watcher_id)
    if _watcher_counts.get(key, 0) >= MAX_STREAMS_PER_USER_PROJECT:
        raise HTTPException(429, "Too many live project connections")
    project_streams = sum(
        count for (active_project, _), count in _watcher_counts.items()
        if active_project == project_id
    )
    if project_streams >= MAX_STREAMS_PER_PROJECT:
        raise HTTPException(429, "This project has too many live connections")
    if sum(_watcher_counts.values()) >= MAX_STREAMS_TOTAL:
        raise HTTPException(429, "The server has too many live connections")
    _watcher_counts[key] = _watcher_counts.get(key, 0) + 1

    async def stream():
        global _loop
        _loop = asyncio.get_running_loop()
        queue: asyncio.Queue = asyncio.Queue(maxsize=1)
        _watchers.setdefault(project_id, set()).add(queue)
        try:
            yield ": watching\n\n"
            deadline = _loop.time() + STREAM_SECONDS
            while (left := deadline - _loop.time()) > 0:
                try:
                    await asyncio.wait_for(queue.get(), timeout=left)
                except TimeoutError:
                    break
                yield "data: changed\n\n"
        finally:
            project_watchers = _watchers.get(project_id)
            if project_watchers is not None:
                project_watchers.discard(queue)
                if not project_watchers:
                    _watchers.pop(project_id, None)
            active = _watcher_counts.get(key, 0)
            if active <= 1:
                _watcher_counts.pop(key, None)
            else:
                _watcher_counts[key] = active - 1

    return stream()


class AnnounceChanges:
    """ASGI middleware: after a request that changed a project succeeds, say so.

    Plain ASGI rather than Starlette's BaseHTTPMiddleware, which wraps every
    response -- the event streams included -- in a way that has buffered
    streaming and swallowed disconnects.
    """

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or scope["method"] in ("GET", "HEAD", "OPTIONS"):
            return await self.app(scope, receive, send)
        found = CHANGES.match(scope["path"])
        organization = ORGANIZATION_CHANGES.match(scope["path"])
        if (not found and not organization) or ASKING.search(scope["path"]):
            return await self.app(scope, receive, send)
        status = 500

        async def noting_status(message):
            nonlocal status
            if message["type"] == "http.response.start":
                status = message["status"]
            await send(message)

        await self.app(scope, receive, noting_status)
        if status < 400:
            if found:
                publish(UUID(found.group(1)))
            # Organization calendars and same-org personal leave affect every
            # team's capacity. Relay only an invalidation, after the commit.
            if organization or (
                found and re.search(r"/(?:holidays|leave-requests)(?:/|$)", scope["path"])
            ):

                def affected():
                    from .store import store

                    org_id = UUID(organization.group(1)) if organization else None
                    if not org_id:
                        project = store.get_project(UUID(found.group(1)))
                        org_id = project.organization_id if project else None
                    return store.get_organization_projects(org_id) if org_id else []

                try:
                    for project in await run_in_threadpool(affected):
                        publish(project.id)
                except Exception:
                    logger.warning("Calendar saved, but live refresh could not be relayed")
