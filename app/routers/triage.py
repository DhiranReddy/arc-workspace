"""Reports from outside the team -- GitHub issues, Sentry errors -- drafted into
stories for a person to take into the backlog, or not.

Nothing lands in the backlog on its own: a flood of errors would bury the
stories the team chose. Each report waits in the triage list, drafted by the
model in the background -- a webhook cannot wait for one -- until someone
accepts or dismisses it.
"""

import hashlib
import hmac
import json
import logging
from uuid import UUID

from fastapi import APIRouter, BackgroundTasks, Depends, Header, HTTPException, Request

from .. import live
from ..dependencies import current_user, require_project_lead, require_project_member
from ..models import (
    ChecklistItem,
    IntegrationStatus,
    Issue,
    SentryConnect,
    TriageAccept,
    TriageItem,
)
from ..store import store
from ..writer import triage_draft

logger = logging.getLogger(__name__)
router = APIRouter(tags=["triage"])


def _draft(item_id: UUID) -> None:
    item = store.get_triage(item_id)
    project = store.get_project(item.project_id) if item else None
    if not item or not project:
        return
    item.draft = triage_draft(project, item.source, item.title, item.body)
    store.save_triage(item)
    live.publish(project.id)  # the draft is there now: pages showing it re-read


def take_in(
    project_id: UUID,
    source: str,
    external_id: str,
    url: str,
    title: str,
    body: str,
    background_tasks: BackgroundTasks,
) -> TriageItem | None:
    """Keep a report for triage, once: the same issue or error again is ignored."""
    if any(
        item.source == source and item.external_id == external_id
        for item in store.get_project_triage(project_id)
    ):
        return None
    item = store.save_triage(
        TriageItem(
            project_id=project_id,
            source=source,
            external_id=external_id,
            url=url if url.startswith("https://") else "",
            title=(title.strip() or "Untitled report")[:300],
            body=body[:5000],
        )
    )
    background_tasks.add_task(_draft, item.id)
    return item


def _item(project_id: UUID, item_id: UUID, user: dict[str, str]) -> TriageItem:
    require_project_member(project_id, user)
    item = store.get_triage(item_id)
    if not item or item.project_id != project_id or item.status != "new":
        raise HTTPException(status_code=404, detail="Nothing waiting with that id")
    return item


@router.get("/projects/{project_id}/triage", response_model=list[TriageItem])
def waiting_for_triage(
    project_id: UUID, user: dict[str, str] = Depends(current_user)
) -> list[TriageItem]:
    """What has come in and not yet been taken or dismissed, newest first."""
    require_project_member(project_id, user)
    waiting = [item for item in store.get_project_triage(project_id) if item.status == "new"]
    return sorted(waiting, key=lambda item: item.created_at, reverse=True)


@router.post("/projects/{project_id}/triage/{item_id}/accept", response_model=Issue)
def accept_triage(
    project_id: UUID,
    item_id: UUID,
    payload: TriageAccept,
    user: dict[str, str] = Depends(current_user),
) -> Issue:
    """Into the backlog, as drafted and as edited, marked with where it came from."""
    item = _item(project_id, item_id, user)
    draft = item.draft or triage_draft(store.get_project(project_id), item.source, item.title, "")
    description = draft.description + (
        f"\n\nFrom {item.source.title()}: {item.url}" if item.url else ""
    )
    issue = store.add_issue(
        Issue(
            project_id=project_id,
            title=payload.title or draft.title,
            description=description[:4000],
            story_points=draft.story_points
            if payload.story_points is None
            else payload.story_points,
            issue_type=payload.issue_type or draft.issue_type,
            labels=[item.source],
            checklist=[ChecklistItem(text=line) for line in draft.acceptance[:30]],
        )
    )
    item.status, item.issue_id = "accepted", issue.id
    store.save_triage(item)
    store.record(
        project_id, user, f"{user['name']} took {issue.title} in from {item.source.title()}"
    )
    return issue


@router.post("/projects/{project_id}/triage/{item_id}/dismiss", status_code=204)
def dismiss_triage(
    project_id: UUID, item_id: UUID, user: dict[str, str] = Depends(current_user)
) -> None:
    item = _item(project_id, item_id, user)
    item.status = "dismissed"
    store.save_triage(item)


@router.put("/projects/{project_id}/integrations/sentry", response_model=IntegrationStatus)
def connect_sentry(
    project_id: UUID, payload: SentryConnect, user: dict[str, str] = Depends(current_user)
) -> IntegrationStatus:
    """The client secret of a Sentry internal integration, which signs its webhooks."""
    from .integrations import _status

    require_project_lead(project_id, user, "connect Sentry")
    integrations = store.get_integrations(project_id)
    integrations.sentry_secret = payload.client_secret.strip()
    store.save_integrations(integrations)
    store.record(project_id, user, f"{user['name']} connected Sentry")
    return _status(project_id)


@router.delete("/projects/{project_id}/integrations/sentry", response_model=IntegrationStatus)
def disconnect_sentry(
    project_id: UUID, user: dict[str, str] = Depends(current_user)
) -> IntegrationStatus:
    from .integrations import _status

    require_project_lead(project_id, user, "disconnect Sentry")
    integrations = store.get_integrations(project_id)
    integrations.sentry_secret = None
    store.save_integrations(integrations)
    return _status(project_id)


@router.post("/integrations/sentry/{project_id}", status_code=204)
async def sentry_event(
    project_id: UUID,
    request: Request,
    background_tasks: BackgroundTasks,
    sentry_hook_signature: str = Header(default=""),
    sentry_hook_resource: str = Header(default=""),
) -> None:
    """A new error in Sentry, into triage. Nobody signs in for this, so the
    signature -- the body signed with the integration's client secret -- is the
    whole of the authentication, checked before anything in it is read."""
    secret = store.get_integrations(project_id).sentry_secret
    if not secret:
        raise HTTPException(status_code=404, detail="Sentry is not connected to this project")
    body = await request.body()
    expected = hmac.new(secret.encode(), body, hashlib.sha256).hexdigest()
    if not hmac.compare_digest(expected, sentry_hook_signature):
        raise HTTPException(status_code=401, detail="Signature does not match")
    try:
        payload = json.loads(body)
        data = payload["data"]
    except (KeyError, TypeError, ValueError):
        logger.warning("A Sentry event could not be read")
        return
    # A new issue, or an alert rule firing on an event; nothing else.
    if sentry_hook_resource == "issue" and payload.get("action") == "created":
        found = data.get("issue") or {}
        external = str(found.get("id", ""))
        url = str(found.get("web_url") or found.get("permalink") or "")
        where = str(found.get("culprit") or "")
    elif sentry_hook_resource == "event_alert":
        found = data.get("event") or {}
        external = str(found.get("issue_id") or found.get("event_id") or "")
        url = str(found.get("web_url") or "")
        where = str(found.get("culprit") or "")
    else:
        return
    if not external or not found.get("title"):
        return
    take_in(
        project_id,
        "sentry",
        external,
        url,
        str(found["title"]),
        (f"Where: {where}\n" if where else "") + str(found.get("level", "")),
        background_tasks,
    )
