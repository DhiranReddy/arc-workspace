"""Organization operations, independent of project membership and private reviews."""

from datetime import UTC, datetime, timedelta
from uuid import UUID
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException, Query, Response

from ..company import policy
from ..dependencies import current_user
from ..models import (
    OrganizationAnnouncement,
    OrganizationAnnouncementCreate,
    OrganizationEvent,
    OrganizationEventCreate,
    OrganizationEventResponse,
)
from ..organization_models import EventReschedule, OrganizationOperation
from ..store import store
from ..workspace import audit, busy_intervals
from .access import organization_for
from .calendar import _escape, _fold
from .time_off import time_off_for

router = APIRouter(tags=["organization"])


def fresh_actor(user):
    actor = store.get_user(UUID(user["id"]))
    if not actor or actor.get("token_version", "1") != user.get("token_version", "1"):
        raise HTTPException(401, "Invalid or expired token")
    return actor


def organization_events(organization_id, actor, admin=False):
    return sorted(
        (
            event
            for event in store.get_organization_events(organization_id)
            if admin or actor in event.invited_ids
        ),
        key=lambda event: event.starts_at,
    )


@router.get("/organizations")
def organizations(
    response: Response,
    limit: int | None = Query(default=None, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    user: dict[str, str] = Depends(current_user),
):
    actor = UUID(user["id"])
    rows = [
        {
            "id": org.id,
            "name": org.name,
            "admin": actor in org.admin_ids,
            "timesheet_enabled": policy(org).timesheet_enabled,
            "expense_enabled": policy(org).expense_enabled,
            "leave_requests_enabled": policy(org).leave_requests_enabled,
            **({"finance": True} if actor in org.finance_ids else {}),
        }
        for org in store.get_user_organizations(actor)
    ]
    response.headers["X-Total-Count"] = str(len(rows))
    return rows[offset : offset + limit] if limit else rows[offset:]


@router.get("/organizations/{organization_id}/ai-usage")
def organization_ai_usage(
    organization_id: UUID,
    response: Response,
    limit: int = Query(default=31, ge=1, le=366),
    user: dict[str, str] = Depends(current_user),
):
    """Organization-admin operational totals, never model content or identity."""
    org = organization_for(organization_id, user, admin=True)
    rows = sorted(
        store.workspace_records("ai_usage", scope_id=org.id, scope_type="organization"),
        key=lambda row: row.day,
        reverse=True,
    )
    response.headers["X-Total-Count"] = str(len(rows))
    return [
        {
            "day": row.day,
            "requests": row.requests,
            "reserved_tokens": row.reserved_tokens,
            "input_chars": row.input_chars,
            "successes": row.successes,
            "fallbacks": row.fallbacks,
            "total_latency_ms": row.total_latency_ms,
        }
        for row in rows[:limit]
    ]


@router.get("/organizations/{organization_id}/feed")
def organization_feed(
    organization_id: UUID,
    response: Response,
    limit: int | None = Query(default=None, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    user: dict[str, str] = Depends(current_user),
):
    org = organization_for(organization_id, user)
    actor = UUID(user["id"])
    announcements = store.get_organization_announcements(org.id)
    events = organization_events(org.id, actor)
    time_off = time_off_for(org, actor)
    response.headers["X-Announcements-Total-Count"] = str(len(announcements))
    response.headers["X-Events-Total-Count"] = str(len(events))
    response.headers["X-Time-Off-Total-Count"] = str(len(time_off))
    def page(rows):
        return rows[offset : offset + limit] if limit else rows[offset:]
    return {
        "organization_id": org.id,
        "name": org.name,
        "announcements": page(announcements),
        "events": page(events),
        "time_off": page(time_off),
    }


@router.get("/organizations/{organization_id}/dashboard")
def organization_dashboard(
    organization_id: UUID,
    response: Response,
    limit: int | None = Query(default=None, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    user: dict[str, str] = Depends(current_user),
):
    org = organization_for(organization_id, user, admin=True)
    projects = store.get_organization_projects(org.id)
    people = []
    # A deliberately explicit public-profile allowlist. Never serialize User,
    # private journals, feedback, tokens or connected-provider identifiers.
    for person_id in org.member_ids:
        person = store.get_member(person_id)
        account = store.get_user(person_id) if not person else None
        if not person and not account:
            continue
        assignments = [
            {
                "id": project.id,
                "name": project.name,
                "key": project.key,
                "lead": person_id == project.owner_id or person_id in project.lead_ids,
                "manager": person_id in project.manager_ids,
                "reports_to": project.reporting_lines.get(str(person_id)),
            }
            for project in projects
            if person_id in project.member_ids
        ]
        people.append(
            {
                "id": person_id,
                "name": person.name if person else account.get("name", "Team member"),
                "email": person.email if person else account.get("email", ""),
                "title": person.title if person else "Profile not completed",
                "skills": person.skills if person else "",
                "avatar": person.avatar if person else "",
                "capacity_hours_per_day": person.capacity_hours_per_day if person else None,
                "admin": person_id in org.admin_ids,
                "finance": person_id in org.finance_ids,
                "projects": assignments,
            }
        )
    projects_view = [
        {
            "id": p.id,
            "name": p.name,
            "key": p.key,
            "member_count": len(p.member_ids),
            "owner_id": p.owner_id,
            "manager_ids": p.manager_ids,
            "member_ids": p.member_ids,
            "access_policy": p.access_policy,
        }
        for p in projects
    ]
    announcements = store.get_organization_announcements(org.id)
    events = organization_events(org.id, UUID(user["id"]), admin=True)
    time_off = time_off_for(org, UUID(user["id"]), admin=True)
    collections = {
        "people": people,
        "projects": projects_view,
        "announcements": announcements,
        "events": events,
        "time_off": time_off,
    }
    for key, rows in collections.items():
        response.headers[f"X-{key.replace('_', '-')}-Total-Count"] = str(len(rows))

    def page(rows):
        return rows if limit is None else rows[offset : offset + limit]

    return {
        "organization_id": org.id,
        "name": org.name,
        "owner_id": org.owner_id,
        "people": page(people),
        "projects": page(projects_view),
        "announcements": page(announcements),
        "events": page(events),
        "time_off": page(time_off),
    }


@router.post("/organizations/{organization_id}/announcements", status_code=201)
def announce(
    organization_id: UUID,
    payload: OrganizationAnnouncementCreate,
    user: dict[str, str] = Depends(current_user),
):
    def apply():
        fresh = fresh_actor(user)
        org = organization_for(organization_id, fresh, admin=True)
        existing = store.get_organization_announcement(payload.id)
        if existing:
            if (
                existing.organization_id != org.id
                or str(existing.author_id) != fresh["id"]
                or existing.model_dump(include=set(type(payload).model_fields))
                != payload.model_dump()
            ):
                raise HTTPException(status_code=409, detail="This send ID has already been used")
            return existing
        result = store.save_organization_announcement(
            OrganizationAnnouncement(
                organization_id=org.id,
                author_id=UUID(fresh["id"]),
                **payload.model_dump(),
            )
        )
        audit(org.id, fresh["id"], "announcement.published", result.id)
        return result

    return store.atomic(apply)


def conflicts(org, attendees, start, end, exclude=None):
    """Busy markers only; org admins do not get personal leave or meeting text."""
    busy = set()
    wanted = set(attendees)
    for person in wanted:
        # Cross-workspace commitments expose only a busy marker, never text.
        # Reacceptance excludes its own invitation across every read path.
        for a, b, _ in busy_intervals(person, exclude_event=exclude):
            if a < end and b > start:
                busy.add(person)
    for event in store.get_organization_events(org.id):
        if (
            event.id != exclude
            and not event.cancelled_at
            and event.starts_at < end
            and event.ends_at > start
        ):
            busy.update(
                person
                for person in event.invited_ids
                if person in wanted and event.responses.get(str(person)) != "declined"
            )
    for project in store.get_organization_projects(org.id):
        zone = ZoneInfo(project.timezone)
        first = start.astimezone(zone).date()
        last = (end - timedelta(microseconds=1)).astimezone(zone).date()
        for leave in store.get_project_holidays(project):
            # Projections have workspace-local dates for capacity. Booking
            # uses the original record's timezone through busy_intervals.
            if leave.source != "project":
                continue
            if leave.start_date <= last and leave.end_date >= first:
                busy.update(
                    wanted.intersection(project.member_ids)
                    if leave.member_id is None
                    else wanted.intersection([leave.member_id])
                )
        for meeting in store.get_project_one_on_ones(project.id):
            # Legacy 1-on-1 records have no duration; reserve a conservative 30 minutes.
            if meeting.at < end and meeting.at + timedelta(minutes=30) > start:
                busy.update(wanted.intersection([meeting.member_id, meeting.booked_by]))
    return busy


@router.post("/organizations/{organization_id}/events", status_code=201)
def book_event(
    organization_id: UUID,
    payload: OrganizationEventCreate,
    user: dict[str, str] = Depends(current_user),
):
    def apply():
        fresh = fresh_actor(user)
        org = organization_for(organization_id, fresh, admin=True)
        existing = store.get_organization_event(payload.id)
        if existing:
            if (
                existing.organization_id != org.id
                or str(existing.booked_by) != fresh["id"]
                or existing.model_dump(include=set(type(payload).model_fields))
                != payload.model_dump()
            ):
                raise HTTPException(status_code=409, detail="This booking ID has already been used")
            return existing
        if payload.starts_at < datetime.now(UTC):
            raise HTTPException(status_code=422, detail="Choose a future start time")
        attendees = org.member_ids if payload.audience == "organization" else payload.attendee_ids
        if any(person not in org.member_ids for person in attendees):
            raise HTTPException(status_code=400, detail="Invite people from this organization only")
        busy = conflicts(org, attendees, payload.starts_at, payload.ends_at)
        if busy:
            names = [
                store.get_member(person).name
                for person in sorted(busy, key=str)
                if store.get_member(person)
            ]
            raise HTTPException(
                status_code=409, detail="Already booked or away: " + ", ".join(names)
            )
        result = store.save_organization_event(
            OrganizationEvent(
                organization_id=org.id,
                booked_by=UUID(fresh["id"]),
                invited_ids=list(attendees),
                **payload.model_dump(),
            )
        )
        audit(org.id, fresh["id"], "event.booked", result.id)
        return result

    return store.atomic(apply)


def event_for(org, event_id, actor, admin=False):
    event = store.get_organization_event(event_id)
    if (
        not event
        or event.organization_id != org.id
        or (not admin and actor not in event.invited_ids)
    ):
        raise HTTPException(status_code=404, detail="Event not found")
    return event


@router.put("/organizations/{organization_id}/events/{event_id}/response")
def respond_event(
    organization_id: UUID,
    event_id: UUID,
    payload: OrganizationEventResponse,
    user: dict[str, str] = Depends(current_user),
):
    def apply():
        fresh = fresh_actor(user)
        org = organization_for(organization_id, fresh)
        actor = UUID(fresh["id"])
        event = event_for(org, event_id, actor)
        if payload.expected_revision is not None and payload.expected_revision != event.revision:
            raise HTTPException(409, "This event changed. Review its new time before responding")
        if event.cancelled_at or event.ends_at <= datetime.now(UTC):
            raise HTTPException(status_code=409, detail="This event is cancelled or has ended")
        if payload.response != "declined":
            # Do not allow reacceptance after another event occupied a declined slot.
            if conflicts(org, [actor], event.starts_at, event.ends_at, exclude=event.id):
                raise HTTPException(
                    status_code=409, detail="You are already booked or away at this time"
                )
        event.responses[str(actor)] = payload.response
        return store.save_organization_event(event)

    return store.atomic(apply)


@router.post("/organizations/{organization_id}/events/{event_id}/reschedule")
def reschedule_event(
    organization_id: UUID, event_id: UUID, payload: EventReschedule, user=Depends(current_user)
):
    import hashlib
    import json

    fingerprint = hashlib.sha256(
        json.dumps(payload.model_dump(mode="json"), sort_keys=True).encode()
    ).hexdigest()

    def apply():
        fresh = fresh_actor(user)
        org = organization_for(organization_id, fresh, admin=True)
        event = event_for(org, event_id, UUID(fresh["id"]), admin=True)
        receipt = store.workspace_records("organization_operations", id=payload.operation_id)
        if receipt:
            row = receipt[0]
            if (
                row.organization_id != org.id
                or str(row.actor_id) != fresh["id"]
                or row.event_id != event_id
                or row.fingerprint != fingerprint
            ):
                raise HTTPException(409, "This rescheduling ID has already been used")
            return row.result
        if event.cancelled_at or event.starts_at <= datetime.now(UTC):
            raise HTTPException(409, "Only upcoming, active events can be rescheduled")
        if event.revision != payload.expected_revision:
            raise HTTPException(409, "This event changed. Reload its latest schedule")
        if payload.starts_at <= datetime.now(UTC):
            raise HTTPException(422, "Choose a future start time")
        if (
            event.starts_at == payload.starts_at
            and event.ends_at == payload.ends_at
            and event.timezone == payload.timezone
        ):
            raise HTTPException(422, "Choose a different schedule")
        attendees = [actor for actor in event.invited_ids if actor in org.member_ids]
        if not attendees:
            raise HTTPException(409, "No current members remain invited. Cancel this event")
        if conflicts(org, attendees, payload.starts_at, payload.ends_at, exclude=event.id):
            raise HTTPException(409, "One or more invitees are booked or away at the new time")
        event.starts_at, event.ends_at, event.timezone = (
            payload.starts_at,
            payload.ends_at,
            payload.timezone,
        )
        event.invited_ids, event.responses = attendees, {}
        event.revision += 1
        event.updated_at = datetime.now(UTC)
        store.save_organization_event(event)
        store.save_workspace_record(
            "organization_operations",
            OrganizationOperation(
                id=payload.operation_id,
                organization_id=org.id,
                actor_id=UUID(fresh["id"]),
                event_id=event.id,
                fingerprint=fingerprint,
                result=event.model_copy(deep=True),
            ),
        )
        audit(org.id, fresh["id"], "event.rescheduled", event.id)
        return event

    return store.atomic(apply)


@router.delete("/organizations/{organization_id}/events/{event_id}", status_code=204)
def cancel_event(
    organization_id: UUID, event_id: UUID, user: dict[str, str] = Depends(current_user)
):
    def apply():
        fresh = fresh_actor(user)
        org = organization_for(organization_id, fresh, admin=True)
        event = event_for(org, event_id, UUID(fresh["id"]), admin=True)
        if not event.cancelled_at:
            event.cancelled_at, event.cancelled_by = datetime.now(UTC), UUID(fresh["id"])
            event.revision += 1
            event.updated_at = event.cancelled_at
            store.save_organization_event(event)
            audit(org.id, fresh["id"], "event.cancelled", event.id)

    store.atomic(apply)


@router.get("/organizations/{organization_id}/events/{event_id}/calendar")
def event_calendar(
    organization_id: UUID, event_id: UUID, user: dict[str, str] = Depends(current_user)
):
    org = organization_for(organization_id, user)
    event = event_for(org, event_id, UUID(user["id"]), UUID(user["id"]) in org.admin_ids)
    lines = [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "PRODID:-//Arc//Organization events//EN",
        "CALSCALE:GREGORIAN",
        "BEGIN:VEVENT",
        f"UID:{event.id}@arc",
        f"DTSTAMP:{(event.updated_at or event.created_at):%Y%m%dT%H%M%SZ}",
        f"DTSTART:{event.starts_at:%Y%m%dT%H%M%SZ}",
        f"DTEND:{event.ends_at:%Y%m%dT%H%M%SZ}",
        f"SUMMARY:{_escape(event.title)}",
        f"DESCRIPTION:{_escape(event.description)}",
        f"LOCATION:{_escape(event.location)}",
        f"SEQUENCE:{event.revision}",
        "STATUS:CANCELLED" if event.cancelled_at else "STATUS:CONFIRMED",
        "END:VEVENT",
        "END:VCALENDAR",
    ]
    return Response(
        "\r\n".join(_fold(line) for line in lines) + "\r\n",
        media_type="text/calendar",
        headers={
            "Cache-Control": "no-store",
            "Content-Disposition": 'attachment; filename="arc-event.ics"',
        },
    )
