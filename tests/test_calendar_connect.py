import json
from unittest.mock import patch

from fastapi.testclient import TestClient

from app.config import settings
from app.main import app
from app.routers import calendar_connect
from app.store import store


def test_calendar_consent_callback_returns_to_the_separate_frontend() -> None:
    client = TestClient(app)
    client.cookies.set("arc_calendar_consent", "encrypted-consent")
    with (
        patch.object(calendar_connect, "cipher") as cipher,
        patch.object(calendar_connect, "current_user", return_value={"id": "user-1"}),
        patch.object(store, "claim", return_value=True),
        patch.object(settings, "frontend_url", "https://arc.example.com"),
    ):
        cipher.return_value.decrypt.return_value = json.dumps(
            {"provider": "google", "nonce": "nonce", "token": "token"}
        ).encode()
        response = client.get(
            "/auth/me/calendars/google/callback?state=nonce&error=access_denied",
            follow_redirects=False,
        )

    assert response.status_code == 303
    assert response.headers["location"] == "https://arc.example.com/#calendar=cancelled"
