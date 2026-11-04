"""Server-owned attribution. Never store request bodies, URLs or credentials."""

import logging
import time
from contextvars import ContextVar
from uuid import uuid4

from starlette.responses import JSONResponse

context = ContextVar("arc_audit_context", default=None)
logger = logging.getLogger("app.requests")


def identify(user):
    active = context.get()
    if active is not None:
        active["actor"] = user["id"]


def request_id() -> str | None:
    active = context.get()
    return active.get("request") if active else None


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
        started = time.monotonic()
        status = 500
        response_started = False

        async def respond(message):
            nonlocal status, response_started
            if message["type"] == "http.response.start":
                status = message["status"]
                response_started = True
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
        except Exception as error:
            if response_started:
                raise
            # Do not echo exception messages, request bodies or resource IDs.
            # The request ID and exception type are enough to correlate a safe
            # client error with an operator's structured logs.
            logger.error(
                "Unhandled request failure",
                extra={"request_id": request_id, "error_type": type(error).__name__},
            )
            response = JSONResponse(
                {"detail": "Internal server error", "outcome": "unknown"}, status_code=500
            )
            await response(scope, receive, respond)
        finally:
            # The matched route is a template (/projects/{project_id}), so logs
            # remain useful without recording resource IDs or query strings.
            route = getattr(scope.get("route"), "path", "<unmatched>")
            logger.info(
                "HTTP request",
                extra={
                    "request_id": request_id,
                    "http_method": scope.get("method", ""),
                    "http_route": route,
                    "http_status": status,
                    "duration_ms": round((time.monotonic() - started) * 1000, 1),
                },
            )
            context.reset(token)
