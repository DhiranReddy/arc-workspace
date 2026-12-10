from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from app.config import settings
from app.main import app
from app.security_headers import CONTENT_SECURITY_POLICY


def test_browser_security_headers_cover_pages_and_api_responses() -> None:
    client = TestClient(app)

    for path in ("/", "/health", "/a-route-that-does-not-exist"):
        response = client.get(path)
        assert response.headers["content-security-policy"] == CONTENT_SECURITY_POLICY
        assert response.headers["strict-transport-security"] == (
            "max-age=31536000; includeSubDomains"
        )
        assert response.headers["x-content-type-options"] == "nosniff"
        assert response.headers["x-frame-options"] == "DENY"
        assert response.headers["referrer-policy"] == "strict-origin-when-cross-origin"
        assert response.headers["x-xss-protection"] == "0"
        assert response.headers["permissions-policy"] == (
            "camera=(), microphone=(), geolocation=(), payment=(), usb=()"
        )


def test_content_policy_blocks_active_third_party_content() -> None:
    response = TestClient(app).get("/")
    policy = response.headers["content-security-policy"]

    assert "script-src 'self'" in policy
    assert "object-src 'none'" in policy
    assert "frame-ancestors 'none'" in policy
    assert "connect-src 'self'" in policy
    assert "ws:" not in policy and "wss:" not in policy
    assert "script-src 'self' 'unsafe-inline'" not in policy
    assert "style-src 'self' 'unsafe-inline'" not in policy


def test_served_frontend_has_no_inline_style_escape_hatches() -> None:
    frontend = Path("frontend")
    # The date picker pins its popover to the page with left/top, so dialogs that scroll
    # can't clip it. CSP never blocks a CSSOM property write; style attributes stay banned.
    positioned = {Path("frontend/modules/pickers.js")}
    offenders = []
    for path in [*frontend.glob("*.html"), *frontend.glob("*.js"), *frontend.glob("modules/*.js")]:
        source = path.read_text()
        if 'style="' in source or "cssText" in source or "setAttribute('style'" in source:
            offenders.append(str(path))
        elif ".style." in source and path not in positioned:
            offenders.append(str(path))
    assert offenders == []


def test_production_rejects_unexpected_hosts_and_allows_explicit_probe_host() -> None:
    with patch.multiple(
        settings,
        environment="production",
        public_url="https://arc.example.com",
        trusted_hosts="probe.internal",
    ):
        public = TestClient(app, base_url="https://arc.example.com").get("/health")
        probe = TestClient(app, base_url="http://probe.internal").get("/health/live")
        unexpected = TestClient(app, base_url="https://evil.example").get("/health")

    assert public.status_code == 200
    assert probe.status_code == 200
    assert unexpected.status_code == 400
    assert unexpected.text == "Invalid host header"
    assert unexpected.headers["x-content-type-options"] == "nosniff"


def test_api_docs_page_may_load_swagger_but_no_other_script() -> None:
    import base64
    import hashlib
    import re

    response = TestClient(app).get("/docs")
    policy = response.headers["content-security-policy"]
    inline = re.search(r"<script>(.*?)</script>", response.text, re.S).group(1)
    digest = base64.b64encode(hashlib.sha256(inline.encode()).digest()).decode()

    assert response.status_code == 200
    assert "script-src 'self' https://cdn.jsdelivr.net 'sha256-" + digest + "'" in policy
    assert "'unsafe-inline'" not in policy.split("script-src", 1)[1].split(";", 1)[0]
    assert "frame-ancestors 'none'" in policy
    assert TestClient(app).get("/health").headers["content-security-policy"] == (
        CONTENT_SECURITY_POLICY
    )
