from datetime import UTC, datetime
from uuid import UUID

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, Response
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse, StreamingResponse

from .. import model, ratelimit
from ..auth import verify_password
from ..config import FRONTEND, settings
from ..demo import create_demo
from ..dependencies import (
    current_user,
    no_guest,
    require_project_lead,
    require_project_member,
)
from ..emailer import send_invitation
from ..live import watch
from ..models import (
    Activity,
    Invitation,
    InvitationCreate,
    Member,
    Organization,
    OwnershipTransfer,
    Project,
    ProjectCreate,
    ProjectUpdate,
    RoleChange,
)
from ..store import store
from ..transactions import atomic_write

router = APIRouter(tags=["projects"])


def fresh_actor(user: dict[str, str]) -> dict[str, str]:
    actor = store.get_user(UUID(user["id"]))
    if not actor or actor.get("token_version", "1") != user.get("token_version", "1"):
        raise HTTPException(status_code=401, detail="Invalid or expired token")
    return actor


@router.post("/projects", response_model=Project, status_code=201)
@atomic_write(lambda: store)
def create_project(
    payload: ProjectCreate,
    user: dict[str, str] = Depends(current_user),
) -> Project:
    user = fresh_actor(user)
    user_id = UUID(user["id"])
    name = payload.name.strip()
    if not name:
        raise HTTPException(status_code=422, detail="Project name must not be blank")
    key = payload.key.upper()
    if store.find_project_by_key(user_id, key):
        raise HTTPException(status_code=409, detail=f"You already have a project with key {key}")
    organization = (
        store.get_organization(payload.organization_id) if payload.organization_id else None
    )
    if payload.organization_id and (not organization or user_id not in organization.admin_ids):
        raise HTTPException(status_code=403, detail="Only an organization admin can add projects")
    if not organization:
        organization = store.save_organization(
            Organization(name=name, owner_id=user_id, member_ids=[user_id], admin_ids=[user_id])
        )
    if store.organization_project_count(organization.id) >= settings.max_projects_per_organization:
        raise HTTPException(
            status_code=422, detail="This organization has reached its project limit"
        )
    if not store.get_member(user_id):
        store.add_member(Member(id=user_id, name=user["name"], email=user["email"]))
    project = Project(
        name=name,
        key=key,
        timezone=payload.timezone,
        owner_id=user_id,
        member_ids=[user_id],
        organization_id=organization.id,
        access_policy=2,
        manager_ids=[user_id],
    )
    store.add_project(project)
    store.record(project.id, user, f"{user['name']} created {project.name}", "success")
    return project


@router.patch("/projects/{project_id}", response_model=Project)
def update_project(
    project_id: UUID, payload: ProjectUpdate, user: dict[str, str] = Depends(current_user)
) -> Project:
    def apply():
        fresh = fresh_actor(user)
        project = require_project_lead(project_id, fresh, "change settings")
        if payload.name is not None and not payload.name.strip():
            raise HTTPException(status_code=422, detail="Project name must not be blank")
        for field in payload.model_fields_set:
            value = getattr(payload, field)  # parsed, so columns stay columns
            # A null time turns that message off; a null name or timezone means nothing.
            if value is None and field in ("name", "timezone", "columns", "use_model"):
                continue
            setattr(project, field, value.strip() if field == "name" else value)
        return store.save_project(project)

    return store.atomic(apply)


def _require_owner(project_id: UUID, user: dict[str, str], action: str) -> Project:
    project = require_project_member(project_id, user)
    if project.owner_id != UUID(user["id"]):
        raise HTTPException(status_code=403, detail=f"Only the project owner can {action}")
    return project


@router.put("/projects/{project_id}/members/{member_id}/role", response_model=Project)
def change_role(
    project_id: UUID,
    member_id: UUID,
    payload: RoleChange,
    user: dict[str, str] = Depends(current_user),
) -> Project:
    """Make someone a lead, or a member again. The owner decides."""

    def apply():
        fresh = fresh_actor(user)
        project = _require_owner(project_id, fresh, "change roles")
        if member_id not in project.member_ids:
            raise HTTPException(status_code=404, detail="Member not found")
        if member_id == project.owner_id:
            raise HTTPException(status_code=400, detail="The owner is always a lead")
        leads = [lead for lead in project.lead_ids if lead != member_id]
        project.lead_ids = [*leads, member_id] if payload.role == "lead" else leads
        member = store.get_member(member_id)
        store.record(
            project_id,
            fresh,
            f"{member.name if member else 'A teammate'} is now "
            + ("a project lead" if payload.role == "lead" else "a member"),
        )
        return store.save_project(project)

    return store.atomic(apply)


@router.post("/projects/{project_id}/transfer", response_model=Project)
def transfer_ownership(
    project_id: UUID, payload: OwnershipTransfer, user: dict[str, str] = Depends(current_user)
) -> Project:
    """Hand the project to another member. The old owner stays on as a lead."""

    def apply():
        fresh = fresh_actor(user)
        project = _require_owner(project_id, fresh, "hand the project over")
        if not verify_password(payload.password, fresh["password_hash"]):
            ratelimit.failed_reauthentication(fresh["id"])
            raise HTTPException(status_code=403, detail="That password is not right")
        if payload.member_id not in project.member_ids or payload.member_id == project.owner_id:
            raise HTTPException(status_code=400, detail="Choose another member of this project")
        previous = project.owner_id
        project.owner_id = payload.member_id
        project.lead_ids = [lead for lead in project.lead_ids if lead != payload.member_id]
        project.lead_ids.append(previous)
        member = store.get_member(payload.member_id)
        name = member.name if member else "A teammate"
        store.record(project_id, fresh, f"{name} now owns the project")
        return store.save_project(project)

    return store.atomic(apply)


@router.get("/projects/{project_id}/events")
async def project_events(project_id: UUID, user: dict[str, str] = Depends(current_user)):
    """Server-sent events: "changed" whenever something in the project does.

    Read with fetch rather than EventSource, which cannot send the bearer token,
    so the token is never put in a URL where logs would keep it.
    """
    await run_in_threadpool(require_project_member, project_id, user)
    return StreamingResponse(
        watch(project_id, UUID(user["id"])),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"},
    )


@router.get("/projects/{project_id}/ai")
def ai_status(project_id: UUID, user: dict[str, str] = Depends(current_user)) -> dict:
    """What writes for this project, and how much of your allowance is left:
    what the settings page and the memory page report."""
    project = require_project_member(project_id, user)
    return {
        "configured": model.configured(),
        "use_model": project.use_model,
        "used": ratelimit.ai_used(user["id"]),
        "limit": ratelimit.AI_LIMIT,
        "window_seconds": ratelimit.AI_WINDOW,
        "health": model.health(project_id),
        "store": "PostgreSQL"
        if hasattr(store, "postgres")
        else "MongoDB"
        if settings.mongodb_url
        else "In memory",
    }


@router.get("/projects/{project_id}/activity", response_model=list[Activity])
def list_project_activity(
    project_id: UUID,
    response: Response,
    limit: int = Query(default=30, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    user: dict[str, str] = Depends(current_user),
) -> list[Activity]:
    """Page project activity, newest first; the default page contains 30 items."""
    require_project_member(project_id, user)
    activities, total = store.get_project_activity_page(project_id, offset, limit)
    response.headers["X-Total-Count"] = str(total)
    return activities


@router.post("/projects/demo", response_model=Project, status_code=201)
def create_demo_project(user: dict[str, str] = Depends(current_user)) -> Project:
    """A workspace with a team, sprints, journals and history already in it.

    Everything is dated from today, so the board, burndown, forecast and reviews
    all have something to show. The teammates have no accounts, so nothing in it
    ever emails a real person.
    """
    project = create_demo(user, datetime.now(UTC).date())
    return project


@router.get("/projects", response_model=list[Project])
def list_projects(
    response: Response,
    limit: int = Query(default=100, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    user: dict[str, str] = Depends(current_user),
) -> list[Project]:
    projects, total = store.get_user_projects_page(UUID(user["id"]), offset, limit)
    response.headers["X-Total-Count"] = str(total)
    response.headers["X-Has-More"] = str(offset + len(projects) < total).lower()
    return projects


@router.get("/projects/{project_id}/members", response_model=list[Member])
def list_project_members(
    project_id: UUID,
    response: Response,
    limit: int = Query(default=100, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    user: dict[str, str] = Depends(current_user),
) -> list[Member]:
    members, total = store.get_project_members_page(
        require_project_member(project_id, user), offset, limit
    )
    response.headers["X-Total-Count"] = str(total)
    response.headers["X-Has-More"] = str(offset + len(members) < total).lower()
    return members


@router.post("/projects/{project_id}/invitations", response_model=Invitation, status_code=201)
def invite_to_project(
    project_id: UUID,
    payload: InvitationCreate,
    background_tasks: BackgroundTasks,
    user: dict[str, str] = Depends(no_guest),
) -> Invitation:
    user_id = UUID(user["id"])
    email = payload.email.lower().strip()

    def apply():
        fresh = fresh_actor(user)
        project = require_project_lead(project_id, fresh, "invite people")
        account = store.find_user_by_email(email)
        if account and UUID(account["id"]) in project.member_ids:
            raise HTTPException(status_code=409, detail="This person is already a project member")
        now = datetime.now(UTC)
        for existing in store.get_project_invitations(project_id):
            if existing.email == email and existing.status == "pending":
                if existing.expires_at > now:
                    return False, existing, project.name
                existing.status = "expired"
                store.save_invitation(existing)
        ratelimit.project_invitation(str(project_id), str(user_id))
        invitation = Invitation(
            project_id=project_id,
            invited_by=user_id,
            email=email,
            acceptance_path="",
        )
        invitation.acceptance_path = f"/invitations/{invitation.id}/accept"
        stored = store.add_invitation(invitation)
        store.record(project_id, fresh, f"{fresh['name']} invited {stored.email}")
        return True, stored, project.name

    created, stored, project_name = store.atomic(apply)
    if created:
        background_tasks.add_task(
            send_invitation, stored.email, project_name, stored.acceptance_path
        )
    return stored


@router.get("/projects/{project_id}/invitations", response_model=list[Invitation])
def list_project_invitations(
    project_id: UUID,
    response: Response,
    limit: int = Query(default=100, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    user: dict[str, str] = Depends(current_user),
) -> list[Invitation]:
    require_project_lead(project_id, user, "see invitations")
    invitations, total = store.get_project_invitations_page(project_id, offset, limit)
    response.headers["X-Total-Count"] = str(total)
    response.headers["X-Has-More"] = str(offset + len(invitations) < total).lower()
    return invitations


@router.delete("/projects/{project_id}/invitations/{invitation_id}", status_code=204)
def cancel_project_invitation(
    project_id: UUID,
    invitation_id: UUID,
    user: dict[str, str] = Depends(current_user),
) -> None:
    def apply():
        fresh = fresh_actor(user)
        require_project_lead(project_id, fresh, "cancel invitations")
        invitation = store.get_invitation(invitation_id)
        if not invitation or invitation.project_id != project_id:
            raise HTTPException(status_code=404, detail="Invitation not found")
        store.delete_invitation(invitation_id)

    store.atomic(apply)


@router.post("/invitations/{invitation_id}/accept", response_model=Project)
@atomic_write(lambda: store)
def accept_invitation(
    invitation_id: UUID,
    user: dict[str, str] = Depends(current_user),
) -> Project:
    user = fresh_actor(user)
    invitation = store.get_invitation(invitation_id)
    project = store.get_project(invitation.project_id) if invitation else None
    if not invitation or not project:
        raise HTTPException(status_code=404, detail="Invitation not found")
    if invitation.email != user["email"]:
        raise HTTPException(status_code=403, detail="This invitation belongs to another email")
    if invitation.status != "pending":
        if invitation.status == "accepted" and UUID(user["id"]) in project.member_ids:
            return project
        raise HTTPException(status_code=410, detail="Invitation is no longer active")
    if invitation.expires_at <= datetime.now(UTC):
        invitation.status = "expired"
        store.save_invitation(invitation)
        raise HTTPException(status_code=410, detail="Invitation has expired")
    user_id = UUID(user["id"])
    if project.organization_id:
        from ..company import employee

        org = store.get_organization(project.organization_id)
        if org and employee(org, user_id).status == "offboarded":
            raise HTTPException(
                410,
                "Ask an organization admin to reactivate company membership "
                "before joining a workspace",
            )
    if user_id not in project.member_ids:
        project.member_ids.append(user_id)
        if project.access_policy == 2 and project.owner_id in project.manager_ids:
            project.reporting_lines[str(user_id)] = project.owner_id
    if project.organization_id:
        organization = store.get_organization(project.organization_id)
        if organization and user_id not in organization.member_ids:
            organization.member_ids.append(user_id)
            store.save_organization(organization)
    store.add_member(Member(id=user_id, name=user["name"], email=user["email"]))
    invitation.status = "accepted"
    store.save_invitation(invitation)
    store.record(project.id, user, f"{user['name']} joined {project.name}", "success")
    return store.save_project(project)


@router.get("/invitations/{invitation_id}/accept", include_in_schema=False)
def invitation_page(invitation_id: UUID):
    if not store.get_invitation(invitation_id):
        raise HTTPException(status_code=404, detail="Invitation not found")
    return FileResponse(FRONTEND / "index.html")
