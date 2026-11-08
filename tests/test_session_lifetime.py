"""Bearer expiry and recovery revoke captured tokens, including exact boundaries."""

from datetime import UTC, datetime, timedelta
from unittest.mock import patch

from fastapi.testclient import TestClient

from app.auth import ACCESS_TOKEN_DAYS
from app.main import app
from tests.test_sessions import PASSWORD, devices


def test_access_expires_at_the_exact_deadline_not_one_second_later():
    client = TestClient(app)
    issued = datetime(2026, 11, 6, 12, 0, tzinfo=UTC)
    with patch("app.auth.datetime") as clock:
        clock.now.return_value = issued
        [device] = devices(client, 1)
        deadline = issued + timedelta(days=ACCESS_TOKEN_DAYS)
        clock.now.return_value = deadline - timedelta(seconds=1)
        assert client.get("/auth/me", headers=device).status_code == 200
        clock.now.return_value = deadline
        assert client.get("/auth/me", headers=device).status_code == 401
        clock.now.return_value = deadline + timedelta(seconds=1)
        assert client.get("/auth/me", headers=device).status_code == 401


def test_account_deletion_invalidates_all_captured_device_tokens():
    client = TestClient(app)
    phone, laptop = devices(client)
    response = client.request("DELETE", "/auth/me", headers=phone, json={"password": PASSWORD})
    assert response.status_code == 204
    for token in (phone, laptop):
        assert client.get("/auth/me", headers=token).status_code == 401
        assert client.get("/auth/me/sessions", headers=token).status_code == 401


def test_remote_device_revocation_rejects_its_token_and_preserves_current_device():
    client = TestClient(app)
    current, captured = devices(client)
    remote = client.get("/auth/me/sessions", headers=captured).json()
    remote_id = next(row["id"] for row in remote if row["current"])
    assert client.delete(f"/auth/me/sessions/{remote_id}", headers=current).status_code == 204
    assert client.get("/auth/me", headers=captured).status_code == 401
    assert client.get("/auth/me", headers=current).status_code == 200
