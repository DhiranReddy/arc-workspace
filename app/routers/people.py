"""Personal leave and consent-based recognition, scoped to the current project."""

from datetime import UTC, datetime
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Response

from ..company import delegated, policy, review_leave, validate_leave
from ..dependencies import current_user, is_manager_of, require_project_lead, require_project_member
from ..models import (
    Holiday,
    HolidayCreate,
    LeaveDecision,
    LeaveRequest,
    LeaveRequestCreate,
    Project,
    Recognition,
    RecognitionCreate,
)
from ..store import store

router = APIRouter(tags=["people"])


def fresh_member(project_id: UUID, user: dict[str, str]) -> tuple[dict[str, str], Project]:
    fresh = store.get_user(UUID(user["id"]))
    if not fresh or fresh.get("token_version", "1") != user.get("token_version", "1"):
        raise HTTPException(status_code=401, detail="Invalid or expired token")
    return fresh, require_project_member(project_id, fresh)


@router.get("/projects/{project_id}/leave-requests", response_model=list[LeaveRequest])
def requests(
    project_id: UUID,
    response: Response,
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    user: dict[str, str] = Depends(current_user),
):
    project = require_project_member(project_id, user)
    actor = UUID(user["id"])
    visible_member_ids = {actor}
    delegated_sources = set()
    org = store.get_organization(project.organization_id) if project.organization_id else None
    if org:
        delegated_sources = {
            member_id
            for member_id in project.member_ids
            if delegated(org, actor, member_id, "leave")
        }
    for member_id in project.member_ids:
        if is_manager_of(project, {"id": str(actor)}, member_id):
            visible_member_ids.add(member_id)
        elif (
            org
            and member_id in org.member_ids
            and any(
                is_manager_of(project, {"id": str(source)}, member_id)
                for source in delegated_sources
            )
        ):
            visible_member_ids.add(member_id)
    rows, total = store.get_project_leave_requests_page(
        project_id, visible_member_ids, offset, limit
    )
    response.headers["X-Total-Count"] = str(total)
    return rows


@router.post("/projects/{project_id}/leave-requests", response_model=LeaveRequest, status_code=201)
def request_leave(
    project_id: UUID, payload: LeaveRequestCreate, user: dict[str, str] = Depends(current_user)
):
    def apply():
        fresh, project = fresh_member(project_id, user)
        if payload.member_id != UUID(fresh["id"]):
            raise HTTPException(status_code=403, detail="Request leave only for yourself")
        if project.access_policy == 2 and str(payload.member_id) not in project.reporting_lines:
            raise HTTPException(
                status_code=409,
                detail="Ask an admin to assign your manager before requesting leave",
            )
        org = store.get_organization(project.organization_id) if project.organization_id else None
        previous = store.get_leave_request(payload.id)
        if previous:
            if (
                previous.project_id != project_id
                or previous.model_dump(include=set(LeaveRequestCreate.model_fields))
                != payload.model_dump()
                or previous.status == "cancelled"
            ):
                raise HTTPException(409, "This leave request ID has already been used")
            return previous
        if org and not policy(org).leave_requests_enabled:
            raise HTTPException(
                status_code=409,
                detail="Leave requests are disabled until an organization admin enables them",
            )
        record = LeaveRequest(project_id=project_id, **payload.model_dump())
        if org:
            validate_leave(org, record)
        return store.save_leave_request(record)

    return store.atomic(apply)


@router.post(
    "/projects/{project_id}/leave-requests/{request_id}/decision", response_model=LeaveRequest
)
def decide_leave(
    project_id: UUID,
    request_id: UUID,
    payload: LeaveDecision,
    user: dict[str, str] = Depends(current_user),
):
    def apply():
        fresh, project = fresh_member(project_id, user)
        request = store.get_leave_request(request_id)
        if not project or not request or request.project_id != project_id:
            raise HTTPException(status_code=404, detail="Leave request not found")
        if not review_leave(project, request, UUID(fresh["id"])):
            raise HTTPException(
                status_code=403, detail="Only the assigned manager can decide this request"
            )
        if request.status != "pending":
            raise HTTPException(status_code=409, detail="This request has already been decided")
        request.status = "approved" if payload.decision == "approve" else "declined"
        org = store.get_organization(project.organization_id) if project.organization_id else None
        if org and payload.decision == "approve":
            validate_leave(org, request, exclude=request.id)
        request.decided_by, request.decided_at = UUID(fresh["id"]), datetime.now(UTC)
        if request.status == "approved":
            store.add_holiday(
                Holiday(
                    id=request.id,
                    project_id=project_id,
                    **request.model_dump(include=set(HolidayCreate.model_fields)),
                )
            )
        store.save_leave_request(request)
        from ..workspace import audit

        audit(project.organization_id, fresh["id"], f"leave.{request.status}", request.id)
        store.record(project_id, fresh, "A leave request was decided")
        return request

    return store.atomic(apply)


@router.delete("/projects/{project_id}/leave-requests/{request_id}", status_code=204)
def cancel_request(
    project_id: UUID, request_id: UUID, user: dict[str, str] = Depends(current_user)
):
    def apply():
        fresh, _ = fresh_member(project_id, user)
        request = store.get_leave_request(request_id)
        if not request or request.project_id != project_id or str(request.member_id) != fresh["id"]:
            raise HTTPException(status_code=404, detail="Leave request not found")
        if request.status not in ("pending", "approved"):
            raise HTTPException(status_code=409, detail="This leave request is already closed")
        if request.status == "approved":
            store.delete_holiday(request.id)
        request.status = "cancelled"
        store.save_leave_request(request)

    store.atomic(apply)


@router.get("/projects/{project_id}/recognitions", response_model=list[Recognition])
def recognitions(
    project_id: UUID,
    response: Response,
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    user: dict[str, str] = Depends(current_user),
):
    require_project_member(project_id, user)
    actor = UUID(user["id"])
    rows, total = store.get_project_recognitions_page(project_id, actor, offset, limit)
    response.headers["X-Total-Count"] = str(total)
    return rows


@router.post("/projects/{project_id}/recognitions", response_model=Recognition, status_code=201)
def appreciate(
    project_id: UUID, payload: RecognitionCreate, user: dict[str, str] = Depends(current_user)
):
    if not payload.message.strip():
        raise HTTPException(status_code=422, detail="Write what you appreciated")
    actor = UUID(user["id"])

    def apply():
        fresh, project = fresh_member(project_id, user)
        require_project_lead(project_id, fresh, "send team appreciation")
        if payload.member_id not in project.member_ids:
            raise HTTPException(status_code=404, detail="Member not found")
        if payload.member_id == actor:
            raise HTTPException(status_code=403, detail="Appreciate a teammate, not yourself")
        return store.save_recognition(
            Recognition(project_id=project_id, author_id=actor, **payload.model_dump())
        )

    return store.atomic(apply)


@router.post(
    "/projects/{project_id}/recognitions/{recognition_id}/share", response_model=Recognition
)
def share_recognition(
    project_id: UUID, recognition_id: UUID, user: dict[str, str] = Depends(current_user)
):
    def apply():
        fresh, _ = fresh_member(project_id, user)
        recognition = store.get_recognition(recognition_id)
        if (
            not recognition
            or recognition.project_id != project_id
            or recognition.member_id != UUID(fresh["id"])
        ):
            raise HTTPException(status_code=404, detail="Recognition not found")
        recognition.shared = True
        return store.save_recognition(recognition)

    return store.atomic(apply)
