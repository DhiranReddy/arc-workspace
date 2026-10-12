"""Server-owned attribution. Never store request bodies, URLs or credentials."""

from contextvars import ContextVar
from uuid import uuid4

context = ContextVar("arc_audit_context", default=None)


def identify(user):
    active = context.get()
    if active is not None:
        active["actor"] = user["id"]


class AuditContext:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        # A mutable request-local object propagates into FastAPI's thread pool.
        # Client-supplied IDs and headers cannot choose the audit identity.
        request_id = str(uuid4())
        token = context.set({"actor": "", "request": request_id})

        async def respond(message):
            if message["type"] == "http.response.start":
                message = {
                    **message,
                    "headers": [
                        *message.get("headers", []),
                        (b"x-request-id", request_id.encode()),
                    ],
                }
            await send(message)

        try:
            await self.app(scope, receive, respond)
        finally:
            context.reset(token)
