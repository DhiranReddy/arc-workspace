from fastapi.testclient import TestClient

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
    assert "script-src 'self' 'unsafe-inline'" not in policy
