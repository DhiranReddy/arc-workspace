"""A person's own data: everything held about them, and erasing it."""

import json
import logging
from datetime import UTC, date, datetime, timedelta
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Response

from .. import ratelimit
from ..auth import ACCESS_TOKEN_DAYS, decode_access_token, verify_password
from ..config import settings
from ..dependencies import current_user, oauth2_scheme, revoked_session
from ..models import (
    AccountDeletion,
    NotificationInbox,
    NotificationsRead,
    Project,
    Session,
    SessionView,
    WorkStatus,
)
from ..store import store
from ..transactions import atomic_write
from .activity import activity_page
from .time_off import time_off_for

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/auth/me", tags=["account"])

# Account exports are intentionally complete rather than silently truncated.
# Keep the current synchronous JSON implementation bounded until it becomes a
# streamed/background artifact export.
MAX_ACCOUNT_EXPORT_RECORDS = 10_000


def _fresh_actor(user: dict[str, str], token: str) -> dict[str, str]:
    decoded = decode_access_token(token)
    fresh = store.get_user(UUID(user["id"]))
    if (
        not decoded
        or decoded[0] != UUID(user["id"])
        or not fresh
        or fresh.get("token_version", "1") != decoded[1]
        or (decoded[2] and store.claimed(revoked_session(decoded[2])))
    ):
        raise HTTPException(status_code=401, detail="Invalid or expired token")
    return fresh


def _live(session: Session, user: dict[str, str]) -> bool:
    """Signed in still: not ended everywhere since, nor expired, nor signed out."""
    return (
        session.version == user.get("token_version", "1")
        and session.created_at > datetime.now(UTC) - timedelta(days=ACCESS_TOKEN_DAYS)
        and not store.claimed(revoked_session(session.sid))
    )


@router.get("/sessions", response_model=list[SessionView])
def list_sessions(
    response: Response,
    token: str = Depends(oauth2_scheme),
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    user: dict[str, str] = Depends(current_user),
) -> list[SessionView]:
    """The devices signed in to this account, newest first, this one marked."""
    here = decode_access_token(token)[2]
    sessions = [
        SessionView(
            id=session.id,
            device=session.device or "A browser",
            created_at=session.created_at,
            current=session.sid == here,
        )
        for session in sorted(
            store.get_user_sessions(UUID(user["id"])),
            key=lambda session: session.created_at,
            reverse=True,
        )
        if _live(session, user)
    ]
    response.headers["X-Total-Count"] = str(len(sessions))
    return sessions[offset : offset + limit]


@router.delete("/sessions/{session_id}", status_code=204)
@atomic_write(lambda: store)
def end_session(
    session_id: UUID,
    token: str = Depends(oauth2_scheme),
    user: dict[str, str] = Depends(current_user),
) -> None:
    """Sign one device out, as if signing out on it."""
    user = _fresh_actor(user, token)
    session = next(
        (s for s in store.get_user_sessions(UUID(user["id"])) if s.id == session_id), None
    )
    if not session:
        raise HTTPException(status_code=404, detail="That device is not signed in")
    store.claim(revoked_session(session.sid))
    store.delete_where("sessions", id=session.id)


# Secrets that prove who someone is: never written out, even to them. A copy of
# the authenticator secret in a download is a second phone.
PRIVATE = (
    "password_hash",
    "token_version",
    "totp_secret",
    "totp_pending",
    "totp_recovery",
    "totp_last_step",
    "calendar_version",
)


def dump(items) -> list[dict]:
    return [item.model_dump(mode="json") for item in items]


@router.get("/notifications", response_model=NotificationInbox)
def my_notifications(
    response: Response,
    limit: int = Query(default=50, ge=1, le=200),
    user: dict[str, str] = Depends(current_user),
) -> NotificationInbox:
    """What has happened to you lately, newest first, across every project."""
    unread, items = store.get_notifications(UUID(user["id"]), limit=limit)
    response.headers["Cache-Control"] = "no-store"
    response.headers["X-Unread-Count"] = str(unread)
    return NotificationInbox(unread=unread, items=items)


@router.post("/notifications/read", response_model=NotificationInbox)
@atomic_write(lambda: store)
def read_notifications(
    payload: NotificationsRead,
    token: str = Depends(oauth2_scheme),
    user: dict[str, str] = Depends(current_user),
) -> NotificationInbox:
    """Mark some read, or all of them. Only ever your own."""
    user = _fresh_actor(user, token)
    actor = UUID(user["id"])
    store.mark_read(actor, payload.ids)
    unread, items = store.get_notifications(actor)
    return NotificationInbox(unread=unread, items=items)


@router.get("/export")
def export_my_data(user: dict[str, str] = Depends(current_user)) -> dict:
    """Everything stored about you, as JSON, in every project you are part of."""
    me = UUID(user["id"])
    projects = store.get_user_projects(me)
    exported = {
        "account": {key: value for key, value in user.items() if key not in PRIVATE},
        # Explicitly paged instead of silently truncating history or loading an
        # unbounded audit table. Follow next_cursor through /auth/me/activity.
        "activity": activity_page(Response(), user=user, limit=100),
        "notifications": dump(store.get_notifications(me, limit=10_000)[1]),
        "workspace": {
            name: dump(store.workspace_records(name, user_id=me))
            for name in (
                "work_preferences",
                "ui_preferences",
                "focus_blocks",
                "impact_drafts",
                "inbox_receipts",
            )
        },
        "organization_events": dump(
            event
            for org in store.get_user_organizations(me)
            for event in store.get_organization_events(org.id)
            if me in event.invited_ids
        ),
        "organization_announcements": dump(
            announcement
            for org in store.get_user_organizations(me)
            for announcement in store.get_organization_announcements(org.id, limit=10_000)
            if announcement.author_id == me
        ),
        "organization_time_off": dump(
            row for org in store.get_user_organizations(me) for row in time_off_for(org, me)
        ),
        "company_operations": {
            collection: dump(store.workspace_records(collection, user_id=me))
            for collection in (
                "company_employees",
                "company_delegations",
                "time_sheets",
                "expense_claims",
                "expense_receipts",
                "business_decisions",
            )
        },
        "company_invitations": dump(
            row
            for row in store.workspace_records("company_invitations")
            if row.email == user["email"] or row.invited_by == me
        ),
        "received_company_delegations": dump(
            store.workspace_records("company_delegations", delegate_id=me)
        ),
        "projects": [
            {
                "id": str(project.id),
                "name": project.name,
                "role": "owner"
                if project.owner_id == me
                else "lead"
                if me in project.lead_ids
                else "member",
                "journal": dump(store.get_member_work_entries(project.id, me, date.min, date.max)),
                "goals": dump(store.get_member_goals(project.id, me)),
                "saved_reviews": [
                    saved.model_dump(mode="json", exclude={"manager_draft", "manager_draft_by"})
                    for saved in store.get_saved_reviews(project.id, me)
                ],
                "one_on_ones": dump(
                    m for m in store.get_project_one_on_ones(project.id) if m.member_id == me
                ),
                "leave": dump(h for h in store.get_project_holidays(project) if h.member_id == me),
                "leave_requests": dump(
                    request
                    for request in store.get_project_leave_requests(project.id)
                    if request.member_id == me
                ),
                "recognitions": dump(
                    item
                    for item in store.get_project_recognitions(project.id)
                    if me in (item.member_id, item.author_id)
                ),
                "work_logs": dump(
                    log for log in store.get_project_work_logs(project) if log.member_id == me
                ),
                "assigned_stories": dump(
                    issue
                    for issue in store.get_project_issues_by_id(project.id)
                    if issue.assignee_id == me
                ),
                "memories": dump(
                    memory
                    for memory in store.get_project_memories(project.id)
                    if me in (memory.author_id, memory.member_id)
                ),
                "comments": dump(
                    comment
                    for comment in store.get_project_comments(project.id)
                    if comment.author_id == me
                ),
            }
            for project in projects
        ],
    }

    def count_records(value) -> int:
        if isinstance(value, list):
            return len(value) + sum(count_records(item) for item in value)
        if isinstance(value, dict):
            return sum(count_records(item) for item in value.values())
        return 0

    if count_records(exported) > MAX_ACCOUNT_EXPORT_RECORDS:
        raise HTTPException(
            422,
            "Your export is too large for an immediate download. "
            "Contact support for an assisted export.",
        )
    encoded = json.dumps(exported, default=str, separators=(",", ":")).encode()
    if len(encoded) > settings.max_account_export_bytes:
        raise HTTPException(
            422,
            "Your export is too large for an immediate download. "
            "Contact support for an assisted export.",
        )
    return exported


@router.delete("", status_code=204)
@atomic_write(lambda: store)
def delete_my_account(
    payload: AccountDeletion,
    token: str = Depends(oauth2_scheme),
    user: dict[str, str] = Depends(current_user),
) -> None:
    """Erase your account and what is personal to you.

    Your journal, goals, reviews, leave and the memories filed about you go. Work
    the team delivered stays -- finished stories and logged hours are the team's
    record -- and open stories lose your name so they show as needing an owner.
    Your comments on stories stay, as "A former member".
    A project you own with other people in it has to be handed over first; one
    you own alone is deleted with everything in it.
    """
    user = _fresh_actor(user, token)
    if not verify_password(payload.password, user["password_hash"]):
        ratelimit.failed_reauthentication(user["id"])
        raise HTTPException(status_code=403, detail="That password is not right")
    me = UUID(user["id"])
    projects = store.get_user_projects(me)
    shared = [p for p in projects if p.owner_id == me and len(p.member_ids) > 1]
    if shared:
        names = ", ".join(project.name for project in shared)
        raise HTTPException(
            status_code=409, detail=f"Hand these projects to someone first: {names}"
        )
    organizations = store.get_user_organizations(me)
    from ..company import policy

    financial_orgs = {
        row.organization_id
        for name in ("time_sheets", "expense_claims")
        for row in store.workspace_records(name, user_id=me)
    }
    if any(
        (org := store.get_organization(org_id)) and policy(org).retain_financial_on_deletion
        for org_id in financial_orgs
    ):
        raise HTTPException(
            409,
            "Your company retains financial records. Export your data and contact "
            "its administrator to review retention before account deletion",
        )
    if any(org.owner_id == me and len(org.member_ids) > 1 for org in organizations):
        raise HTTPException(
            status_code=409, detail="Transfer organization ownership before deleting your account"
        )
    erase_account(user)


def erase_account(user: dict[str, str]) -> None:
    """Everything deleting an account does once the person has proved it is them."""
    me = UUID(user["id"])
    projects = store.get_user_projects(me)
    organizations = store.get_user_organizations(me)
    for project in projects:
        if project.owner_id == me:
            _delete_project(project)
        else:
            _forget_name(project, me, user["name"])
            _leave_project(project, me)
    store.delete_where("holidays", member_id=me)
    store.delete_where("notifications", user_id=me)
    for collection in (
        "work_preferences",
        "ui_preferences",
        "focus_blocks",
        "impact_drafts",
        "inbox_receipts",
        "calendar_connections",
        "action_deliveries",
        "review_drafts",
        "comment_drafts",
        "journal_drafts",
        "time_sheets",
        "expense_claims",
        "expense_receipts",
        "business_operations",
        "business_decisions",
        "company_employees",
        "company_delegations",
        "company_operations",
    ):
        store.delete_where(collection, user_id=me)
    # Operational history remains, without a deleted account's identity.
    for org in organizations:
        for event in store.workspace_records("audit_events", organization_id=org.id):
            if event.actor_id == me:
                event.actor_id = None
                store.save_workspace_record("audit_events", event)
    store.delete_where("timers", id=me)
    store.delete_where("sessions", user_id=me)
    store.delete_where("operations", actor_id=me)
    store.delete_where("organization_operations", actor_id=me)
    store.delete_where("business_operations", actor_id=me)
    store.delete_where("company_operations", actor_id=me)
    store.delete_where("company_delegations", delegate_id=me)
    for invitation in store.workspace_records("company_invitations"):
        if invitation.email == user["email"]:
            store.delete_where("company_invitations", id=invitation.id)
        elif invitation.invited_by == me:
            invitation.invited_by = None
            store.save_workspace_record("company_invitations", invitation)
    store.delete_where("timer_settlements", actor_id=me)
    store.delete_where("members", id=me)
    for organization in organizations:
        for event in store.workspace_records("business_decisions", organization_id=organization.id):
            if event.actor_id == me:
                event.actor_id = None
                store.save_workspace_record("business_decisions", event)
        if organization.owner_id == me:
            for collection in (
                "company_policies",
                "company_employees",
                "company_delegations",
                "company_invitations",
                "company_operations",
                "time_sheets",
                "expense_claims",
                "expense_receipts",
                "business_operations",
                "business_decisions",
            ):
                store.delete_where(collection, organization_id=organization.id)
            store.delete_where("organization_time_off", organization_id=organization.id)
            store.delete_where("organization_operations", organization_id=organization.id)
            store.delete_where("organization_announcements", organization_id=organization.id)
            store.delete_where("organization_events", organization_id=organization.id)
            store.delete_where("audit_events", organization_id=organization.id)
            store.delete_where("ai_usage", scope_id=organization.id, scope_type="organization")
            store.delete_where("organizations", id=organization.id)
        else:
            for row in store.workspace_records(
                "organization_time_off", organization_id=organization.id
            ):
                if row.created_by == me:
                    row.created_by = None
                if row.cancelled_by == me:
                    row.cancelled_by = None
                if row.member_ids is not None and me in row.member_ids:
                    row.member_ids = [actor for actor in row.member_ids if actor != me]
                    if not row.member_ids:
                        row.member_ids = None
                        row.label = "Removed time off"
                        row.cancelled_at = row.cancelled_at or datetime.now(UTC)
                store.save_workspace_record("organization_time_off", row)
            for receipt in store.workspace_records(
                "organization_operations", organization_id=organization.id
            ):
                if me in receipt.result.invited_ids or receipt.result.booked_by == me:
                    store.delete_where("organization_operations", id=receipt.id)
            for announcement in store.get_organization_announcements(organization.id, limit=10_000):
                if announcement.author_id == me:
                    announcement.author_id = None
                    store.save_organization_announcement(announcement)
            for event in store.get_organization_events(organization.id):
                affected = (
                    me in event.invited_ids or event.booked_by == me or event.cancelled_by == me
                )
                event.invited_ids = [person for person in event.invited_ids if person != me]
                event.attendee_ids = [person for person in event.attendee_ids if person != me]
                event.responses.pop(str(me), None)
                if event.booked_by == me:
                    event.booked_by = None
                if event.cancelled_by == me:
                    event.cancelled_by = None
                if not event.invited_ids and not event.cancelled_at:
                    event.cancelled_at = datetime.now(UTC)
                if affected:
                    event.revision += 1
                    event.updated_at = datetime.now(UTC)
                store.save_organization_event(event)
            organization.member_ids = [person for person in organization.member_ids if person != me]
            organization.admin_ids = [person for person in organization.admin_ids if person != me]
            organization.finance_ids = [
                person for person in organization.finance_ids if person != me
            ]
            store.save_organization(organization)
    store.delete_user(me)


def sweep_guests(now: datetime) -> None:
    """Erase sign-up-free demo accounts once their day is up."""
    for guest in store.workspace_records("guest_accounts"):
        expires = (
            guest.expires_at if guest.expires_at.tzinfo else guest.expires_at.replace(tzinfo=UTC)
        )
        if expires > now:
            continue
        try:
            if user := store.get_user(guest.user_id):
                # Not one transaction: a demo workspace is too many deletes for
                # its time limit. A half-done erase is finished next minute.
                erase_account(user)
            store.delete_where("guest_accounts", id=guest.id)
        except Exception:
            logger.exception("Could not erase demo account %s", guest.user_id)


def _forget_name(project: Project, me: UUID, name: str) -> None:
    """Take a deleted person's name out of what the team's feed says happened.

    The events themselves are the team's record and stay: a sprint was still
    closed, a story still finished. Only the name goes.
    """
    for item in store.get_project_activity(project.id, limit=1000):
        if item.actor_id != me and name not in item.message:
            continue
        item.message = item.message.replace(name, "A former member")
        item.actor_id = None
        store.save_activity(item)


def _leave_project(project: Project, me: UUID) -> None:
    for issue in store.get_project_issues_by_id(project.id):
        if issue.assignee_id == me and issue.status is not WorkStatus.DONE:
            issue.assignee_id = None
            store.save_issue(issue)
    for memory in store.get_project_memories(project.id):
        if memory.member_id == me:
            store.delete_memory(memory.id)
        elif memory.author_id == me:
            # Team knowledge stays with the team; only who wrote it is forgotten.
            memory.author_id = None
            store.add_memories([memory])
    # Discussion on a story is the team's record of why it went the way it did,
    # like team knowledge: it stays, and only who said it is forgotten.
    for comment in store.get_project_comments(project.id):
        if comment.author_id == me:
            comment.author_id = None
            store.add_comment(comment)
    for collection in (
        "work_entries",
        "goals",
        "saved_reviews",
        "one_on_ones",
        "leave_requests",
        "recognitions",
    ):
        store.delete_where(collection, project_id=project.id, member_id=me)
    store.delete_where("recognitions", project_id=project.id, author_id=me)
    project.member_ids = [member for member in project.member_ids if member != me]
    project.lead_ids = [lead for lead in project.lead_ids if lead != me]
    project.manager_ids = [manager for manager in project.manager_ids if manager != me]
    project.reporting_lines = {
        person: manager
        for person, manager in project.reporting_lines.items()
        if person != str(me) and manager != me
    }
    store.save_project(project)


def _delete_project(project: Project) -> None:
    for sprint in store.get_project_sprints(project.id):
        store.delete_where("work_logs", sprint_id=sprint.id)
    for collection in (
        "sprints",
        "issues",
        "memories",
        "work_entries",
        "goals",
        "saved_reviews",
        "activities",
        "invitations",
        "holidays",
        "comments",
        "notifications",
        "epics",
        "attachments",
        "timers",
        "timer_settlements",
        "triage",
        "one_on_ones",
        "leave_requests",
        "recognitions",
    ):
        store.delete_where(collection, project_id=project.id)
    # Private recovery drafts and queued assignment email are project-scoped
    # too. Leaving either behind after deleting the project would retain data
    # nobody can reach or deliver stale work after the workspace is gone.
    for collection in (
        "journal_drafts",
        "comment_drafts",
        "review_drafts",
        "outbox_deliveries",
    ):
        store.delete_where(collection, project_id=project.id)
    store.delete_where("ai_usage", scope_id=project.id, scope_type="project")
    store.delete_where("operations", project_id=project.id)
    store.delete_where("integrations", id=project.id)
    store.delete_where("projects", id=project.id)
    store.delete_project_counter(project.id)
