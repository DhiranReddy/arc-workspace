"""One-to-ones booked with teammates: when the next conversation is.

A lead books anyone's; everyone books and sees their own. What was agreed in
one becomes stories on the backlog, where the work already lives, rather than
a second list here.
"""

from datetime import UTC, datetime, timedelta
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException

from ..dependencies import current_user, is_lead, require_project_member
from ..models import OneOnOne, OneOnOneCreate
from ..store import store

router = APIRouter(tags=["one-on-ones"])

# Still shown this long after it started, so a meeting running over stays up.
RUNNING = timedelta(hours=2)


@router.get("/projects/{project_id}/one-on-ones", response_model=list[OneOnOne])
def list_one_on_ones(
    project_id: UUID, user: dict[str, str] = Depends(current_user)
) -> list[OneOnOne]:
    """Upcoming one-to-ones, soonest first: everyone's for a lead, else your own."""
    project = require_project_member(project_id, user)
    lead = is_lead(project, user)
    since = datetime.now(UTC) - RUNNING
    return sorted(
        (
            meeting
            for meeting in store.get_project_one_on_ones(project_id)
            if meeting.at >= since and (lead or str(meeting.member_id) == user["id"])
        ),
        key=lambda meeting: meeting.at,
    )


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
    project = require_project_member(project_id, user)
    if member_id not in project.member_ids:
        raise HTTPException(status_code=404, detail="Member not found")
    if str(member_id) != user["id"] and not is_lead(project, user):
        raise HTTPException(status_code=403, detail="Only a lead books someone else's one-to-one")
    if payload.at < datetime.now(UTC) - RUNNING:
        raise HTTPException(status_code=400, detail="That time has already passed")
    return store.save_one_on_one(
        OneOnOne(
            project_id=project_id,
            member_id=member_id,
            booked_by=UUID(user["id"]),
            **payload.model_dump(),
        )
    )


@router.delete("/projects/{project_id}/one-on-ones/{meeting_id}", status_code=204)
def cancel_one_on_one(
    project_id: UUID, meeting_id: UUID, user: dict[str, str] = Depends(current_user)
) -> None:
    project = require_project_member(project_id, user)
    meeting = store.get_one_on_one(meeting_id)
    if not meeting or meeting.project_id != project_id:
        raise HTTPException(status_code=404, detail="One-to-one not found")
    if str(meeting.member_id) != user["id"] and not is_lead(project, user):
        raise HTTPException(status_code=403, detail="Only a lead cancels someone else's one-to-one")
    store.delete_one_on_one(meeting_id)
