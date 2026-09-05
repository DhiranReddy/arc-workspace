from datetime import UTC, datetime
from uuid import UUID

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException
from fastapi.responses import FileResponse

from ..config import FRONTEND
from ..dependencies import current_user, require_project_member
from ..emailer import send_invitation
from ..models import Invitation, InvitationCreate, Member, Project, ProjectCreate
from ..store import store

router = APIRouter(tags=["projects"])


@router.post("/projects", response_model=Project, status_code=201)
def create_project(
    payload: ProjectCreate,
    user: dict[str, str] = Depends(current_user),
) -> Project:
    user_id = UUID(user["id"])
    key = payload.key.upper()
    if store.find_project_by_key(user_id, key):
        raise HTTPException(status_code=409, detail=f"You already have a project with key {key}")
    store.add_member(Member(id=user_id, name=user["name"], email=user["email"]))
    project = Project(
        name=payload.name,
        key=key,
        owner_id=user_id,
        member_ids=[user_id],
    )
    return store.add_project(project)


@router.get("/projects", response_model=list[Project])
def list_projects(user: dict[str, str] = Depends(current_user)) -> list[Project]:
    return store.get_user_projects(UUID(user["id"]))


@router.get("/projects/{project_id}/members", response_model=list[Member])
def list_project_members(
    project_id: UUID,
    user: dict[str, str] = Depends(current_user),
) -> list[Member]:
    return store.get_project_members(require_project_member(project_id, user))


@router.post("/projects/{project_id}/invitations", response_model=Invitation, status_code=201)
def invite_to_project(
    project_id: UUID,
    payload: InvitationCreate,
    background_tasks: BackgroundTasks,
    user: dict[str, str] = Depends(current_user),
) -> Invitation:
    project = store.get_project(project_id)
    user_id = UUID(user["id"])
    if not project or project.owner_id != user_id:
        raise HTTPException(status_code=404, detail="Project not found")
    invitation = Invitation(
        project_id=project_id,
        invited_by=user_id,
        email=payload.email.lower().strip(),
        acceptance_path="",
    )
    invitation.acceptance_path = f"/invitations/{invitation.id}/accept"
    stored = store.add_invitation(invitation)
    background_tasks.add_task(send_invitation, stored.email, project.name, stored.acceptance_path)
    return stored


@router.get("/projects/{project_id}/invitations", response_model=list[Invitation])
def list_project_invitations(
    project_id: UUID,
    user: dict[str, str] = Depends(current_user),
) -> list[Invitation]:
    project = store.get_project(project_id)
    if not project or project.owner_id != UUID(user["id"]):
        raise HTTPException(status_code=404, detail="Project not found")
    return [
        invitation
        for invitation in store.invitations.values()
        if invitation.project_id == project_id
    ]


@router.delete("/projects/{project_id}/invitations/{invitation_id}", status_code=204)
def cancel_project_invitation(
    project_id: UUID,
    invitation_id: UUID,
    user: dict[str, str] = Depends(current_user),
) -> None:
    project = store.get_project(project_id)
    invitation = store.get_invitation(invitation_id)
    if not project or project.owner_id != UUID(user["id"]) or not invitation:
        raise HTTPException(status_code=404, detail="Invitation not found")
    if invitation.project_id != project_id:
        raise HTTPException(status_code=404, detail="Invitation not found")
    store.delete_invitation(invitation_id)


@router.post("/invitations/{invitation_id}/accept", response_model=Project)
def accept_invitation(
    invitation_id: UUID,
    user: dict[str, str] = Depends(current_user),
) -> Project:
    invitation = store.get_invitation(invitation_id)
    project = store.get_project(invitation.project_id) if invitation else None
    if not invitation or not project:
        raise HTTPException(status_code=404, detail="Invitation not found")
    if invitation.status != "pending":
        if invitation.status == "accepted":
            return project
        raise HTTPException(status_code=410, detail="Invitation is no longer active")
    if invitation.expires_at <= datetime.now(UTC):
        invitation.status = "expired"
        store.save_invitation(invitation)
        raise HTTPException(status_code=410, detail="Invitation has expired")
    if invitation.email != user["email"]:
        raise HTTPException(status_code=403, detail="This invitation belongs to another email")
    user_id = UUID(user["id"])
    if user_id not in project.member_ids:
        project.member_ids.append(user_id)
    store.add_member(Member(id=user_id, name=user["name"], email=user["email"]))
    invitation.status = "accepted"
    store.save_invitation(invitation)
    return store.save_project(project)


@router.get("/invitations/{invitation_id}/accept", include_in_schema=False)
def invitation_page(invitation_id: UUID):
    if not store.get_invitation(invitation_id):
        raise HTTPException(status_code=404, detail="Invitation not found")
    return FileResponse(FRONTEND / "index.html")
