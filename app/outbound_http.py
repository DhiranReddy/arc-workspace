"""Small, deliberately strict HTTP primitives for requests carrying secrets."""

import urllib.request
from collections.abc import Collection
from time import monotonic
from urllib.parse import urlsplit


class _RejectRedirects(urllib.request.HTTPRedirectHandler):
    """Never forward a request body or Authorization header to a new URL."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):  # noqa: ANN001
        return None


_opener = urllib.request.build_opener(_RejectRedirects)


def open_without_redirects(
    request: urllib.request.Request,
    *,
    timeout: float,
    allowed_hosts: Collection[str],
    deadline_at: float | None = None,
):
    """Open one credential-safe HTTPS request to an explicitly allowed host."""
    url = urlsplit(request.full_url)
    if url.scheme != "https":
        raise ValueError("outbound requests carrying credentials require HTTPS")
    if url.username or url.password:
        raise ValueError("outbound request URLs cannot contain credentials")
    if url.hostname not in allowed_hosts or url.port not in (None, 443):
        raise ValueError("outbound request host is not allowed")
    if deadline_at is not None:
        timeout = min(timeout, deadline_at - monotonic())
        if timeout <= 0:
            raise TimeoutError("provider request exceeded its total deadline")
    return _opener.open(request, timeout=timeout)


def _set_read_timeout(response, seconds: float) -> None:
    """Make each blocking socket read respect the remaining total deadline."""
    socket = getattr(getattr(getattr(response, "fp", None), "raw", None), "_sock", None)
    if socket is not None:
        socket.settimeout(seconds)


def read_limited(response, *, maximum_bytes: int, deadline_at: float | None = None) -> bytes:
    """Read a bounded response and reject overflow instead of parsing a prefix."""
    if maximum_bytes < 0:
        raise ValueError("maximum_bytes must not be negative")
    chunks = []
    total = 0
    remaining = maximum_bytes + 1
    while remaining:
        if deadline_at is not None:
            time_left = deadline_at - monotonic()
            if time_left <= 0:
                raise TimeoutError("provider response exceeded its total deadline")
            _set_read_timeout(response, time_left)
        chunk = response.read(min(64 * 1024, remaining))
        if not chunk:
            break
        chunks.append(chunk)
        total += len(chunk)
        remaining -= len(chunk)
        if total > maximum_bytes:
            raise ValueError("provider response exceeded the configured size limit")
    return b"".join(chunks)
