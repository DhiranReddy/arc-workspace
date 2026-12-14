from datetime import UTC, date, datetime
from uuid import UUID
from zoneinfo import ZoneInfo

from fastapi import Depends, HTTPException
from fastapi.security import OAuth2PasswordBearer

from . import model
from .audit_context import identify
from .auth import decode_access_token
from .models import Project, Sprint
from .store import store

oauth2_scheme = OAuth2PasswordBearer(tokenUrl="/auth/login")


def revoked_session(session: str) -> str:
    """The key a signed-out session is claimed under in the store."""
    return f"revoked-session:{session}"


def current_user(token: str = Depends(oauth2_scheme)) -> dict[str, str]:
    decoded = decode_access_token(token)
    user = store.get_user(decoded[0]) if decoded else None
    # A token signed before the user's last sign-out-everywhere is no longer
    # theirs to use; nor is one whose own device was signed out.
    if (
        not user
        or user.get("token_version", "1") != decoded[1]
        or (decoded[2] and store.claimed(revoked_session(decoded[2])))
    ):
        raise HTTPException(status_code=401, detail="Invalid or expired token")
    identify(user)
    return user


def no_guest(user: dict[str, str] = Depends(current_user)) -> dict[str, str]:
    """The sign-up-free demo looks around; it sends nothing to anyone."""
    if user.get("guest") == "1":
        raise HTTPException(
            status_code=403,
            detail="The demo doesn't send email or connect other services. Sign up to do that.",
        )
    return user


def require_project_member(project_id: UUID, user: dict[str, str]) -> Project:
    project = store.get_project(project_id)
    if not project or UUID(user["id"]) not in project.member_ids:
        raise HTTPException(status_code=404, detail="Project not found")
    model.allow(project.use_model, project.id, project.organization_id)
    return project


def is_lead(project: Project, user: dict[str, str]) -> bool:
    user_id = UUID(user["id"])
    return user_id == project.owner_id or user_id in project.lead_ids


def is_manager_of(project: Project, user: dict[str, str], member_id: UUID) -> bool:
    actor = UUID(user["id"])
    if actor == member_id or actor not in project.member_ids or member_id not in project.member_ids:
        return False
    if project.access_policy == 1:
        return is_lead(project, user)
    return actor in project.manager_ids and project.reporting_lines.get(str(member_id)) == actor


def is_org_admin(project: Project, user: dict[str, str]) -> bool:
    actor = UUID(user["id"])
    if project.organization_id:
        organization = store.get_organization(project.organization_id)
        return bool(organization and actor in organization.admin_ids)
    return actor == project.owner_id


def require_project_admin(project_id: UUID, user: dict[str, str]) -> Project:
    project = store.get_project(project_id)
    if not project or not is_org_admin(project, user):
        raise HTTPException(status_code=403, detail="Only an organization admin can manage access")
    return project


def require_delivery_lead(project: Project, user: dict[str, str]) -> None:
    if project.access_policy == 2 and not is_lead(project, user):
        raise HTTPException(status_code=403, detail="Only a team lead can manage sprint delivery")


def require_project_lead(project_id: UUID, user: dict[str, str], action: str) -> Project:
    """A member who leads the project. `action` finishes "Only a project lead can ..."."""
    project = require_project_member(project_id, user)
    if not is_lead(project, user):
        raise HTTPException(status_code=403, detail=f"Only a project lead can {action}")
    return project


def require_project_sprint(
    project_id: UUID, sprint_id: UUID, user: dict[str, str]
) -> tuple[Project, Sprint]:
    project = require_project_member(project_id, user)
    sprint = store.get_sprint(sprint_id)
    if not sprint or sprint.project_id != project_id:
        raise HTTPException(status_code=404, detail="Sprint not found")
    return project, sprint


def require_open_project_sprint(
    project_id: UUID, sprint_id: UUID, user: dict[str, str]
) -> tuple[Project, Sprint]:
    """Authorize a sprint mutation before writing any related records."""
    project, sprint = require_project_sprint(project_id, sprint_id, user)
    if sprint.closed_at:
        raise HTTPException(status_code=409, detail="This sprint is closed and read-only")
    return project, sprint


def project_today(project: Project, now: datetime | None = None) -> date:
    """Today where the team works.

    UTC's date is the wrong one for most of the world for part of every day: a
    team in India saw yesterday's standup until 5:30 in the morning, and one in
    California had its burndown step into tomorrow each afternoon.
    """
    return (now or datetime.now(UTC)).astimezone(ZoneInfo(project.timezone)).date()
