from uuid import UUID

from fastapi import APIRouter, HTTPException

from ..calculations import build_member_summary
from ..models import (
    Holiday,
    HolidayCreate,
    Issue,
    IssueCreate,
    IssueUpdate,
    Member,
    MemberCreate,
    Sprint,
    SprintCreate,
    SprintSummary,
    WorkLog,
    WorkLogCreate,
)
from ..store import store

router = APIRouter(tags=["legacy"])


@router.post("/members", response_model=Member, status_code=201)
def create_member(payload: MemberCreate) -> Member:
    return store.add_member(Member(**payload.model_dump()))


@router.post("/sprints", response_model=Sprint, status_code=201)
def create_sprint(payload: SprintCreate) -> Sprint:
    if payload.end_date < payload.start_date:
        raise HTTPException(status_code=400, detail="end_date must be on or after start_date")
    return store.add_sprint(Sprint(**payload.model_dump()))


@router.post("/sprints/{sprint_id}/members/{member_id}", response_model=Sprint)
def add_member_to_sprint(sprint_id: UUID, member_id: UUID) -> Sprint:
    sprint = store.get_sprint(sprint_id)
    if not sprint:
        raise HTTPException(status_code=404, detail="Sprint not found")
    if member_id not in store.members:
        raise HTTPException(status_code=404, detail="Member not found")
    if member_id not in sprint.member_ids:
        sprint.member_ids.append(member_id)
    return store.save_sprint(sprint)


@router.post("/holidays", response_model=Holiday, status_code=201)
def create_holiday(payload: HolidayCreate) -> Holiday:
    if payload.end_date < payload.start_date:
        raise HTTPException(status_code=400, detail="end_date must be on or after start_date")
    if payload.member_id not in store.members:
        raise HTTPException(status_code=404, detail="Member not found")
    return store.add_holiday(Holiday(**payload.model_dump()))


@router.post("/work-logs", response_model=WorkLog, status_code=201)
def create_work_log(payload: WorkLogCreate) -> WorkLog:
    if not store.get_sprint(payload.sprint_id):
        raise HTTPException(status_code=404, detail="Sprint not found")
    if payload.member_id not in store.members:
        raise HTTPException(status_code=404, detail="Member not found")
    return store.add_work_log(WorkLog(**payload.model_dump()))


@router.get("/sprints/{sprint_id}/issues", response_model=list[Issue])
def list_sprint_issues(sprint_id: UUID) -> list[Issue]:
    if not store.get_sprint(sprint_id):
        raise HTTPException(status_code=404, detail="Sprint not found")
    return store.get_sprint_issues(sprint_id)


@router.post("/issues", response_model=Issue, status_code=201)
def create_issue(payload: IssueCreate) -> Issue:
    sprint = store.get_sprint(payload.sprint_id)
    if not sprint:
        raise HTTPException(status_code=404, detail="Sprint not found")
    if payload.assignee_id and payload.assignee_id not in sprint.member_ids:
        raise HTTPException(status_code=400, detail="Assignee is not part of the sprint")
    return store.add_issue(Issue(**payload.model_dump()))


@router.patch("/issues/{issue_id}", response_model=Issue)
def update_issue(issue_id: UUID, payload: IssueUpdate) -> Issue:
    issue = store.get_issue(issue_id)
    if not issue:
        raise HTTPException(status_code=404, detail="Issue not found")
    if payload.assignee_id:
        sprint = store.get_sprint(issue.sprint_id)
        if not sprint or payload.assignee_id not in sprint.member_ids:
            raise HTTPException(status_code=400, detail="Assignee is not part of the sprint")
    for field, value in payload.model_dump(exclude_unset=True).items():
        setattr(issue, field, value)
    return store.save_issue(issue)


@router.get("/sprints/{sprint_id}/summary", response_model=SprintSummary)
def get_sprint_summary(sprint_id: UUID) -> SprintSummary:
    sprint = store.get_sprint(sprint_id)
    if not sprint:
        raise HTTPException(status_code=404, detail="Sprint not found")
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
