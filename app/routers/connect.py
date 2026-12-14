"""One-click connections: Slack's "Add to Slack" and a GitHub repository webhook.

The browser leaves with a signed state naming who asked, for which project, and
comes back with the provider's answer sealed (encrypted) in the address's
fragment, which browsers never send to a server. The signed-in app then hands
it back to finish, and only the person who started it can: a link someone else
started cannot attach your Slack or repository to their project. No cookie is
involved, which matters because the app and this server are different sites.
"""

import json
import secrets
import urllib.error
import urllib.parse
import urllib.request
from datetime import UTC, datetime, timedelta
from time import monotonic
from uuid import UUID

from cryptography.fernet import InvalidToken
from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import RedirectResponse
from pydantic import BaseModel, Field

from ..auth import _encode, _verified_payload
from ..config import settings
from ..dependencies import current_user, no_guest, require_project_lead
from ..models import IntegrationStatus, SlackConnect
from ..outbound_http import open_without_redirects, read_limited
from ..store import store
from .calendar_connect import cipher
from .integrations import _status, available, fresh_user

router = APIRouter(tags=["integrations"])
OUTBOUND_HOSTS = {"slack.com", "github.com", "api.github.com"}
# Connecting a repository reuses the GitHub sign-in app and its one callback
# address; that callback hands a connect state over to _returned.
CALLBACKS = {
    "slack": "/integrations/slack/callback",
    "github": "/auth/oauth/github/callback",
}
REPOSITORY = r"^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})/[A-Za-z0-9._-]{1,100}$"


def _callback(provider: str) -> str:
    return f"{settings.public_url.rstrip('/')}{CALLBACKS[provider]}"


def _back(**fragment: str) -> RedirectResponse:
    target = f"{settings.frontend_url.rstrip('/')}/app" if settings.frontend_url else "/app"
    response = RedirectResponse(f"{target}#{urllib.parse.urlencode(fragment)}", status_code=303)
    response.headers["Cache-Control"] = "no-store"
    return response


def _call(url: str, *, form: dict | None = None, body: dict | None = None, token: str = ""):
    """One JSON request to a provider: (status, answer). Never logs what it sent."""
    headers = {"Accept": "application/json", "User-Agent": settings.app_name}
    data = None
    if token:
        headers["Authorization"] = f"Bearer {token}"
    if form is not None:
        data = urllib.parse.urlencode(form).encode()
    elif body is not None:
        data = json.dumps(body).encode()
        headers["Content-Type"] = "application/json"
    request = urllib.request.Request(url, data, headers)
    deadline_at = monotonic() + 15
    try:
        with open_without_redirects(
            request, timeout=15, allowed_hosts=OUTBOUND_HOSTS, deadline_at=deadline_at
        ) as reply:
            return reply.status, json.loads(
                read_limited(reply, maximum_bytes=1_000_000, deadline_at=deadline_at)
            )
    except urllib.error.HTTPError as error:
        return error.code, {}


class Authorize(BaseModel):
    repository: str = Field(default="", max_length=140, pattern=REPOSITORY + "|^$")


class Complete(BaseModel):
    sealed: str = Field(min_length=1, max_length=4000)
    # GitHub only: the repository picked after coming back, when none was named before.
    repository: str = Field(default="", max_length=140, pattern=REPOSITORY + "|^$")


class Repository(BaseModel):
    full_name: str
    private: bool


@router.post("/projects/{project_id}/integrations/{provider}/authorize")
def authorize(
    project_id: UUID, provider: str, payload: Authorize, user=Depends(no_guest)
) -> dict[str, str]:
    if provider not in CALLBACKS:
        raise HTTPException(404, "Unknown integration")
    fresh = fresh_user(user)
    require_project_lead(project_id, fresh, f"connect {provider.title()}")
    if not available(provider):
        raise HTTPException(503, f"{provider.title()} connections are not set up on this server")
    expires = datetime.now(UTC) + timedelta(minutes=10)
    state = _encode(
        {
            "purpose": "connect",
            "provider": provider,
            "project": str(project_id),
            "user": fresh["id"],
            "repository": payload.repository,
            "nonce": secrets.token_urlsafe(16),
            "exp": str(int(expires.timestamp())),
        }
    )
    query = {"client_id": getattr(settings, f"{provider}_client_id"), "state": state}
    query["redirect_uri"] = _callback(provider)
    if provider == "slack":
        query["scope"] = "incoming-webhook"
        return {"url": f"https://slack.com/oauth/v2/authorize?{urllib.parse.urlencode(query)}"}
    # "repo" so the repositories someone administers, private ones too, can be
    # listed to pick from; webhooks alone cannot see private repositories.
    query["scope"] = "repo"
    return {"url": f"https://github.com/login/oauth/authorize?{urllib.parse.urlencode(query)}"}


def _returned(provider: str, code: str, state: str, error: str) -> RedirectResponse:
    data = _verified_payload(state)
    if not data or data.get("purpose") != "connect" or data.get("provider") != provider:
        return _back(**{"connect-error": "That connection expired. Start it again."})
    if error or not code:
        return _back(**{"connect-error": f"{provider.title()} was not connected."})
    client = {
        "client_id": getattr(settings, f"{provider}_client_id"),
        "client_secret": getattr(settings, f"{provider}_client_secret"),
        "code": code,
        "redirect_uri": _callback(provider),
    }
    try:
        if provider == "slack":
            _, answer = _call("https://slack.com/api/oauth.v2.access", form=client)
            secret = (answer.get("incoming_webhook") or {}).get("url") if answer.get("ok") else ""
        else:
            _, answer = _call("https://github.com/login/oauth/access_token", form=client)
            secret = answer.get("access_token", "")
    except Exception:
        secret = ""
    if not secret:
        return _back(**{"connect-error": f"{provider.title()} did not confirm the connection."})
    sealed = cipher().encrypt(json.dumps({**data, "secret": secret}).encode()).decode()
    return _back(connect=sealed, provider=provider)


def _opened(sealed: str, user: dict) -> tuple[dict, dict]:
    """The sealed answer, opened for whoever started it, and that person."""
    try:
        data = json.loads(cipher().decrypt(sealed.encode(), ttl=900))
    except (InvalidToken, ValueError):
        raise HTTPException(400, "That connection expired. Start it again.") from None
    fresh = fresh_user(user)
    # Only whoever started it finishes it, for the project they started it in.
    if data.get("user") != fresh["id"]:
        raise HTTPException(403, "This connection was started by someone else")
    require_project_lead(UUID(data["project"]), fresh, f"connect {data['provider'].title()}")
    return data, fresh


@router.get("/integrations/slack/callback", include_in_schema=False)
def slack_returned(code: str = "", state: str = "", error: str = "") -> RedirectResponse:
    return _returned("slack", code, state, error)


@router.post("/integrations/connect/repositories", response_model=list[Repository])
def repositories(payload: Complete, user=Depends(current_user)) -> list[Repository]:
    """The repositories a GitHub connection could watch: those its person administers."""
    data, _ = _opened(payload.sealed, user)
    if data["provider"] != "github":
        raise HTTPException(400, "Only a GitHub connection lists repositories")
    # ponytail: the 100 most recently pushed; page through if someone administers more.
    query = "affiliation=owner,organization_member,collaborator&sort=pushed&per_page=100"
    try:
        status, answer = _call(f"https://api.github.com/user/repos?{query}", token=data["secret"])
    except Exception:
        status, answer = 0, []
    if status != 200 or not isinstance(answer, list):
        raise HTTPException(502, "GitHub did not list your repositories. Start again.")
    return [
        Repository(full_name=repo["full_name"], private=bool(repo.get("private")))
        for repo in answer
        if (repo.get("permissions") or {}).get("admin")
    ]


@router.post("/integrations/connect/complete", response_model=IntegrationStatus)
def complete(payload: Complete, user=Depends(current_user)) -> IntegrationStatus:
    data, fresh = _opened(payload.sealed, user)
    project_id = UUID(data["project"])
    repository = data.get("repository") or payload.repository
    if data["provider"] == "github" and not repository:
        raise HTTPException(422, "Pick the repository to connect")
    if not store.claim(f"connect:{data['nonce']}"):
        raise HTTPException(409, "This connection was already finished")
    if data["provider"] == "slack":
        webhook = SlackConnect(webhook_url=data["secret"]).webhook_url
        secret = None
    else:
        secret = secrets.token_urlsafe(32)
        hook = f"{settings.public_url.rstrip('/')}/integrations/github/{project_id}"
        try:
            status, _ = _call(
                f"https://api.github.com/repos/{repository}/hooks",
                token=data["secret"],
                body={
                    "name": "web",
                    "active": True,
                    "events": ["pull_request", "issues"],
                    "config": {
                        "url": hook,
                        "content_type": "json",
                        "secret": secret,
                    },
                },
            )
        except Exception:
            status = 0
        if status == 404:
            raise HTTPException(400, f"{repository} was not found, or you are not an admin of it")
        if status != 201:
            raise HTTPException(502, "GitHub did not add the webhook. Start the connection again.")

    def apply():
        integrations = store.get_integrations(project_id)
        if data["provider"] == "slack":
            integrations.slack_webhook_url = webhook
        else:
            integrations.github_secret = secret
        store.save_integrations(integrations)
        what = "Slack" if data["provider"] == "slack" else repository
        store.record(project_id, fresh, f"{fresh['name']} connected {what}")
        return _status(project_id)

    return store.atomic(apply)
