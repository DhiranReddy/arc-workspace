"""One-to-ones booked with teammates: when the next conversation is.

A lead books anyone's; everyone books and sees their own. What was agreed in
one becomes stories on the backlog, where the work already lives, rather than
a second list here.
"""

from datetime import UTC, datetime, timedelta
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Response

from ..dependencies import current_user, is_manager_of, require_project_member
from ..models import OneOnOne, OneOnOneCreate
from ..store import store

router = APIRouter(tags=["one-on-ones"])

# Still shown this long after it started, so a meeting running over stays up.
RUNNING = timedelta(hours=2)


@router.get("/projects/{project_id}/one-on-ones", response_model=list[OneOnOne])
def list_one_on_ones(
    project_id: UUID,
    response: Response,
    limit: int | None = Query(default=None, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    user: dict[str, str] = Depends(current_user),
) -> list[OneOnOne]:
    """Upcoming one-to-ones, soonest first: everyone's for a lead, else your own."""
    project = require_project_member(project_id, user)
    since = datetime.now(UTC) - RUNNING
    meetings = sorted(
        (
            meeting
            for meeting in store.get_project_one_on_ones(project_id)
            if meeting.at >= since
            and (
                is_manager_of(project, user, meeting.member_id)
                or str(meeting.member_id) == user["id"]
            )
        ),
        key=lambda meeting: meeting.at,
    )
    response.headers["X-Total-Count"] = str(len(meetings))
    return meetings[offset : offset + limit] if limit else meetings[offset:]


@router.post(
    "/projects/{project_id}/members/{member_id}/one-on-ones",
    response_model=OneOnOne,
    status_code=201,
)
def book_one_on_one(
    project_id: UUID,
    member_id: UUID,
    payload: OneOnOneCreate,
    user: dict[str, str] = Depends(current_user),
) -> OneOnOne:
    def apply():
        actor = UUID(user["id"])
        fresh = store.get_user(actor)
        if not fresh or fresh.get("token_version", "1") != user.get("token_version", "1"):
            raise HTTPException(status_code=401, detail="Invalid or expired token")
        project = require_project_member(project_id, fresh)
        if member_id not in project.member_ids:
            raise HTTPException(status_code=404, detail="Member not found")
        if member_id != actor and not is_manager_of(project, fresh, member_id):
            raise HTTPException(status_code=403, detail="Only your manager books this one-to-one")
        if payload.at < datetime.now(UTC) - RUNNING:
            raise HTTPException(status_code=400, detail="That time has already passed")
        if project.access_policy == 2 and project.organization_id:
            from .organization import conflicts

            organization = store.get_organization(project.organization_id)
            if organization and conflicts(
                organization,
                [member_id, actor],
                payload.at,
                payload.at + timedelta(minutes=30),
            ):
                raise HTTPException(409, "Someone is already booked, away or protecting focus then")
        return store.save_one_on_one(
            OneOnOne(
                project_id=project_id,
                member_id=member_id,
                booked_by=actor,
                **payload.model_dump(),
            )
        )

    return store.atomic(apply)


@router.delete("/projects/{project_id}/one-on-ones/{meeting_id}", status_code=204)
def cancel_one_on_one(
    project_id: UUID, meeting_id: UUID, user: dict[str, str] = Depends(current_user)
) -> None:
    actor = UUID(user["id"])

    def apply():
        fresh = store.get_user(actor)
        if not fresh or fresh.get("token_version", "1") != user.get("token_version", "1"):
            raise HTTPException(status_code=401, detail="Invalid or expired token")
        project = require_project_member(project_id, fresh)
        meeting = store.get_one_on_one(meeting_id)
        if not meeting or meeting.project_id != project_id:
            raise HTTPException(status_code=404, detail="One-to-one not found")
        if meeting.member_id != actor and not is_manager_of(project, fresh, meeting.member_id):
            raise HTTPException(
                status_code=403, detail="Only a lead cancels someone else's one-to-one"
            )
        store.delete_one_on_one(meeting_id)

    store.atomic(apply)
