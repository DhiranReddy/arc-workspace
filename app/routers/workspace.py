"""Personal action inbox, evidence, focus and organization operational health."""

import calendar
import json
from datetime import UTC, date, datetime, time, timedelta
from uuid import NAMESPACE_URL, UUID, uuid5
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import BaseModel, ConfigDict, Field

from ..calculations import member_capacity
from ..dependencies import current_user, is_lead, is_manager_of, project_today
from ..models import WorkStatus
from ..planner import hours_per_point
from ..store import store
from ..workspace import blocked_hours, busy_intervals, identity, preferences
from ..workspace_models import (
    AppearanceChange,
    AppearancePreferences,
    FocusBlock,
    FocusCreate,
    ImpactDraft,
    InboxReceipt,
    ReviewDraftRecord,
    WorkPreferences,
)
from .access import organization_for

router = APIRouter(tags=["workspace"])


def fresh_user(user):
    actor = store.get_user(UUID(user["id"]))
    if not actor or actor.get("token_version", "1") != user.get("token_version", "1"):
        raise HTTPException(401, "Invalid or expired token")
    return actor

REVIEW_AGE = timedelta(days=7)
REVIEW_LIMIT = 24
REVIEW_KEYS = {
    "split": {
        "kind",
        "entityId",
        "title",
        "version",
        "revision",
        "updatedAt",
        "error",
        "request",
        "parts",
        "keepOriginal",
    },
    "triage": {
        "kind",
        "entityId",
        "title",
        "version",
        "revision",
        "updatedAt",
        "error",
        "request",
        "fields",
        "source",
        "url",
    },
}


class ReviewDraftSave(BaseModel):
    model_config = ConfigDict(extra="forbid")

    record: dict
    settled_operation: UUID | None = None


def _review_record(kind: str, entity_id: UUID, value: dict) -> dict:
    if kind not in REVIEW_KEYS or set(value) - REVIEW_KEYS[kind]:
        raise HTTPException(422, "Invalid review draft fields")
    if value.get("kind") != kind or value.get("entityId") != str(entity_id):
        raise HTTPException(422, "Review draft identity does not match its path")
    if not isinstance(value.get("revision"), str) or not value["revision"]:
        raise HTTPException(422, "Review draft needs a revision")
    if len(value["revision"]) > 200:
        raise HTTPException(422, "Review draft revision is too long")
    updated_at = value.get("updatedAt")
    if not isinstance(updated_at, (int, float)) or updated_at < 0:
        raise HTTPException(422, "Review draft timestamp is invalid")
    encoded = json.dumps(value, separators=(",", ":"))
    if len(encoded) > 100_000:
        raise HTTPException(413, "Review draft is too large")
    lowered = encoded.lower()
    if any(name in lowered for name in ('"password"', '"token"', '"secret"')):
        raise HTTPException(422, "Credentials cannot be saved in a review draft")
    return json.loads(encoded)


@router.get("/projects/{project_id}/review-drafts")
def review_drafts(
    project_id: UUID, user: dict[str, str] = Depends(current_user)
) -> list[dict]:
    project = store.get_project(project_id)
    if not project or UUID(user["id"]) not in project.member_ids:
        raise HTTPException(404, "Project not found")
    now = datetime.now(UTC)
    rows = store.workspace_records("review_drafts", user_id=UUID(user["id"]))
    visible = []
    for row in rows:
        if row.project_id != project_id:
            continue
        if not row.record.get("request") and row.updated_at < now - REVIEW_AGE:
            store.delete_where("review_drafts", id=row.id)
            continue
        visible.append(row.record)
    return sorted(visible, key=lambda item: item.get("updatedAt", 0), reverse=True)


@router.put("/projects/{project_id}/review-drafts/{kind}/{entity_id}")
def save_review_draft(
    project_id: UUID,
    kind: str,
    entity_id: UUID,
    payload: ReviewDraftSave,
    user: dict[str, str] = Depends(current_user),
) -> dict:

    def apply():
        fresh = fresh_user(user)
        project = store.get_project(project_id)
        actor = UUID(fresh["id"])
        if not project or actor not in project.member_ids:
            raise HTTPException(404, "Project not found")
        record = _review_record(kind, entity_id, payload.record)
        draft_id = uuid5(NAMESPACE_URL, f"arc:review:{actor}:{project_id}:{kind}:{entity_id}")
        previous = store.workspace_records("review_drafts", id=draft_id)
        if previous and previous[0].record.get("updatedAt", 0) > record["updatedAt"]:
            raise HTTPException(409, "Review draft changed on another device")
        if previous and previous[0].record.get("request"):
            old = previous[0].record["request"]
            operation = old.get("operation_id") if isinstance(old, dict) else None
            if operation != str(payload.settled_operation or "") and old != record.get("request"):
                raise HTTPException(409, "An unconfirmed review operation must be settled first")
        mine = [
            row
            for row in store.workspace_records("review_drafts", user_id=actor)
            if row.project_id == project_id and row.id != draft_id
        ]
        if len(mine) >= REVIEW_LIMIT:
            removable = sorted(
                (row for row in mine if not row.record.get("request")),
                key=lambda row: row.updated_at,
            )
            if not removable:
                raise HTTPException(409, "Pending reviews occupy draft storage")
            store.delete_where("review_drafts", id=removable[0].id)
        saved = ReviewDraftRecord(
            id=draft_id,
            user_id=actor,
            project_id=project_id,
            kind=kind,
            entity_id=entity_id,
            revision=record["revision"],
            record=record,
        )
        store.save_workspace_record("review_drafts", saved)
        return record

    return store.atomic(apply)


@router.delete("/projects/{project_id}/review-drafts/{kind}/{entity_id}", status_code=204)
def delete_review_draft(
    project_id: UUID,
    kind: str,
    entity_id: UUID,
    revision: str = Query(min_length=1, max_length=200),
    user: dict[str, str] = Depends(current_user),
) -> Response:
    def apply():
        fresh = fresh_user(user)
        actor = UUID(fresh["id"])
        project = store.get_project(project_id)
        if not project or actor not in project.member_ids:
            raise HTTPException(404, "Project not found")
        draft_id = uuid5(NAMESPACE_URL, f"arc:review:{actor}:{project_id}:{kind}:{entity_id}")
        rows = store.workspace_records("review_drafts", id=draft_id)
        if rows and rows[0].revision != revision:
            raise HTTPException(409, "Review draft changed on another device")
        store.delete_where("review_drafts", id=draft_id)
        return Response(status_code=204)

    return store.atomic(apply)


def actions(actor, user):
    items = []

    def add(key, title, detail, view, kind, at=None, project_id=None, tab=None):
        items.append(
            dict(
                key=key,
                title=title,
                detail=detail,
                view=view,
                kind=kind,
                at=at,
                project_id=project_id,
                tab=tab,
            )
        )

    now = datetime.now(UTC)
    for invitation in store.workspace_records(
        "company_invitations", email=user.get("email", "").lower()
    ):
        org = store.get_organization(invitation.organization_id)
        if org and invitation.status == "pending" and invitation.expires_at > now:
            add(
                f"company-invite:{invitation.id}",
                f"Company invitation · {org.name}",
                "Open Company hub to accept with your sign-in email",
                "company",
                "invitation",
            )
    for org in store.get_user_organizations(actor):
        from ..company import policy, review_business

        for kind, collection in (("timesheet", "time_sheets"), ("expense", "expense_claims")):
            for record in store.workspace_records(
                collection, organization_id=org.id, status="submitted"
            ):
                if not review_business(
                    org, record, actor, "sheet" if kind == "timesheet" else "expense"
                ):
                    continue
                member = store.get_member(record.user_id)
                add(
                    f"business:{kind}:{record.id}:{record.version}",
                    f"{kind.title()} approval · {member.name if member else 'Member'}",
                    "A company submission needs your review",
                    "operations",
                    "approval",
                    record.updated_at,
                )
                items[-1]["organization_id"] = org.id
                items[-1]["week"] = (
                    record.week
                    if kind == "timesheet"
                    else record.expense_date - timedelta(days=record.expense_date.weekday())
                )
        config = policy(org)
        if config.timesheet_enabled and config.timesheet_reminders:
            previous = now.date() - timedelta(days=now.weekday() + 7)
            own = store.workspace_records(
                "time_sheets", organization_id=org.id, user_id=actor, week=previous
            )
            if not own or own[0].status in ("draft", "returned"):
                add(
                    f"timesheet-due:{org.id}:{previous}",
                    "Your previous week needs a timesheet",
                    f"Week of {previous}; review and submit when ready",
                    "operations",
                    "reminder",
                )
                items[-1].update(organization_id=org.id, week=previous)
        from .company import queue

        for approval in queue(org, actor):
            if approval["kind"] == "leave" and approval["delegated"]:
                add(
                    f"delegated-leave:{approval['id']}",
                    "Delegated leave approval",
                    "A leave request needs your review",
                    "company",
                    "approval",
                )
                items[-1]["organization_id"] = org.id
            if approval["overdue"]:
                add(
                    f"approval-overdue:{approval['id']}:{now.date()}",
                    "An approval is overdue",
                    "Review the current company approval queue",
                    "company",
                    "reminder",
                )
                items[-1]["organization_id"] = org.id
        for item in store.get_organization_announcements(org.id):
            add(
                f"announcement:{item.id}",
                item.title,
                item.message,
                "actions",
                "announcement",
                item.created_at,
            )
        for event in store.get_organization_events(org.id):
            if actor in event.invited_ids and not event.cancelled_at and event.ends_at > now:
                if str(actor) not in event.responses:
                    add(
                        f"invite:{event.id}" + (f":{event.revision}" if event.revision else ""),
                        event.title,
                        "New time · your RSVP is needed"
                        if event.revision
                        else "Your RSVP is needed",
                        "calendar",
                        "invitation",
                        event.starts_at,
                    )
    for project in store.get_user_projects(actor):
        for request in store.get_project_leave_requests(project.id):
            if request.status == "pending" and is_manager_of(project, user, request.member_id):
                member = store.get_member(request.member_id)
                add(
                    f"leave:{request.id}",
                    f"Leave approval · {member.name if member else 'Member'}",
                    f"{request.start_date} – {request.end_date}",
                    "team",
                    "approval",
                    project_id=project.id,
                )
        for review in store.get_saved_reviews(project.id, actor):
            if review.published_at and review.lead_comment:
                add(
                    f"feedback:{review.id}:{review.feedback_version}",
                    "Your manager shared feedback",
                    review.lead_comment,
                    "memory",
                    "feedback",
                    review.published_at,
                    project.id,
                    "reviews",
                )
        for recognition in store.get_project_recognitions(project.id):
            if recognition.member_id == actor:
                add(
                    f"recognition:{recognition.id}",
                    "Someone noticed your impact",
                    recognition.message,
                    "team",
                    "appreciation",
                    recognition.created_at,
                    project.id,
                )
    _, notifications = store.get_notifications(actor, limit=100)
    projects = {p.id for p in store.get_user_projects(actor)}
    for item in notifications:
        issue = store.get_issue(item.issue_id)
        if item.project_id in projects and issue and issue.project_id == item.project_id:
            add(
                f"story:{item.id}",
                item.title,
                item.excerpt,
                "work",
                "story",
                item.created_at,
                item.project_id,
            )
            items[-1]["read"] = item.read
            items[-1]["issue_id"] = item.issue_id
    receipts = {r.key for r in store.workspace_records("inbox_receipts", user_id=actor)}
    for item in items:
        item["read"] = item.get("read", False) or item["key"] in receipts
    return sorted(
        items, key=lambda i: (i["read"], i["kind"] != "approval", str(i["at"] or "")), reverse=False
    )


@router.get("/auth/me/actions")
def inbox(
    response: Response,
    limit: int = Query(default=100, ge=1, le=200),
    user=Depends(current_user),
):
    items = actions(UUID(user["id"]), user)
    unread = sum(not i["read"] for i in items)
    response.headers["Cache-Control"] = "no-store"
    response.headers["X-Action-Total-Count"] = str(len(items))
    response.headers["X-Action-Unread-Count"] = str(unread)
    return {"unread": unread, "items": items[:limit]}


class ReceiptInput(BaseModel):
    keys: list[str] = Field(max_length=200)
    model_config = ConfigDict(extra="forbid")


@router.post("/auth/me/actions/read")
def read_actions(payload: ReceiptInput, user=Depends(current_user)):
    def apply():
        fresh = fresh_user(user)
        actor = UUID(fresh["id"])
        allowed = {i["key"] for i in actions(actor, fresh)}
        if any(key not in allowed for key in payload.keys):
            raise HTTPException(404, "Action is no longer available")
        for key in payload.keys:
            store.save_workspace_record(
                "inbox_receipts", InboxReceipt(id=identity(actor, key), user_id=actor, key=key)
            )
        story_ids = [
            UUID(key.removeprefix("story:")) for key in payload.keys if key.startswith("story:")
        ]
        if story_ids:
            store.mark_read(actor, story_ids)
        return inbox(Response(), 100, fresh)

    return store.atomic(apply)


@router.get("/auth/me/workspace")
def my_workspace(
    response: Response,
    limit: int | None = Query(default=None, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    user=Depends(current_user),
):
    actor = UUID(user["id"])
    prefs = preferences(actor)
    projects = store.get_user_projects(actor)
    orgs = store.get_user_organizations(actor)
    admin = any(actor in o.admin_ids for o in orgs)
    leader = any(is_lead(p, user) for p in projects)
    focus = sorted(
        store.workspace_records("focus_blocks", user_id=actor), key=lambda b: b.starts_at
    )
    response.headers["X-Focus-Total-Count"] = str(len(focus))
    focus = focus if limit is None else focus[offset : offset + limit]
    return {
        "preferences": prefs,
        "appearance": next(iter(store.workspace_records("ui_preferences", user_id=actor)), None),
        "focus": focus,
        "onboarding": [
            {
                "title": "Set your workday",
                "complete": bool(store.workspace_records("work_preferences", user_id=actor)),
                "view": "personal",
            },
            {"title": "Find your team", "complete": bool(projects), "view": "team"},
            {
                "title": "Plan your first sprint" if leader else "Join your first sprint",
                "complete": any(store.get_project_sprints(p.id) for p in projects),
                "view": "sprints",
            },
            {
                "title": "Review roles & reporting" if admin else "Meet your manager",
                "complete": bool(projects)
                and all(
                    p.access_policy == 2
                    and (
                        all(str(m) in p.reporting_lines or m in p.manager_ids for m in p.member_ids)
                        if admin
                        else (str(actor) in p.reporting_lines or actor in p.manager_ids)
                    )
                    for p in projects
                ),
                "view": "team",
            },
        ],
        "organization_admin": admin,
    }


@router.put("/auth/me/workspace/preferences")
def set_preferences(payload: WorkPreferences, user=Depends(current_user)):
    def apply():
        actor = UUID(fresh_user(user)["id"])
        return store.save_workspace_record(
            "work_preferences", payload.model_copy(update={"id": actor, "user_id": actor})
        )

    return store.atomic(apply)


@router.put("/auth/me/appearance")
def set_appearance(payload: AppearanceChange, user=Depends(current_user)):
    def apply():
        actor = UUID(fresh_user(user)["id"])
        return store.save_workspace_record(
            "ui_preferences", AppearancePreferences(id=actor, user_id=actor, theme=payload.theme)
        )

    return store.atomic(apply)


@router.post("/auth/me/focus", status_code=201)
def protect_focus(payload: FocusCreate, user=Depends(current_user)):
    def apply():
        actor = UUID(fresh_user(user)["id"])
        # Idempotent exact retry; UUID collisions never overwrite another person.
        existing = store.workspace_records("focus_blocks", id=payload.id)
        block = FocusBlock(user_id=actor, **payload.model_dump())
        if existing and existing[0] != block:
            raise HTTPException(409, "This focus ID has already been used")
        return store.save_workspace_record("focus_blocks", block)

    return store.atomic(apply)


@router.delete("/auth/me/focus/{block_id}", status_code=204)
def unprotect_focus(block_id: UUID, user=Depends(current_user)):
    def apply():
        actor = UUID(fresh_user(user)["id"])
        store.delete_where("focus_blocks", id=block_id, user_id=actor)

    store.atomic(apply)


def impact_data(actor, month):
    try:
        start = date.fromisoformat(f"{month}-01")
    except ValueError as error:
        raise HTTPException(422, "Use YYYY-MM") from error
    end = start.replace(day=calendar.monthrange(start.year, start.month)[1])
    evidence = []
    for project in store.get_user_projects(actor):
        for issue in store.get_project_issues_by_id(project.id):
            done = issue.completed_on
            if issue.assignee_id == actor and issue.status == WorkStatus.DONE and done:
                if start <= done <= end:
                    evidence.append(
                        dict(
                            kind="shipped",
                            title=issue.title,
                            at=datetime.combine(done, time(), UTC),
                            source=str(issue.id),
                            project=project.name,
                        )
                    )
        for item in store.get_project_recognitions(project.id):
            if item.member_id == actor and start <= item.created_at.date() <= end:
                evidence.append(
                    dict(
                        kind="appreciation",
                        title=item.message,
                        at=item.created_at,
                        source=str(item.id),
                        project=project.name,
                    )
                )
        for item in store.get_saved_reviews(project.id, actor):
            if item.published_at and start <= item.published_at.date() <= end:
                evidence.append(
                    dict(
                        kind="feedback",
                        title=item.lead_comment,
                        at=item.published_at,
                        source=str(item.id),
                        project=project.name,
                    )
                )
    draft = next(iter(store.workspace_records("impact_drafts", user_id=actor, month=month)), None)
    return {
        "month": month,
        "evidence": sorted(evidence, key=lambda e: e["at"], reverse=True),
        "draft": draft.text if draft else "",
        "version": draft.version if draft else 0,
    }


@router.get("/auth/me/impact")
def impact(month: str = Query(pattern=r"^\d{4}-(0[1-9]|1[0-2])$"), user=Depends(current_user)):
    return impact_data(UUID(user["id"]), month)


class ImpactInput(BaseModel):
    text: str = Field(max_length=12000)
    version: int = Field(ge=0)
    model_config = ConfigDict(extra="forbid")


@router.put("/auth/me/impact/{month}")
def save_impact(month: str, payload: ImpactInput, user=Depends(current_user)):
    def apply():
        actor = UUID(fresh_user(user)["id"])
        data = impact_data(actor, month)
        if payload.version != data["version"]:
            raise HTTPException(
                409, "Your summary changed on another device. Reload before saving."
            )
        return store.save_workspace_record(
            "impact_drafts",
            ImpactDraft(
                id=identity(actor, f"impact:{month}"),
                user_id=actor,
                month=month,
                text=payload.text,
                version=payload.version + 1,
            ),
        )

    return store.atomic(apply)


@router.get("/auth/me/impact/{month}/export")
def export_impact(month: str, user=Depends(current_user)):
    data = impact_data(UUID(user["id"]), month)
    body = f"Arc Impact · {data['month']}\n\n{data['draft']}\n\nEvidence\n" + "\n".join(
        f"- {e['kind']} · {e['project']} · {e['title']}" for e in data["evidence"]
    )
    return Response(
        body,
        media_type="text/plain",
        headers={
            "Cache-Control": "no-store",
            "Content-Disposition": f'attachment; filename="arc-impact-{data["month"]}.txt"',
        },
    )


@router.get("/organizations/{org_id}/pulse")
def pulse(
    org_id: UUID,
    response: Response,
    limit: int | None = Query(default=None, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    user=Depends(current_user),
):
    org = organization_for(org_id, user, admin=True)
    rows = []
    for project in store.get_organization_projects(org.id):
        today = project_today(project)
        active = [
            s
            for s in store.get_project_sprints(project.id)
            if not s.closed_at and s.start_date <= today <= s.end_date
        ]
        issues = [i for i in store.get_project_issues_by_id(project.id) if not i.split_into]
        by_id = {i.id: i for i in issues}
        blocked = [
            i
            for i in issues
            if i.status != WorkStatus.DONE
            and (
                i.column == "blocked"
                or any(by_id.get(b) and by_id[b].status != WorkStatus.DONE for b in i.blocked_by)
            )
        ]
        capacity = deductions = 0.0
        overloaded = 0
        for sprint in active:
            rate = hours_per_point(store.get_project_work_logs(project), issues)
            for member in store.get_project_members(project):
                holidays = store.get_project_holidays(project)
                available = member_capacity(sprint, member, holidays)[2]
                capacity += available
                assigned = sum(
                    i.story_points * rate
                    for i in issues
                    if i.sprint_id == sprint.id and i.assignee_id == member.id
                )
                overloaded += assigned > available + 0.01
                deductions += sum(blocked_hours(sprint, member, holidays))
        rows.append(
            {
                "id": project.id,
                "name": project.name,
                "active_sprints": len(active),
                "open_stories": sum(i.status != WorkStatus.DONE for i in issues),
                "blocked_stories": len(blocked),
                "available_hours": round(capacity, 2),
                "aging_work": sum(
                    i.started_on is not None
                    and (today - i.started_on).days >= 7
                    and i.status != WorkStatus.DONE
                    for i in issues
                ),
                "reserved_hours": round(deductions, 2),
                "overloaded_assignments": overloaded,
                "away_today": len(
                    {
                        m
                        for m in project.member_ids
                        if any(
                            h.member_id in (m, None) and h.start_date <= today <= h.end_date
                            for h in store.get_project_holidays(project)
                        )
                    }
                ),
                "missing_managers": sum(
                    str(m) not in project.reporting_lines and m not in project.manager_ids
                    for m in project.member_ids
                ),
            }
        )
    response.headers["X-Project-Total-Count"] = str(len(rows))
    rows = rows if limit is None else rows[offset : offset + limit]
    return {"projects": rows, "privacy": "Delivery signals only. No journals or feedback."}


@router.get("/organizations/{org_id}/audit")
def audit_log(
    org_id: UUID,
    response: Response,
    limit: int = Query(default=100, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    user=Depends(current_user),
):
    organization_for(org_id, user, admin=True)
    rows = store.recent_audit_events(org_id, limit=200)
    response.headers["X-Audit-Total-Count"] = str(len(rows))
    return rows[offset : offset + limit]


class TimeSuggestionInput(BaseModel):
    day: date
    timezone: str
    attendee_ids: list[UUID] = Field(min_length=1, max_length=100)
    duration_minutes: int = Field(default=30, ge=15, le=120)
    model_config = ConfigDict(extra="forbid")


@router.post("/organizations/{org_id}/available-times")
def available_times(org_id: UUID, payload: TimeSuggestionInput, user=Depends(current_user)):
    org = organization_for(org_id, user, admin=True)
    if any(actor not in org.member_ids for actor in payload.attendee_ids):
        raise HTTPException(400, "Choose people in this organization")
    try:
        zone = ZoneInfo(payload.timezone)
    except (ValueError, KeyError) as error:
        raise HTTPException(422, "Choose an IANA timezone") from error
    slots = []
    now = datetime.now(UTC)
    if not now.date() - timedelta(days=1) <= payload.day <= now.date() + timedelta(days=90):
        raise HTTPException(422, "Search the next 90 days")
    start = datetime.combine(payload.day, time(9), zone).astimezone(UTC)
    limit = start + timedelta(days=7)
    attendees = set(payload.attendee_ids)
    # Read each person's facts once, not for every half-hour slot. No private
    # busy/leave contents are included in the response.
    facts = {
        actor: (preferences(actor), store.get_member(actor), busy_intervals(actor))
        for actor in attendees
    }
    leave = {actor: [] for actor in attendees}
    for project in store.get_organization_projects(org.id):
        for holiday in store.get_project_holidays(project):
            if holiday.source != "project":
                continue
            recipients = (
                attendees.intersection(project.member_ids)
                if holiday.member_id is None
                else attendees.intersection([holiday.member_id])
            )
            for actor in recipients:
                leave[actor].append((holiday, ZoneInfo(project.timezone)))
    while start < limit and len(slots) < 5:
        end = start + timedelta(minutes=payload.duration_minutes)
        valid = start > now and start.astimezone(zone).weekday() < 5
        valid = valid and end.astimezone(zone).time() <= time(17)
        for actor, (prefs, member, intervals) in facts.items():
            local = start.astimezone(ZoneInfo(prefs.timezone))
            working_start = datetime.combine(
                local.date(), time(prefs.workday_start), ZoneInfo(prefs.timezone)
            ).astimezone(UTC)
            valid = valid and member is not None and local.weekday() < 5
            valid = (
                valid
                and start >= working_start
                and end
                <= working_start + timedelta(hours=member.capacity_hours_per_day if member else 0)
            )
            valid = valid and not any(a < end and b > start for a, b, _ in intervals)
            valid = valid and not any(
                holiday.start_date
                <= (end - timedelta(microseconds=1)).astimezone(leave_zone).date()
                and holiday.end_date >= start.astimezone(leave_zone).date()
                for holiday, leave_zone in leave[actor]
            )
        if valid:
            slots.append({"starts_at": start, "ends_at": end})
        start += timedelta(minutes=30)
    return {
        "slots": slots,
        "note": "Suggestions use Arc bookings, leave, focus and fresh "
        "connected-calendar snapshots. Other calendar availability is unknown. "
        "Booking checks again before saving.",
    }
