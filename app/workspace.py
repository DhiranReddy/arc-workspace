"""Shared, permission-aware workspace facts and interval arithmetic."""

from datetime import UTC, datetime, time, timedelta
from uuid import NAMESPACE_URL, UUID, uuid5
from zoneinfo import ZoneInfo

from .store import store
from .workspace_models import AuditEvent, WorkPreferences


def identity(user_id, key):
    return uuid5(NAMESPACE_URL, f"arc:{user_id}:{key}")


def preferences(user_id):
    return next(
        iter(store.workspace_records("work_preferences", user_id=user_id)),
        WorkPreferences(id=user_id, user_id=user_id),
    )


def audit(org_id, actor_id, action, target_id):
    if org_id:
        store.save_workspace_record(
            "audit_events",
            AuditEvent(
                organization_id=org_id,
                actor_id=UUID(str(actor_id)),
                action=action,
                target_id=target_id,
            ),
        )


def busy_intervals(member_id, exclude_event=None):
    from .time_off import away_intervals

    meetings = away_intervals(store, member_id)
    for org in store.get_user_organizations(member_id):
        meetings.extend(
            (e.starts_at, e.ends_at, "meeting")
            for e in store.get_organization_events(org.id)
            if member_id in e.invited_ids
            and e.id != exclude_event
            and not e.cancelled_at
            and e.responses.get(str(member_id)) != "declined"
        )
    seen = set()
    for project in store.get_user_projects(member_id):
        for m in store.get_project_one_on_ones(project.id):
            if m.id not in seen and member_id in (m.member_id, m.booked_by):
                seen.add(m.id)
                meetings.append((m.at, m.at + timedelta(minutes=30), "meeting"))
    meetings.extend(
        (b.starts_at, b.ends_at, "focus")
        for b in store.workspace_records("focus_blocks", user_id=member_id)
    )
    now = datetime.now(UTC)
    for connection in store.workspace_records("calendar_connections", user_id=member_id):
        # Stale availability is never silently treated as current.
        if connection.synced_at and now - connection.synced_at < timedelta(hours=24):
            meetings.extend((b.starts_at, b.ends_at, "meeting") for b in connection.busy)
    return meetings


def merged_seconds(intervals):
    end = None
    total = 0
    for start, stop in sorted(intervals):
        if stop <= start:
            continue
        left = max(start, end) if end else start
        if stop > left:
            total += (stop - left).total_seconds()
        end = max(end, stop) if end else stop
    return total


def blocked_hours(sprint, member, holidays):
    """Union busy intervals in local workdays; leave and overlaps never double count.

    A half-day has no AM/PM field, so deduct the smaller of the busy union and
    the remaining day's hours rather than pretending to know its timing.
    Focus is the additional time not already occupied by meetings.
    """
    prefs = preferences(member.id)
    project = store.get_project(sprint.project_id)
    zone = ZoneInfo(
        prefs.timezone
        if store.workspace_records("work_preferences", user_id=member.id)
        else (project.timezone if project else "UTC")
    )
    intervals = busy_intervals(member.id)
    meeting = total = 0.0
    day = sprint.start_date
    while day <= sprint.end_date:
        if day.weekday() < 5:
            leave = max(
                (
                    0.5 if h.half_day else 1
                    for h in holidays
                    if h.member_id in (None, member.id) and h.start_date <= day <= h.end_date
                ),
                default=0,
            )
            cap = member.capacity_hours_per_day * (1 - leave)
            start = datetime.combine(day, time(prefs.workday_start), zone).astimezone(UTC)
            # Do not spill a workday into tomorrow, including 24-hour profiles.
            stop = min(
                start + timedelta(hours=member.capacity_hours_per_day),
                datetime.combine(day + timedelta(days=1), time(), zone).astimezone(UTC),
            )
            clipped = [
                (max(a, start), min(b, stop), kind)
                for a, b, kind in intervals
                if kind != "away" and a < stop and b > start
            ]
            meeting += min(
                cap, merged_seconds([(a, b) for a, b, k in clipped if k == "meeting"]) / 3600
            )
            total += min(cap, merged_seconds([(a, b) for a, b, _ in clipped]) / 3600)
        day += timedelta(days=1)
    return round(meeting, 2), round(max(0, total - meeting), 2)
