"""Organization-wide holidays and targeted time off, administered separately from teams."""

from datetime import UTC, datetime
from uuid import UUID
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException, Query, Response

from ..dependencies import current_user
from ..models import Organization
from ..organization_models import OrganizationTimeOff, TimeOffCreate
from ..store import store
from .access import organization_for

router = APIRouter(tags=["organization"])


def fresh_admin(org_id: UUID, user: dict[str, str]) -> tuple[dict[str, str], Organization]:
    fresh = store.get_user(UUID(user["id"]))
    if not fresh or fresh.get("token_version", "1") != user.get("token_version", "1"):
        raise HTTPException(status_code=401, detail="Invalid or expired token")
    return fresh, organization_for(org_id, fresh, admin=True)


def time_off_for(org, actor, admin=False):
    return sorted(
        [
            row
            if admin or row.member_ids is None
            else row.model_copy(update={"member_ids": [actor]})
            for row in store.workspace_records("organization_time_off", organization_id=org.id)
            if admin or row.member_ids is None or actor in row.member_ids
        ],
        key=lambda row: (row.start_date, str(row.id)),
    )


@router.get("/organizations/{org_id}/time-off")
def list_time_off(
    org_id: UUID,
    response: Response,
    limit: int | None = Query(default=None, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    user=Depends(current_user),
):
    org = organization_for(org_id, user)
    actor = UUID(user["id"])
    rows = time_off_for(org, actor, actor in org.admin_ids)
    response.headers["X-Total-Count"] = str(len(rows))
    return rows[offset : offset + limit] if limit else rows[offset:]


@router.post("/organizations/{org_id}/time-off", status_code=201)
def create_time_off(org_id: UUID, payload: TimeOffCreate, user=Depends(current_user)):
    def apply():
        fresh, org = fresh_admin(org_id, user)
        existing = store.workspace_records("organization_time_off", id=payload.id)
        if existing:
            row = existing[0]
            if (
                row.organization_id != org.id
                or str(row.created_by) != fresh["id"]
                or row.model_dump(include=set(TimeOffCreate.model_fields)) != payload.model_dump()
            ):
                raise HTTPException(409, "This time-off ID has already been used")
            return row
        if payload.member_ids and any(actor not in org.member_ids for actor in payload.member_ids):
            raise HTTPException(400, "Assign time off to organization members only")
        if payload.start_date < datetime.now(ZoneInfo(payload.timezone)).date():
            raise HTTPException(422, "Assign time off from today onward")
        return store.save_workspace_record(
            "organization_time_off",
            OrganizationTimeOff(
                organization_id=org.id, created_by=UUID(fresh["id"]), **payload.model_dump()
            ),
        )

    return store.atomic(apply)


@router.delete("/organizations/{org_id}/time-off/{record_id}", status_code=204)
def cancel_time_off(org_id: UUID, record_id: UUID, user=Depends(current_user)):
    def apply():
        fresh, _ = fresh_admin(org_id, user)
        found = store.workspace_records(
            "organization_time_off", id=record_id, organization_id=org_id
        )
        if not found:
            raise HTTPException(404, "Time off not found")
        row = found[0]
        if not row.cancelled_at:
            if row.end_date < datetime.now(ZoneInfo(row.timezone)).date():
                raise HTTPException(409, "Past time off is retained as history")
            row.cancelled_at, row.cancelled_by = datetime.now(UTC), UUID(fresh["id"])
            store.save_workspace_record("organization_time_off", row)

    store.atomic(apply)
