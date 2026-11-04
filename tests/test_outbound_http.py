"""The shared credential-carrying HTTP boundary stays deliberately narrow."""

import io
import urllib.request
from unittest.mock import patch

import pytest

from app import outbound_http


def test_secret_bearing_requests_require_https() -> None:
    request = urllib.request.Request("http://provider.example/token", data=b"secret=value")

    with pytest.raises(ValueError, match="require HTTPS"):
        outbound_http.open_without_redirects(
            request, timeout=1, allowed_hosts={"provider.example"}
        )


def test_requests_use_the_redirect_rejecting_opener() -> None:
    request = urllib.request.Request("https://provider.example/token", data=b"secret=value")

    with patch.object(outbound_http._opener, "open", return_value="response") as opened:
        assert (
            outbound_http.open_without_redirects(
                request, timeout=7, allowed_hosts={"provider.example"}
            )
            == "response"
        )
    opened.assert_called_once_with(request, timeout=7)


@pytest.mark.parametrize(
    "url",
    [
        "https://attacker.example/token",
        "https://provider.example:8443/token",
        "https://user:password@provider.example/token",
    ],
)
def test_secret_bearing_requests_reject_unlisted_hosts_ports_and_url_credentials(url) -> None:
    request = urllib.request.Request(url, data=b"secret=value")
    with patch.object(outbound_http._opener, "open") as opened:
        with pytest.raises(ValueError):
            outbound_http.open_without_redirects(
                request, timeout=1, allowed_hosts={"provider.example"}
            )
    opened.assert_not_called()


def test_response_reader_accepts_exact_limit_and_rejects_overflow() -> None:
    assert outbound_http.read_limited(io.BytesIO(b"1234"), maximum_bytes=4) == b"1234"
    with pytest.raises(ValueError, match="size limit"):
        outbound_http.read_limited(io.BytesIO(b"12345"), maximum_bytes=4)


def test_redirect_handler_never_builds_a_follow_up_request() -> None:
    handler = outbound_http._RejectRedirects()
    request = urllib.request.Request(
        "https://provider.example/token", headers={"Authorization": "Bearer secret"}
    )

    assert handler.redirect_request(
        request, None, 302, "Found", {}, "https://attacker.example/collect"
    ) is None
