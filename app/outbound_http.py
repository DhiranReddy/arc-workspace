"""Small, deliberately strict HTTP primitives for requests carrying secrets."""

import urllib.request
from urllib.parse import urlsplit


class _RejectRedirects(urllib.request.HTTPRedirectHandler):
    """Never forward a request body or Authorization header to a new URL."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):  # noqa: ANN001
        return None


_opener = urllib.request.build_opener(_RejectRedirects)


def open_without_redirects(request: urllib.request.Request, *, timeout: float):
    """Open one HTTPS request while treating every redirect as a failure."""
    if urlsplit(request.full_url).scheme != "https":
        raise ValueError("outbound requests carrying credentials require HTTPS")
    return _opener.open(request, timeout=timeout)
