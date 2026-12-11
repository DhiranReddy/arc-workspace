from urllib.parse import parse_qs, urlparse

from cryptography.fernet import Fernet
from fastapi.testclient import TestClient

from app.config import settings
from app.main import app
from app.routers import calendar_connect
from tests.test_review import team


def test_calendar_consent_returns_sealed_and_only_its_starter_can_finish(monkeypatch) -> None:
    for name, value in {
        "calendar_encryption_key": Fernet.generate_key().decode(),
        "google_client_id": "client",
        "google_client_secret": "secret",
        "public_url": "https://api.arc.example",
        "frontend_url": "https://arc.example",
    }.items():
        monkeypatch.setattr(settings, name, value)
    monkeypatch.setattr(calendar_connect, "call", lambda *a, **k: {"refresh_token": "R"})
    client = TestClient(app)
    _, ada, grace, _ = team(client)
    start = client.post("/auth/me/calendars/google/connect", headers=ada)
    state = parse_qs(urlparse(start.json()["url"]).query)["state"][0]
    back = client.get(
        f"/auth/me/calendars/google/callback?state={state}&code=c", follow_redirects=False
    )
    assert back.headers["location"].startswith("https://arc.example/app#calendar-connect=")
    sealed = parse_qs(back.headers["location"].split("#", 1)[1])["calendar-connect"][0]
    finish = "/auth/me/calendars/complete"
    assert client.post(finish, headers=grace, json={"sealed": sealed}).status_code == 403
    done = client.post(finish, headers=ada, json={"sealed": sealed})
    assert done.status_code == 200
    assert next(c for c in done.json() if c["provider"] == "google")["connected"] is True
    assert client.post(finish, headers=ada, json={"sealed": sealed}).status_code == 409


def test_a_forged_calendar_state_goes_back_to_the_app(monkeypatch) -> None:
    monkeypatch.setattr(settings, "calendar_encryption_key", Fernet.generate_key().decode())
    monkeypatch.setattr(settings, "frontend_url", "https://arc.example")
    back = TestClient(app).get(
        "/auth/me/calendars/google/callback?state=forged&code=c", follow_redirects=False
    )
    assert back.status_code == 303
    assert back.headers["location"].startswith("https://arc.example/app#connect-error=")
