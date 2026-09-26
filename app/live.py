"""Telling open pages that their project changed, so they re-read it.

A teammate moving a card used to reach nobody else until they happened to
change something themselves. Now any change inside a project is announced to
every page watching it -- as "changed" and nothing more. Each page then reads
what it is allowed to see through the ordinary endpoints, so nothing leaks
through the announcement itself.

ponytail: in one process's memory. Pages connected to a second worker or a
second server hear nothing from this one; move the announcements to Redis
pub/sub, or Mongo change streams, when there is more than one.
"""

import asyncio
import re
from collections.abc import AsyncIterator
from uuid import UUID

# How long one stream stays open. The page reconnects straight away; a bounded
# stream is what lets the server restart without waiting on open connections.
STREAM_SECONDS = 30

_watchers: dict[UUID, set[asyncio.Queue]] = {}
_loop: asyncio.AbstractEventLoop | None = None

# Requests that change a project, found by the project in their path.
CHANGES = re.compile(r"^/(?:projects|integrations/github)/([0-9a-f-]{36})(/.*)?$")
# Requests under a project that only ask the model something, or only store a
# pasted image: announcing them would refresh everyone's screen for nothing.
ASKING = re.compile(
    r"/(assistant(/stream)?|stories/draft|split|retro|comments/summary|backlog/estimate"
    r"|attachments|stories/from-notes|stakeholder-update)$"
)


def publish(project_id: UUID) -> None:
    """Announce a change. Safe to call from any thread: endpoints run in a pool."""
    if _loop is None:
        return
    for queue in list(_watchers.get(project_id, ())):
        _loop.call_soon_threadsafe(queue.put_nowait, "changed")


async def watch(project_id: UUID) -> AsyncIterator[str]:
    """Server-sent events for one project, for STREAM_SECONDS at most."""
    global _loop
    _loop = asyncio.get_running_loop()
    queue: asyncio.Queue = asyncio.Queue()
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
        _watchers[project_id].discard(queue)
        if not _watchers[project_id]:
            del _watchers[project_id]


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
        if not found or ASKING.search(scope["path"]):
            return await self.app(scope, receive, send)
        status = 500

        async def noting_status(message):
            nonlocal status
            if message["type"] == "http.response.start":
                status = message["status"]
            await send(message)

        await self.app(scope, receive, noting_status)
        if status < 400:
            publish(UUID(found.group(1)))
