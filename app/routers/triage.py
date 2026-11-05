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
from uuid import NAMESPACE_URL, UUID, uuid4, uuid5

from fastapi import (
    APIRouter,
    BackgroundTasks,
    Depends,
    Header,
    HTTPException,
    Query,
    Request,
    Response,
)
from fastapi.concurrency import run_in_threadpool

from .. import live
from ..dependencies import current_user, require_project_lead, require_project_member
from ..models import (
    ChecklistItem,
    IntegrationStatus,
    Issue,
    IssueType,
    MutationReceipt,
    SentryConnect,
    StoryDraft,
    TriageAccept,
    TriageItem,
)
from ..mutations import fingerprint, replay
from ..store import store
from ..writer import triage_draft

logger = logging.getLogger(__name__)
router = APIRouter(tags=["triage"])
MAX_SENTRY_EVENT_BYTES = 2 * 1024 * 1024


def fresh_user(user: dict[str, str]) -> dict[str, str]:
    actor = store.get_user(UUID(user["id"]))
    if not actor or actor.get("token_version", "1") != user.get("token_version", "1"):
        raise HTTPException(401, "Invalid or expired token")
    return actor


def _draft(item_id: UUID) -> None:
    item = store.get_triage(item_id)
    project = store.get_project(item.project_id) if item else None
    if not item or not project:
        return
    if item.status != "new" or item.draft is not None:
        return
    draft = triage_draft(project, item.source, item.title, item.body)

    def save_if_waiting():
        current = store.get_triage(item_id)
        if not current or current.status != "new" or current.draft is not None:
            return False
        if not store.get_project(current.project_id):
            return False
        store.save_triage(
            current.model_copy(update={"draft": draft, "version": current.version + 1})
        )
        return True

    if store.atomic(save_if_waiting):
        live.publish(project.id)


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

    def attempt():
        if not store.get_project(project_id) or store.find_triage_report(
            project_id, source, external_id
        ):
            return None
        return store.save_triage(
            TriageItem(
                # One immutable report identity, even when webhook deliveries race.
                # find_triage_report also recognizes records created before this change.
                id=uuid5(NAMESPACE_URL, f"arc:triage:{project_id}:{source}:{external_id}"),
                project_id=project_id,
                source=source,
                external_id=external_id,
                url=url if url.startswith("https://") else "",
                title=(title.strip() or "Untitled report")[:300],
                body=body[:5000],
            )
        )

    item = store.atomic(attempt)
    if item:
        background_tasks.add_task(_draft, item.id)
    return item


@router.get("/projects/{project_id}/triage", response_model=list[TriageItem])
def waiting_for_triage(
    project_id: UUID,
    response: Response,
    limit: int | None = Query(default=None, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    user: dict[str, str] = Depends(current_user),
) -> list[TriageItem]:
    """What has come in and not yet been taken or dismissed, newest first."""
    require_project_member(project_id, user)
    waiting = [item for item in store.get_project_triage(project_id) if item.status == "new"]
    waiting = sorted(waiting, key=lambda item: item.created_at, reverse=True)
    response.headers["X-Total-Count"] = str(len(waiting))
    return waiting[offset : offset + limit] if limit else waiting[offset:]


@router.post("/projects/{project_id}/triage/{item_id}/accept", response_model=Issue)
def accept_triage(
    project_id: UUID,
    item_id: UUID,
    payload: TriageAccept,
    user: dict[str, str] = Depends(current_user),
) -> Issue:
    """Into the backlog, as drafted and as edited, marked with where it came from."""
    operation_id = payload.operation_id or uuid4()
    request_hash = fingerprint(
        f"triage:{item_id}",
        payload.model_dump(
            mode="json",
            exclude={"operation_id"},
        ),
    )

    def attempt():
        fresh = fresh_user(user)
        require_project_member(project_id, fresh)
        previous = replay(operation_id, project_id, fresh, "triage_accept", request_hash)
        if previous is not None:
            return previous[0]
        item = store.get_triage(item_id)
        if not item or item.project_id != project_id:
            raise HTTPException(status_code=404, detail="Report not found")
        if item.status == "accepted":
            issue = store.get_issue(item.issue_id) if item.issue_id else None
            if not issue:
                raise HTTPException(
                    status_code=409,
                    detail="This report was accepted; its story is no longer available",
                )
            citation = f"\n\nFrom {item.source.title()}: {item.url}" if item.url else ""
            different = (
                (payload.title is not None and payload.title != issue.title)
                or (payload.story_points is not None and payload.story_points != issue.story_points)
                or (payload.issue_type is not None and payload.issue_type != issue.issue_type)
                or (
                    payload.description is not None
                    and payload.description + citation != issue.description
                )
                or (
                    payload.acceptance is not None
                    and payload.acceptance != [line.text for line in issue.checklist]
                )
            )
            if different:
                raise HTTPException(
                    status_code=409,
                    detail=(
                        f"This report is already in the backlog as {issue.title}. "
                        "Open that story to update your review."
                    ),
                )
        else:
            if item.status != "new":
                raise HTTPException(
                    status_code=409, detail="This report was dismissed. Refresh the triage list."
                )
            if payload.expected_version is not None and payload.expected_version != item.version:
                raise HTTPException(
                    status_code=409,
                    detail="The report draft changed. Reopen its review before accepting.",
                )
            # Never call a model from a retried transaction or from acceptance.
            draft = item.draft or StoryDraft(
                title=item.title[:200],
                description=item.body[:3000],
                issue_type=IssueType.BUG if item.source == "sentry" else IssueType.STORY,
            )
            description = draft.description if payload.description is None else payload.description
            citation = f"\n\nFrom {item.source.title()}: {item.url}" if item.url else ""
            if len(description) + len(citation) > 4000:
                raise HTTPException(
                    status_code=422,
                    detail="Shorten the description to leave room for the source link",
                )
            description += citation
            issue = store.add_issue(
                Issue(
                    project_id=project_id,
                    title=payload.title or draft.title,
                    description=description,
                    story_points=draft.story_points
                    if payload.story_points is None
                    else payload.story_points,
                    issue_type=payload.issue_type or draft.issue_type,
                    labels=[item.source],
                    checklist=[
                        ChecklistItem(text=line)
                        for line in (
                            draft.acceptance if payload.acceptance is None else payload.acceptance
                        )[:30]
                    ],
                )
            )
            store.save_triage(
                item.model_copy(
                    update={
                        "status": "accepted",
                        "issue_id": issue.id,
                        "version": item.version + 1,
                    }
                )
            )
            store.record(
                project_id,
                fresh,
                f"{fresh['name']} took {issue.title} in from {item.source.title()}",
            )
        store.save_mutation(
            MutationReceipt(
                id=operation_id,
                project_id=project_id,
                actor_id=UUID(fresh["id"]),
                kind="triage_accept",
                fingerprint=request_hash,
                issues=[issue],
            )
        )
        return issue

    return store.atomic(attempt)


@router.post("/projects/{project_id}/triage/{item_id}/dismiss", status_code=204)
def dismiss_triage(
    project_id: UUID, item_id: UUID, user: dict[str, str] = Depends(current_user)
) -> None:
    def attempt():
        fresh = fresh_user(user)
        require_project_member(project_id, fresh)
        item = store.get_triage(item_id)
        if not item or item.project_id != project_id:
            raise HTTPException(status_code=404, detail="Report not found")
        if item.status == "accepted":
            raise HTTPException(status_code=409, detail="This report is already in the backlog")
        if item.status != "dismissed":
            store.save_triage(
                item.model_copy(update={"status": "dismissed", "version": item.version + 1})
            )

    store.atomic(attempt)


@router.put("/projects/{project_id}/integrations/sentry", response_model=IntegrationStatus)
def connect_sentry(
    project_id: UUID, payload: SentryConnect, user: dict[str, str] = Depends(current_user)
) -> IntegrationStatus:
    """The client secret of a Sentry internal integration, which signs its webhooks."""
    from .integrations import _status

    def apply():
        fresh = fresh_user(user)
        require_project_lead(project_id, fresh, "connect Sentry")
        integrations = store.get_integrations(project_id)
        integrations.sentry_secret = payload.client_secret.strip()
        store.save_integrations(integrations)
        store.record(project_id, fresh, f"{fresh['name']} connected Sentry")
        return _status(project_id)

    return store.atomic(apply)


@router.delete("/projects/{project_id}/integrations/sentry", response_model=IntegrationStatus)
def disconnect_sentry(
    project_id: UUID, user: dict[str, str] = Depends(current_user)
) -> IntegrationStatus:
    from .integrations import _status

    def apply():
        fresh = fresh_user(user)
        require_project_lead(project_id, fresh, "disconnect Sentry")
        integrations = store.get_integrations(project_id)
        integrations.sentry_secret = None
        store.save_integrations(integrations)
        return _status(project_id)

    return store.atomic(apply)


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
    secret = await run_in_threadpool(lambda: store.get_integrations(project_id).sentry_secret)
    if not secret:
        raise HTTPException(status_code=404, detail="Sentry is not connected to this project")
    body = bytearray()
    async for chunk in request.stream():
        if len(body) + len(chunk) > MAX_SENTRY_EVENT_BYTES:
            raise HTTPException(status_code=413, detail="Sentry events can be up to 2 MB")
        body.extend(chunk)
    body = bytes(body)
    expected = hmac.new(secret.encode(), body, hashlib.sha256).hexdigest()
    if not hmac.compare_digest(expected, sentry_hook_signature):
        raise HTTPException(status_code=401, detail="Signature does not match")
    try:
        payload = json.loads(body)
        data = payload["data"]
    except (KeyError, TypeError, UnicodeDecodeError, ValueError):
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
    await run_in_threadpool(
        take_in,
        project_id,
        "sentry",
        external,
        url,
        str(found["title"]),
        (f"Where: {where}\n" if where else "") + str(found.get("level", "")),
        background_tasks,
    )
