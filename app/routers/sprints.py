from datetime import UTC, datetime
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException

from ..calculations import build_member_summary
from ..dependencies import current_user, require_project_member, require_project_sprint
from ..insights import build_burndown, build_signals
from ..models import (
    Holiday,
    HolidayCreate,
    Issue,
    IssueCreate,
    IssueUpdate,
    Sprint,
    SprintCreate,
    SprintNarrative,
    SprintSummary,
    WorkLog,
    WorkLogCreate,
    WorkStatus,
)
from ..narrator import narrate
from ..store import store

router = APIRouter(tags=["sprints"])


@router.post("/projects/{project_id}/sprints", response_model=Sprint, status_code=201)
def create_project_sprint(
    project_id: UUID, payload: SprintCreate, user: dict[str, str] = Depends(current_user)
) -> Sprint:
    require_project_member(project_id, user)
    return store.add_sprint(Sprint(project_id=project_id, **payload.model_dump()))


@router.get("/projects/{project_id}/sprints", response_model=list[Sprint])
def list_project_sprints(
    project_id: UUID, user: dict[str, str] = Depends(current_user)
) -> list[Sprint]:
    require_project_member(project_id, user)
    return [sprint for sprint in store.sprints.values() if sprint.project_id == project_id]


@router.post("/projects/{project_id}/holidays", response_model=Holiday, status_code=201)
def create_project_holiday(
    project_id: UUID, payload: HolidayCreate, user: dict[str, str] = Depends(current_user)
) -> Holiday:
    project = require_project_member(project_id, user)
    if payload.member_id not in project.member_ids:
        raise HTTPException(status_code=400, detail="Member is not part of the project")
    return store.add_holiday(Holiday(**payload.model_dump()))


@router.post("/projects/{project_id}/work-logs", response_model=WorkLog, status_code=201)
def create_project_work_log(
    project_id: UUID, payload: WorkLogCreate, user: dict[str, str] = Depends(current_user)
) -> WorkLog:
    project, _ = require_project_sprint(project_id, payload.sprint_id, user)
    if payload.member_id not in project.member_ids:
        raise HTTPException(status_code=400, detail="Member is not part of the project")
    return store.add_work_log(WorkLog(**payload.model_dump()))


@router.get("/projects/{project_id}/work-logs", response_model=list[WorkLog])
def list_project_work_logs(
    project_id: UUID, user: dict[str, str] = Depends(current_user)
) -> list[WorkLog]:
    return store.get_project_work_logs(require_project_member(project_id, user))


@router.get("/projects/{project_id}/sprints/{sprint_id}/summary", response_model=SprintSummary)
def get_project_sprint_summary(
    project_id: UUID, sprint_id: UUID, user: dict[str, str] = Depends(current_user)
) -> SprintSummary:
    return _summarise(*require_project_sprint(project_id, sprint_id, user))


def _summarise(project, sprint: Sprint) -> SprintSummary:
    holidays = store.get_project_holidays(project)
    work_logs = store.get_sprint_work_logs(sprint)
    issues = store.get_sprint_issues(sprint.id)
    today = datetime.now(UTC).date()
    members = [
        build_member_summary(sprint, member, holidays, work_logs)
        for member in store.get_project_members(project)
    ]
    total_available = round(sum(member.available_hours for member in members), 2)
    total_worked = round(sum(member.hours_worked for member in members), 2)
    completed_points = sum(member.story_points_completed for member in members)
    completion = completed_points / sprint.committed_story_points * 100
    burndown = build_burndown(sprint, issues, today)
    return SprintSummary(
        sprint=sprint,
        total_available_hours=total_available,
        total_hours_worked=total_worked,
        committed_story_points=sprint.committed_story_points,
        completed_story_points=completed_points,
        completion_percent=round(completion, 1),
        members=members,
        scoped_story_points=sum(issue.story_points for issue in issues),
        burndown=burndown,
        signals=build_signals(sprint, members, issues, burndown, today),
        ai_summary=(
            f"The team completed {completed_points} of {sprint.committed_story_points} "
            f"story points and logged {total_worked} of {total_available} available hours."
        ),
    )


@router.get(
    "/projects/{project_id}/sprints/{sprint_id}/narrative", response_model=SprintNarrative
)
def get_project_sprint_narrative(
    project_id: UUID, sprint_id: UUID, user: dict[str, str] = Depends(current_user)
) -> SprintNarrative:
    """A written read on the sprint, from the same facts the summary reports.

    The model call is cached on those facts, so repeated views of an unchanged
    sprint cost nothing, and a rule-based narrative stands in when it is
    unavailable. Check `generated_by` to see which one you got.
    """
    project, sprint = require_project_sprint(project_id, sprint_id, user)
    summary = _summarise(project, sprint)
    return narrate(
        sprint=sprint,
        members=summary.members,
        signals=summary.signals,
        burndown=summary.burndown,
        scoped_story_points=summary.scoped_story_points,
        completion_percent=summary.completion_percent,
        today=datetime.now(UTC).date(),
    )


@router.get("/projects/{project_id}/sprints/{sprint_id}/issues", response_model=list[Issue])
def list_project_sprint_issues(
    project_id: UUID, sprint_id: UUID, user: dict[str, str] = Depends(current_user)
) -> list[Issue]:
    require_project_sprint(project_id, sprint_id, user)
    return store.get_sprint_issues(sprint_id)


@router.post("/projects/{project_id}/issues", response_model=Issue, status_code=201)
def create_project_issue(
    project_id: UUID, payload: IssueCreate, user: dict[str, str] = Depends(current_user)
) -> Issue:
    project, _ = require_project_sprint(project_id, payload.sprint_id, user)
    if payload.assignee_id and payload.assignee_id not in project.member_ids:
        raise HTTPException(status_code=400, detail="Assignee is not part of the project")
    issue = Issue(**payload.model_dump())
    if issue.status is WorkStatus.DONE:
        issue.completed_on = datetime.now(UTC).date()
    return store.add_issue(issue)


@router.patch("/projects/{project_id}/issues/{issue_id}", response_model=Issue)
def update_project_issue(
    project_id: UUID,
    issue_id: UUID,
    payload: IssueUpdate,
    user: dict[str, str] = Depends(current_user),
) -> Issue:
    require_project_member(project_id, user)
    issue = store.get_issue(issue_id)
    if not issue:
        raise HTTPException(status_code=404, detail="Issue not found")
    project, _ = require_project_sprint(project_id, issue.sprint_id, user)
    if payload.assignee_id and payload.assignee_id not in project.member_ids:
        raise HTTPException(status_code=400, detail="Assignee is not part of the project")
    for field, value in payload.model_dump(exclude_unset=True).items():
        setattr(issue, field, value)
    if issue.status is WorkStatus.DONE and issue.completed_on is None:
        issue.completed_on = datetime.now(UTC).date()
    elif issue.status is not WorkStatus.DONE:
        issue.completed_on = None
    return store.save_issue(issue)
