"""Check a reviewed proposal against the facts the planner used."""

import hashlib
import json
from datetime import date

from fastapi import HTTPException

from .calculations import member_capacity
from .models import Holiday, Issue, Member, PlanApply, Project, Sprint, WorkLog
from .planner import hours_per_point


def planning_revision(
    project: Project,
    sprint: Sprint,
    members: list[Member],
    holidays: list[Holiday],
    issues: list[Issue],
    logs: list[WorkLog],
    today: date,
) -> str:
    def rows(records):
        return [
            record.model_dump(mode="json") for record in sorted(records, key=lambda r: str(r.id))
        ]

    facts = {
        "sprint": sprint.model_dump(mode="json"),
        "timezone": project.timezone,
        "members": rows(members),
        "holidays": rows(holidays),
        "issues": rows(issues),
        "logs": rows(logs),
        "day": today.isoformat(),
    }
    from .workspace import blocked_hours

    facts["busy_hours"] = {
        str(member.id): blocked_hours(sprint, member, holidays) for member in members
    }
    encoded = json.dumps(facts, sort_keys=True, separators=(",", ":")).encode()
    return hashlib.sha256(encoded).hexdigest()


def check_plan_capacity(
    sprint: Sprint,
    members: list[Member],
    holidays: list[Holiday],
    issues: list[Issue],
    logs: list[WorkLog],
    assignments: list[PlanApply],
    allow_over_capacity: bool,
) -> None:
    """An explicit override is required to introduce or increase an overload."""
    changes = {row.issue_id: row for row in assignments}
    rate = hours_per_point(logs, issues)
    before = {member.id: 0.0 for member in members}
    after = dict(before)
    for issue in issues:
        if issue.sprint_id == sprint.id and issue.assignee_id in before:
            before[issue.assignee_id] += issue.story_points * rate
        row = changes.get(issue.id)
        owner = row.assignee_id if row else issue.assignee_id
        in_sprint = issue.sprint_id == sprint.id or (row is not None and owner is not None)
        if in_sprint and owner in after:
            points = (
                row.story_points if row and row.story_points is not None else issue.story_points
            )
            after[owner] += points * rate
    if allow_over_capacity:
        return
    overloaded = []
    for member in members:
        _, _, available = member_capacity(sprint, member, holidays)
        if after[member.id] > available + 0.01 and after[member.id] > before[member.id] + 0.01:
            overloaded.append(f"{member.name} by {after[member.id] - available:g} hours")
    if overloaded:
        raise HTTPException(
            status_code=409,
            detail="This plan exceeds available time: "
            + ", ".join(overloaded)
            + ". Reduce the work, change owners, or explicitly accept the overload.",
        )
