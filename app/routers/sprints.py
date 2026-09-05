from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException

from ..calculations import build_member_summary
from ..dependencies import current_user, require_project_member, require_project_sprint
from ..models import (
    Holiday,
    HolidayCreate,
    Issue,
    IssueCreate,
    IssueUpdate,
    Sprint,
    SprintCreate,
    SprintSummary,
    WorkLog,
    WorkLogCreate,
)
from ..store import store

router = APIRouter(tags=["sprints"])


@router.post("/projects/{project_id}/sprints", response_model=Sprint, status_code=201)
def create_project_sprint(
    project_id: UUID, payload: SprintCreate, user: dict[str, str] = Depends(current_user)
) -> Sprint:
    project = require_project_member(project_id, user)
    if payload.end_date < payload.start_date:
        raise HTTPException(status_code=400, detail="end_date must be on or after start_date")
    return store.add_sprint(
        Sprint(project_id=project_id, member_ids=project.member_ids.copy(), **payload.model_dump())
    )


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
    if payload.end_date < payload.start_date:
        raise HTTPException(status_code=400, detail="end_date must be on or after start_date")
    if payload.member_id not in project.member_ids:
        raise HTTPException(status_code=400, detail="Member is not part of the project")
    return store.add_holiday(Holiday(**payload.model_dump()))


@router.post("/projects/{project_id}/work-logs", response_model=WorkLog, status_code=201)
def create_project_work_log(
    project_id: UUID, payload: WorkLogCreate, user: dict[str, str] = Depends(current_user)
) -> WorkLog:
    project = require_project_member(project_id, user)
    sprint = require_project_sprint(project_id, payload.sprint_id, user)
    if payload.member_id not in project.member_ids or payload.member_id not in sprint.member_ids:
        raise HTTPException(status_code=400, detail="Member is not part of the sprint")
    return store.add_work_log(WorkLog(**payload.model_dump()))


@router.get("/projects/{project_id}/sprints/{sprint_id}/summary", response_model=SprintSummary)
def get_project_sprint_summary(
    project_id: UUID, sprint_id: UUID, user: dict[str, str] = Depends(current_user)
) -> SprintSummary:
    sprint = require_project_sprint(project_id, sprint_id, user)
    members = [
        build_member_summary(
            sprint, member, store.get_sprint_holidays(sprint), store.get_sprint_work_logs(sprint)
        )
        for member in store.get_sprint_members(sprint)
    ]
    total_available = round(sum(member.available_hours for member in members), 2)
    total_worked = round(sum(member.hours_worked for member in members), 2)
    completed_points = sum(member.story_points_completed for member in members)
    completion = completed_points / sprint.committed_story_points * 100
    return SprintSummary(
        sprint=sprint,
        total_available_hours=total_available,
        total_hours_worked=total_worked,
        committed_story_points=sprint.committed_story_points,
        completed_story_points=completed_points,
        completion_percent=round(completion, 1),
        members=members,
        ai_summary=(
            f"The team completed {completed_points} of {sprint.committed_story_points} "
            f"story points and logged {total_worked} of {total_available} available hours."
        ),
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
    project = require_project_member(project_id, user)
    sprint = require_project_sprint(project_id, payload.sprint_id, user)
    if payload.assignee_id and (
        payload.assignee_id not in project.member_ids
        or payload.assignee_id not in sprint.member_ids
    ):
        raise HTTPException(status_code=400, detail="Assignee is not part of the sprint")
    return store.add_issue(Issue(**payload.model_dump()))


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
    sprint = require_project_sprint(project_id, issue.sprint_id, user)
    if payload.assignee_id and payload.assignee_id not in sprint.member_ids:
        raise HTTPException(status_code=400, detail="Assignee is not part of the sprint")
    for field, value in payload.model_dump(exclude_unset=True).items():
        setattr(issue, field, value)
    return store.save_issue(issue)
