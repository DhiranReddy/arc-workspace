"""The shared credential-carrying HTTP boundary stays deliberately narrow."""

import urllib.request
from unittest.mock import patch

import pytest

from app import outbound_http


def test_secret_bearing_requests_require_https() -> None:
    request = urllib.request.Request("http://provider.example/token", data=b"secret=value")

    with pytest.raises(ValueError, match="require HTTPS"):
        outbound_http.open_without_redirects(request, timeout=1)


def test_requests_use_the_redirect_rejecting_opener() -> None:
    request = urllib.request.Request("https://provider.example/token", data=b"secret=value")

    with patch.object(outbound_http._opener, "open", return_value="response") as opened:
        assert outbound_http.open_without_redirects(request, timeout=7) == "response"
    opened.assert_called_once_with(request, timeout=7)


def test_redirect_handler_never_builds_a_follow_up_request() -> None:
    handler = outbound_http._RejectRedirects()
    request = urllib.request.Request(
        "https://provider.example/token", headers={"Authorization": "Bearer secret"}
    )

    assert handler.redirect_request(
        request, None, 302, "Found", {}, "https://attacker.example/collect"
    ) is None
