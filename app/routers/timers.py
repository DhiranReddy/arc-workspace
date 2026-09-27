"""A timer on a story: started, paused, and stopped into a work log.

Logged hours are what the planner's cost of a point is measured from, and
typing them in at the end of a day is guesswork. One timer each: starting
another stops the first, and logs it.
"""

from datetime import UTC, datetime
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException

from ..dependencies import current_user, require_project_member
from ..models import Issue, Project, Timer, TimerStart, TimerStopped, TimerView, WorkLog
from ..store import store

router = APIRouter(tags=["timers"])

# Shorter than this is a mis-click, not work.
SHORTEST = 60


def _label(project: Project, issue: Issue) -> str:
    return f"{project.key}-{issue.number} {issue.title}" if issue.number else issue.title


def _view(project: Project, timer: Timer) -> TimerView | None:
    issue = store.get_issue(timer.issue_id)
    if not issue:
        return None
    return TimerView(
        issue_id=issue.id,
        label=_label(project, issue),
        running=timer.started_at is not None,
        elapsed_seconds=int(timer.elapsed(datetime.now(UTC))),
    )


def _stop(timer: Timer, user: dict[str, str]) -> TimerStopped | None:
    """Log what the timer ran, and end it. Nothing is logged for under a minute."""
    store.delete_timer(timer.id)
    project = store.get_project(timer.project_id)
    issue = store.get_issue(timer.issue_id)
    seconds = timer.elapsed(datetime.now(UTC))
    if not project or not issue or not issue.sprint_id:
        return None
    hours = round(seconds / 3600, 2)
    if seconds >= SHORTEST:
        store.add_work_log(
            WorkLog(
                sprint_id=issue.sprint_id,
                member_id=UUID(user["id"]),
                title=issue.title,
                hours_worked=hours,
                issue_id=issue.id,
            )
        )
        store.record(project.id, user, f"{user['name']} logged {hours:g}h on {issue.title}")
    return TimerStopped(
        logged_hours=hours if seconds >= SHORTEST else 0, label=_label(project, issue)
    )


def _mine(project_id: UUID, user: dict[str, str]) -> tuple[Project, Timer]:
    project = require_project_member(project_id, user)
    timer = store.get_timer(UUID(user["id"]))
    if not timer or timer.project_id != project_id:
        raise HTTPException(status_code=404, detail="No timer is running")
    return project, timer


@router.get("/projects/{project_id}/timer", response_model=TimerView | None)
def my_timer(project_id: UUID, user: dict[str, str] = Depends(current_user)) -> TimerView | None:
    project = require_project_member(project_id, user)
    timer = store.get_timer(UUID(user["id"]))
    return _view(project, timer) if timer and timer.project_id == project_id else None


@router.post("/projects/{project_id}/timer", response_model=TimerView)
def start_timer(
    project_id: UUID, payload: TimerStart, user: dict[str, str] = Depends(current_user)
) -> TimerView:
    """Time a story in a sprint. A timer already running is stopped and logged."""
    project = require_project_member(project_id, user)
    issue = store.get_issue(payload.issue_id)
    if not issue or issue.project_id != project_id:
        raise HTTPException(status_code=404, detail="Issue not found")
    sprint = store.get_sprint(issue.sprint_id) if issue.sprint_id else None
    if not sprint or sprint.closed_at:
        raise HTTPException(
            status_code=409, detail="Time is logged against a sprint: put the story in one first"
        )
    if running := store.get_timer(UUID(user["id"])):
        _stop(running, user)
    timer = store.save_timer(
        Timer(
            id=UUID(user["id"]),
            project_id=project_id,
            issue_id=issue.id,
            started_at=datetime.now(UTC),
        )
    )
    return _view(project, timer)


@router.post("/projects/{project_id}/timer/pause", response_model=TimerView)
def pause_timer(project_id: UUID, user: dict[str, str] = Depends(current_user)) -> TimerView:
    project, timer = _mine(project_id, user)
    if timer.started_at:
        timer.banked = timer.elapsed(datetime.now(UTC))
        timer.started_at = None
        store.save_timer(timer)
    return _view(project, timer)


@router.post("/projects/{project_id}/timer/resume", response_model=TimerView)
def resume_timer(project_id: UUID, user: dict[str, str] = Depends(current_user)) -> TimerView:
    project, timer = _mine(project_id, user)
    if not timer.started_at:
        timer.started_at = datetime.now(UTC)
        store.save_timer(timer)
    return _view(project, timer)


@router.post("/projects/{project_id}/timer/stop", response_model=TimerStopped)
def stop_timer(project_id: UUID, user: dict[str, str] = Depends(current_user)) -> TimerStopped:
    """End the timer, logging its time against the story's sprint."""
    _, timer = _mine(project_id, user)
    stopped = _stop(timer, user)
    if stopped is None:
        raise HTTPException(status_code=409, detail="That story is no longer in a sprint")
    return stopped
