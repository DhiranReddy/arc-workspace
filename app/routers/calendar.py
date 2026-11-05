"""The team's calendar, as a feed Google Calendar, Outlook or Apple Calendar can
subscribe to: sprints, everyone's leave, and the daily standup.

A calendar app fetches without signing in, so each person's feed address
carries a signed key of their own. It stops working when they leave the
project, or when they reset it.
"""

from datetime import UTC, datetime, timedelta
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, Response

from ..auth import create_calendar_token, decode_calendar_token
from ..config import settings
from ..dependencies import current_user, oauth2_scheme, require_project_member
from ..store import store

router = APIRouter(tags=["calendar"])


def _escape(text: str) -> str:
    return text.replace("\\", "\\\\").replace(";", "\\;").replace(",", "\\,").replace("\n", "\\n")


def _fold(line: str) -> str:
    """Lines longer than 75 bytes continue on the next, after a space (RFC 5545)."""
    data, out = line.encode(), []
    while len(data) > 75:
        cut = 75
        while (data[cut] & 0xC0) == 0x80:  # not inside a character
            cut -= 1
        out.append(data[:cut].decode())
        data = b" " + data[cut:]
    out.append(data.decode())
    return "\r\n".join(out)


def _event(uid: str, summary: str, start, end, stamp: str, extra: list[str] = ()) -> list[str]:
    """An all-day event from `start` to `end`, both days included."""
    return [
        "BEGIN:VEVENT",
        f"UID:{uid}@ai-auto-scrum",
        f"DTSTAMP:{stamp}",
        f"DTSTART;VALUE=DATE:{start:%Y%m%d}",
        f"DTEND;VALUE=DATE:{end + timedelta(days=1):%Y%m%d}",
        f"SUMMARY:{_escape(summary)}",
        *extra,
        "END:VEVENT",
    ]


def feed(project) -> str:
    stamp = f"{datetime.now(UTC):%Y%m%dT%H%M%SZ}"
    names = {member.id: member.name for member in store.get_project_members(project)}
    lines = [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "PRODID:-//Arc//Team calendar//EN",
        "CALSCALE:GREGORIAN",
        f"X-WR-CALNAME:{_escape(project.name)}",
        f"X-WR-TIMEZONE:{project.timezone}",
    ]
    for sprint in store.get_project_sprints(project.id):
        lines += _event(
            f"sprint-{sprint.id}",
            sprint.name + (f": {sprint.goal}" if sprint.goal else ""),
            sprint.start_date,
            sprint.end_date,
            stamp,
            [f"DESCRIPTION:{_escape(f'{sprint.committed_story_points} points committed')}"],
        )
    for leave in store.get_project_holidays(project):
        who = names.get(leave.member_id, "The whole team") if leave.member_id else "The whole team"
        lines += _event(
            f"leave-{leave.id}",
            f"{who} away"
            + (" (half day)" if leave.half_day else "")
            + (
                f": {leave.reason}"
                if leave.reason and (project.access_policy == 1 or not leave.member_id)
                else ""
            ),
            leave.start_date,
            leave.end_date,
            stamp,
            ["TRANSP:TRANSPARENT"],
        )
    if project.standup_post_time:
        hour, minute = project.standup_post_time.split(":")
        start = datetime.now(UTC).astimezone().date()
        lines += [
            "BEGIN:VEVENT",
            f"UID:standup-{project.id}@ai-auto-scrum",
            f"DTSTAMP:{stamp}",
            f"DTSTART;TZID={project.timezone}:{start:%Y%m%d}T{hour}{minute}00",
            "DURATION:PT15M",
            "RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR",
            f"SUMMARY:{_escape(f'{project.name} standup')}",
            "END:VEVENT",
        ]
    lines.append("END:VCALENDAR")
    return "\r\n".join(_fold(line) for line in lines) + "\r\n"


def _address(request: Request, token: str) -> str:
    base = settings.public_url.rstrip("/") or str(request.base_url).rstrip("/")
    return f"{base}/calendar/{token}.ics"


@router.get("/projects/{project_id}/calendar-feed")
def calendar_feed_link(
    project_id: UUID, request: Request, user: dict[str, str] = Depends(current_user)
) -> dict[str, str]:
    """Your address for subscribing to this project's calendar. Keep it to yourself."""
    require_project_member(project_id, user)
    stored = store.get_user(UUID(user["id"]))
    return {"url": _address(request, create_calendar_token(stored, project_id))}


@router.post("/projects/{project_id}/calendar-feed/reset")
def reset_calendar_feed(
    project_id: UUID,
    request: Request,
    token: str = Depends(oauth2_scheme),
    user: dict[str, str] = Depends(current_user),
) -> dict[str, str]:
    """A new address; every one given out before stops working, in every project."""

    def apply():
        fresh = current_user(token)
        if fresh["id"] != user["id"]:
            raise HTTPException(401, "Invalid or expired token")
        require_project_member(project_id, fresh)
        fresh["calendar_version"] = str(int(fresh.get("calendar_version", "1")) + 1)
        store.add_user(fresh)
        return {"url": _address(request, create_calendar_token(fresh, project_id))}

    return store.atomic(apply)


@router.get("/calendar/{token}.ics")
def calendar_file(token: str) -> Response:
    found = decode_calendar_token(token, store.get_user)
    project = store.get_project(found[1]) if found else None
    if not found or not project or UUID(found[0]["id"]) not in project.member_ids:
        raise HTTPException(status_code=404, detail="Not found")
    return Response(
        feed(project),
        media_type="text/calendar; charset=utf-8",
        # The URL itself grants access, so a shared device must not retain it.
        headers={"Cache-Control": "private, no-store"},
    )
