"""A timer on a story: started, paused, and stopped into a work log.

Logged hours are what the planner's cost of a point is measured from, and
typing them in at the end of a day is guesswork. One timer each: starting
another stops the first, and logs it.
"""

from datetime import UTC, datetime
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException

from ..dependencies import current_user, require_project_member
from ..models import (
    Issue,
    MutationReceipt,
    Project,
    Timer,
    TimerAction,
    TimerSettlement,
    TimerStart,
    TimerStopped,
    TimerView,
    WorkLog,
    WorkStatus,
)
from ..mutations import fingerprint, replay_receipt
from ..store import store

router = APIRouter(tags=["timers"])


def _fresh_user(user: dict[str, str]) -> dict[str, str]:
    actor = store.get_user(UUID(user["id"]))
    if not actor or actor.get("token_version", "1") != user.get("token_version", "1"):
        raise HTTPException(status_code=401, detail="Invalid or expired token")
    return actor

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
        project_id=project.id,
        label=_label(project, issue),
        running=timer.started_at is not None,
        elapsed_seconds=int(timer.elapsed(datetime.now(UTC))),
        run_id=timer.run_id,
        version=timer.version,
        settling=timer.settling,
    )


def _finish(timer: Timer, user: dict[str, str]) -> TimerStopped | None:
    """Log what the timer ran, and end it. Nothing is logged for under a minute."""
    previous = store.get_timer_settlement(timer.run_id)
    if previous:
        return previous.result
    current = store.get_timer(timer.id)
    if not current or current.run_id != timer.run_id or not current.settling:
        raise HTTPException(status_code=409, detail="The timer changed; refresh before stopping it")
    timer = current
    project = store.get_project(timer.project_id)
    issue = store.get_issue(timer.issue_id)
    if not project or not issue or not issue.sprint_id:
        return None
    sprint = store.get_sprint(issue.sprint_id)
    if not sprint or sprint.closed_at:
        raise HTTPException(status_code=409, detail="The sprint is closed; timed work is retained")
    seconds = timer.banked
    hours = round(seconds / 3600, 2)
    if seconds >= SHORTEST:
        store.add_work_log(
            WorkLog(
                id=timer.work_log_id,
                sprint_id=issue.sprint_id,
                member_id=timer.id,
                title=issue.title,
                hours_worked=hours,
                issue_id=issue.id,
            )
        )
        store.record(project.id, user, f"{user['name']} logged {hours:g}h on {issue.title}")
    store.delete_timer(timer.id)
    result = TimerStopped(
        logged_hours=hours if seconds >= SHORTEST else 0, label=_label(project, issue)
    )
    store.save_timer_settlement(
        TimerSettlement(
            id=timer.run_id,
            project_id=timer.project_id,
            actor_id=timer.id,
            result=result,
        )
    )
    return result


def _freeze(timer: Timer) -> Timer:
    current = store.get_timer(timer.id)
    if not current or current.run_id != timer.run_id:
        raise HTTPException(status_code=409, detail="The timer changed; refresh before stopping it")
    if current.settling:
        return current
    return store.save_timer(
        current.model_copy(
            update={
                "banked": current.elapsed(datetime.now(UTC)),
                "started_at": None,
                "work_log_id": current.work_log_id or current.run_id,
                "settling": True,
                "version": current.version + 1,
            }
        )
    )


def _stop(timer: Timer, user: dict[str, str]) -> TimerStopped | None:
    # Outside an enclosing transaction, freeze is a separate durable phase.
    # A failed settlement can be retried without counting the wait as work.
    previous = store.get_timer_settlement(timer.run_id)
    if previous:
        return previous.result
    frozen = store.atomic(lambda: _freeze(timer))
    return store.atomic(lambda: _finish(frozen, user))


def _guard(timer: Timer | None, payload: TimerAction, *, stopping=False):
    if "expected_run_id" in payload.model_fields_set:
        if (timer.run_id if timer else None) != payload.expected_run_id:
            raise HTTPException(
                status_code=409,
                detail=("Your timer changed in another window. Refresh before changing it."),
            )
    if payload.expected_version is not None and (
        not timer
        or (timer.version != payload.expected_version and not (stopping and timer.settling))
    ):
        raise HTTPException(status_code=409, detail="Your timer changed. Refresh and try again.")


def _can_time(project_id: UUID, issue_id: UUID):
    issue = store.get_issue(issue_id)
    if not issue or issue.project_id != project_id:
        raise HTTPException(status_code=404, detail="Issue not found")
    if issue.split_into or issue.status is WorkStatus.DONE:
        raise HTTPException(status_code=409, detail="Choose an unfinished, active story to time")
    sprint = store.get_sprint(issue.sprint_id) if issue.sprint_id else None
    if not sprint or sprint.closed_at:
        raise HTTPException(
            status_code=409,
            detail=("Time is logged against an open sprint: put the story in one first"),
        )
    return issue


def _transition(project_id, payload, user, kind, change):
    operation_id = payload.operation_id or uuid4()
    request_hash = fingerprint(
        f"timer:{kind}",
        payload.model_dump(
            mode="json",
            exclude={"operation_id"},
            exclude_unset=True,
        ),
    )

    def attempt():
        fresh = _fresh_user(user)
        require_project_member(project_id, fresh)
        previous = replay_receipt(operation_id, project_id, fresh, kind, request_hash)
        if previous:
            return previous.timer
        current = store.get_timer(UUID(fresh["id"]))
        _guard(current, payload)
        result = change(current, fresh)
        store.save_mutation(
            MutationReceipt(
                id=operation_id,
                project_id=project_id,
                actor_id=UUID(fresh["id"]),
                kind=kind,
                fingerprint=request_hash,
                timer=result,
            )
        )
        return result

    return store.atomic(attempt)


def settle_issue_timers(project_id: UUID, issue_ids: list[UUID]) -> None:
    """Account for each person's time before moving or archiving their work."""
    for timer in store.get_issue_timers(project_id, issue_ids):
        owner = store.get_user(timer.id)
        if not owner:
            owner = {"id": str(timer.id), "name": "A former member"}
        if _stop(timer, owner) is None:
            raise HTTPException(
                status_code=409, detail="Timed work could not be logged; timer retained"
            )


def _mine(project_id: UUID, user: dict[str, str]) -> tuple[Project, Timer]:
    project = require_project_member(project_id, user)
    timer = store.get_timer(UUID(user["id"]))
    if not timer or timer.project_id != project_id:
        raise HTTPException(status_code=404, detail="No timer is running")
    return project, timer


@router.get("/projects/{project_id}/timer", response_model=TimerView | None)
def my_timer(project_id: UUID, user: dict[str, str] = Depends(current_user)) -> TimerView | None:
    require_project_member(project_id, user)
    timer = store.get_timer(UUID(user["id"]))
    if not timer:
        return None
    project = store.get_project(timer.project_id)
    if not project or UUID(user["id"]) not in project.member_ids:
        return None
    return _view(project, timer)


@router.post("/projects/{project_id}/timer", response_model=TimerView)
def start_timer(
    project_id: UUID, payload: TimerStart, user: dict[str, str] = Depends(current_user)
) -> TimerView:
    """Time a story in a sprint. A timer already running is stopped and logged."""

    def change(running, fresh):
        project = require_project_member(project_id, fresh)
        issue = _can_time(project_id, payload.issue_id)
        if running:
            require_project_member(running.project_id, fresh)
            if running.settling:
                raise HTTPException(status_code=409, detail="Retry stopping the timer first")
            if running.issue_id == issue.id:
                return _view(project, running)
            if _stop(running, fresh) is None:
                raise HTTPException(
                    status_code=409, detail="Stop the previous timer first; its time is retained"
                )
        timer = store.save_timer(
            Timer(
                id=UUID(fresh["id"]),
                project_id=project_id,
                issue_id=issue.id,
                run_id=uuid4(),
                started_at=datetime.now(UTC),
            )
        )
        return _view(project, timer)

    return _transition(project_id, payload, user, "timer_start", change)


@router.post("/projects/{project_id}/timer/pause", response_model=TimerView)
def pause_timer(
    project_id: UUID,
    payload: TimerAction = TimerAction(),
    user: dict[str, str] = Depends(current_user),
) -> TimerView:
    def change(current, fresh):
        project, timer = _mine(project_id, fresh)
        if timer.settling:
            raise HTTPException(status_code=409, detail="Retry stopping this timer first")
        if timer.started_at:
            timer = timer.model_copy(
                update={
                    "banked": timer.elapsed(datetime.now(UTC)),
                    "started_at": None,
                    "version": timer.version + 1,
                }
            )
            store.save_timer(timer)
        return _view(project, timer)

    return _transition(project_id, payload, user, "timer_pause", change)


@router.post("/projects/{project_id}/timer/resume", response_model=TimerView)
def resume_timer(
    project_id: UUID,
    payload: TimerAction = TimerAction(),
    user: dict[str, str] = Depends(current_user),
) -> TimerView:
    def change(current, fresh):
        project, timer = _mine(project_id, fresh)
        if timer.settling:
            raise HTTPException(
                status_code=409, detail="Retry stopping this timer before resuming it"
            )
        _can_time(project_id, timer.issue_id)
        if not timer.started_at:
            timer = timer.model_copy(
                update={"started_at": datetime.now(UTC), "version": timer.version + 1}
            )
            store.save_timer(timer)
        return _view(project, timer)

    return _transition(project_id, payload, user, "timer_resume", change)


@router.post("/projects/{project_id}/timer/stop", response_model=TimerStopped)
def stop_timer(
    project_id: UUID,
    payload: TimerAction = TimerAction(),
    user: dict[str, str] = Depends(current_user),
) -> TimerStopped:
    """End the timer, logging its time against the story's sprint."""
    operation_id = payload.operation_id or uuid4()
    request_hash = fingerprint(
        "timer:timer_stop",
        payload.model_dump(
            mode="json",
            exclude={"operation_id"},
            exclude_unset=True,
        ),
    )

    def previous():
        fresh = _fresh_user(user)
        require_project_member(project_id, fresh)
        receipt = replay_receipt(operation_id, project_id, fresh, "timer_stop", request_hash)
        return receipt.stopped if receipt else None

    def freeze():
        if result := previous():
            return result
        fresh = _fresh_user(user)
        if payload.expected_run_id:
            settled = store.get_timer_settlement(payload.expected_run_id)
            if (
                settled
                and settled.project_id == project_id
                and settled.actor_id == UUID(fresh["id"])
            ):
                return settled.result
        _, timer = _mine(project_id, fresh)
        _guard(timer, payload, stopping=True)
        return _freeze(timer)

    frozen = store.atomic(freeze)

    def finish():
        if result := previous():
            return result
        fresh = _fresh_user(user)
        stopped = frozen if isinstance(frozen, TimerStopped) else _finish(frozen, fresh)
        if stopped is None:
            raise HTTPException(
                status_code=409, detail="That story is no longer in a sprint; timer retained"
            )
        store.save_mutation(
            MutationReceipt(
                id=operation_id,
                project_id=project_id,
                actor_id=UUID(fresh["id"]),
                kind="timer_stop",
                fingerprint=request_hash,
                stopped=stopped,
            )
        )
        return stopped

    return store.atomic(finish)
