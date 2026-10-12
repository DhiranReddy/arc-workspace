"""Availability projections. Never share another workspace's leave reason."""

from datetime import UTC, datetime, time, timedelta
from uuid import NAMESPACE_URL, uuid5
from zoneinfo import ZoneInfo

from .models import Holiday


def organization_time_off(database, organization_id):
    if organization_id is None:
        return []
    return [
        row
        for row in database.workspace_records(
            "organization_time_off", organization_id=organization_id
        )
        if not row.cancelled_at
    ]


def inherited_holidays(database, project, personal):
    found = []
    origins = {}
    for leave in personal:
        if leave.project_id and leave.project_id not in origins:
            origins[leave.project_id] = database.get_project(leave.project_id)
        origin = origins.get(leave.project_id)
        if (
            leave.project_id != project.id
            and leave.member_id in project.member_ids
            and project.organization_id
            and origin
            and origin.organization_id == project.organization_id
            and leave.member_id in origin.member_ids
        ):
            found.append(
                leave.model_copy(
                    update={
                        "id": uuid5(NAMESPACE_URL, f"arc:availability:{project.id}:{leave.id}"),
                        "project_id": project.id,
                        "reason": "Unavailable",
                        "source": "availability",
                    }
                )
            )
    for row in organization_time_off(database, project.organization_id):
        targets = (
            [None]
            if row.member_ids is None
            else [actor for actor in row.member_ids if actor in project.member_ids]
        )
        for actor in targets:
            found.append(
                Holiday(
                    id=uuid5(
                        NAMESPACE_URL, f"arc:organization-time-off:{project.id}:{row.id}:{actor}"
                    ),
                    project_id=project.id,
                    member_id=actor,
                    start_date=row.start_date,
                    end_date=row.end_date,
                    half_day=row.half_day,
                    reason=row.label if actor is None else "Assigned time off",
                    source="organization",
                )
            )
    return found


def away_intervals(database, actor):
    """All-day busy markers in the record's calendar zone, including no-project members.

    Half days remain conservatively busy for booking (there is no AM/PM choice).
    Capacity continues to deduct exactly half a day via Holiday projections.
    """
    found = []
    for org in database.get_user_organizations(actor):
        for row in organization_time_off(database, org.id):
            if row.member_ids is None or actor in row.member_ids:
                zone = ZoneInfo(row.timezone)
                found.append(
                    (
                        datetime.combine(row.start_date, time(), zone).astimezone(UTC),
                        datetime.combine(row.end_date + timedelta(days=1), time(), zone).astimezone(
                            UTC
                        ),
                        "away",
                    )
                )
    for row in database.get_personal_holidays([actor]):
        project = database.get_project(row.project_id) if row.project_id else None
        zone = ZoneInfo(project.timezone if project else "UTC")
        found.append(
            (
                datetime.combine(row.start_date, time(), zone).astimezone(UTC),
                datetime.combine(row.end_date + timedelta(days=1), time(), zone).astimezone(UTC),
                "away",
            )
        )
    return found
