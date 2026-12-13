"""One-click Slack and GitHub connections: only the lead who starts one finishes it."""

import urllib.parse

import pytest
from cryptography.fernet import Fernet
from fastapi.testclient import TestClient

from app.config import settings
from app.main import app
from app.routers import connect
from tests.test_review import team


@pytest.fixture
def servers(monkeypatch):
    for name, value in {
        "public_url": "https://api.arc.example",
        "frontend_url": "https://arc.example",
        "calendar_encryption_key": Fernet.generate_key().decode(),
        "slack_client_id": "slack-id",
        "slack_client_secret": "slack-secret",
        "github_client_id": "github-id",
        "github_client_secret": "github-secret",
    }.items():
        monkeypatch.setattr(settings, name, value)
    calls = []

    def provider(url, **kwargs):
        calls.append((url, kwargs))
        if "slack.com" in url:
            hook = "https://hooks.slack.com/services/T1/B1/secret"
            return 200, {"ok": True, "incoming_webhook": {"url": hook}}
        if url.endswith("/access_token"):
            return 200, {"access_token": "gho_token"}
        if "/user/repos?" in url:
            return 200, [
                {"full_name": "acme/shop", "private": True, "permissions": {"admin": True}},
                {"full_name": "acme/docs", "private": False, "permissions": {"admin": False}},
            ]
        return 201, {}

    monkeypatch.setattr(connect, "_call", provider)
    return calls


def round_trip(client, project, headers, provider, body):
    started = client.post(
        f"/projects/{project['id']}/integrations/{provider}/authorize", headers=headers, json=body
    )
    assert started.status_code == 200, started.text
    state = urllib.parse.parse_qs(urllib.parse.urlsplit(started.json()["url"]).query)["state"][0]
    back = connect.CALLBACKS[provider]
    returned = client.get(f"{back}?code=c&state={state}", follow_redirects=False)
    assert returned.status_code == 303
    location = returned.headers["location"]
    assert location.startswith("https://arc.example/app#connect=")
    return urllib.parse.parse_qs(location.split("#", 1)[1])["connect"][0]


def test_slack_connects_once_and_only_for_whoever_started_it(servers) -> None:
    client = TestClient(app)
    project, ada, grace, _ = team(client)
    base = f"/projects/{project['id']}/integrations"
    assert client.get(base, headers=ada).json()["slack_oauth_available"] is True
    assert client.post(f"{base}/slack/authorize", headers=grace, json={}).status_code == 403

    sealed = round_trip(client, project, ada, "slack", {})
    assert "secret" not in sealed
    finish = "/integrations/connect/complete"
    assert client.post(finish, headers=grace, json={"sealed": sealed}).status_code == 403
    done = client.post(finish, headers=ada, json={"sealed": sealed})
    assert done.status_code == 200 and done.json()["slack_connected"] is True
    assert client.post(finish, headers=ada, json={"sealed": sealed}).status_code == 409


def test_github_names_a_repository_and_adds_its_webhook(servers) -> None:
    client = TestClient(app)
    project, ada, _, _ = team(client)
    authorize = f"/projects/{project['id']}/integrations/github/authorize"
    assert client.post(authorize, headers=ada, json={"repository": "../x"}).status_code == 422

    sealed = round_trip(client, project, ada, "github", {"repository": "acme/shop"})
    done = client.post("/integrations/connect/complete", headers=ada, json={"sealed": sealed})
    assert done.status_code == 200 and done.json()["github_connected"] is True
    url, sent = servers[-1]
    assert url == "https://api.github.com/repos/acme/shop/hooks"
    assert sent["token"] == "gho_token"
    hook = f"https://api.arc.example/integrations/github/{project['id']}"
    assert sent["body"]["config"]["url"] == hook


def test_a_tampered_or_cancelled_return_connects_nothing(servers) -> None:
    client = TestClient(app)
    for query in ("code=c&state=forged", "error=access_denied&state=forged"):
        back = client.get(f"/integrations/slack/callback?{query}", follow_redirects=False)
        assert "#connect-error=" in back.headers["location"]
    bad = client.post(
        "/integrations/connect/complete",
        headers=team(client)[1],
        json={"sealed": "not-sealed"},
    )
    assert bad.status_code == 400


def test_github_connects_with_one_button_and_a_repository_picked_on_return(servers) -> None:
    client = TestClient(app)
    project, ada, grace, _ = team(client)
    started = client.post(
        f"/projects/{project['id']}/integrations/github/authorize", headers=ada, json={}
    )
    query = urllib.parse.parse_qs(urllib.parse.urlsplit(started.json()["url"]).query)
    # Private repositories can only be listed with "repo".
    assert query["scope"] == ["repo"]

    sealed = round_trip(client, project, ada, "github", {})
    listed = "/integrations/connect/repositories"
    assert client.post(listed, headers=grace, json={"sealed": sealed}).status_code == 403
    picks = client.post(listed, headers=ada, json={"sealed": sealed})
    # Only repositories this person administers can take a webhook.
    assert picks.json() == [{"full_name": "acme/shop", "private": True}]

    finish = "/integrations/connect/complete"
    assert client.post(finish, headers=ada, json={"sealed": sealed}).status_code == 422
    done = client.post(finish, headers=ada, json={"sealed": sealed, "repository": "acme/shop"})
    assert done.status_code == 200 and done.json()["github_connected"] is True
    url, sent = servers[-1]
    assert url == "https://api.github.com/repos/acme/shop/hooks"
    assert sent["token"] == "gho_token"
