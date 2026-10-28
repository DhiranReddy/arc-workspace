"""Browser security policy applied consistently to every HTTP response."""

from urllib.parse import urlparse

from starlette.datastructures import MutableHeaders
from starlette.responses import PlainTextResponse

CONTENT_SECURITY_POLICY = "; ".join(
    (
        "default-src 'self'",
        "base-uri 'self'",
        "object-src 'none'",
        "frame-ancestors 'none'",
        "form-action 'self'",
        "script-src 'self'",
        # A few compact UI elements use generated style attributes. Keep styles
        # usable without permitting inline scripts, which carry the greater risk.
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data: blob:",
        "font-src 'self'",
        "connect-src 'self' ws: wss:",
        "manifest-src 'self'",
        "worker-src 'self' blob:",
    )
)

SECURITY_HEADERS = {
    "content-security-policy": CONTENT_SECURITY_POLICY,
    "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
    "referrer-policy": "strict-origin-when-cross-origin",
    "strict-transport-security": "max-age=31536000; includeSubDomains",
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    # Modern browsers use CSP. Disabling the obsolete auditor avoids its own
    # response-rewriting vulnerabilities in old clients.
    "x-xss-protection": "0",
}


class SecurityHeaders:
    """Add security headers without buffering streams or replacing stricter ones."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)

        async def secure(message):
            if message["type"] == "http.response.start":
                message = {**message, "headers": list(message.get("headers", []))}
                headers = MutableHeaders(scope=message)
                for name, value in SECURITY_HEADERS.items():
                    if name not in headers:
                        headers[name] = value
            await send(message)

        await self.app(scope, receive, secure)


class ProductionHosts:
    """Reject unlisted Host headers once the application is in production."""

    def __init__(self, app, settings):
        self.app = app
        self.settings = settings

    def allowed(self) -> set[str]:
        public = urlparse(self.settings.public_url).hostname
        extras = {
            host.strip().lower()
            for host in self.settings.trusted_hosts.split(",")
            if host.strip()
        }
        return extras | ({public.lower()} if public else set())

    async def __call__(self, scope, receive, send):
        if scope["type"] not in {"http", "websocket"} or self.settings.environment != "production":
            return await self.app(scope, receive, send)
        headers = dict(scope.get("headers", []))
        raw = headers.get(b"host", b"").decode("latin-1")
        try:
            host = urlparse(f"//{raw}").hostname or ""
        except ValueError:
            host = ""
        if host.lower() not in self.allowed():
            if scope["type"] == "websocket":
                await send({"type": "websocket.close", "code": 1008})
                return
            return await PlainTextResponse("Invalid host header", status_code=400)(
                scope, receive, send
            )
        await self.app(scope, receive, send)
