"""Untrusted bodies are bounded before endpoint parsers allocate for them."""

from fastapi.testclient import TestClient

from app.main import app
from app.security_headers import DEFAULT_BODY_LIMIT, UPLOAD_BODY_LIMIT
from tests.test_review import team


def test_oversized_json_is_rejected_at_the_request_boundary() -> None:
    response = TestClient(app).post(
        "/auth/login",
        content=b"x" * (DEFAULT_BODY_LIMIT + 1),
        headers={"content-type": "application/json"},
    )

    assert response.status_code == 413
    assert response.json()["detail"] == "Request body is too large"
    assert response.headers["x-content-type-options"] == "nosniff"


def test_upload_routes_keep_their_larger_but_bounded_allowance() -> None:
    client = TestClient(app)
    project, ada, *_ = team(client)
    response = client.post(
        f"/projects/{project['id']}/attachments",
        headers=ada,
        content=b"x" * (UPLOAD_BODY_LIMIT + 1),
    )

    assert response.status_code == 413
    assert response.json()["detail"] == "Request body is too large"


def test_invalid_content_length_is_rejected() -> None:
    response = TestClient(app).post(
        "/auth/login",
        content=b"{}",
        headers={"content-length": "not-a-number", "content-type": "application/json"},
    )

    assert response.status_code == 400


def test_chunked_body_is_counted_when_no_length_is_declared() -> None:
    def chunks():
        yield b"x" * DEFAULT_BODY_LIMIT
        yield b"x"

    response = TestClient(app).post(
        "/auth/login", content=chunks(), headers={"content-type": "application/json"}
    )

    assert response.status_code == 413
