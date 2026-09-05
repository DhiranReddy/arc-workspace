from uuid import UUID

from fastapi import Depends, HTTPException
from fastapi.security import OAuth2PasswordBearer

from .auth import decode_access_token
from .models import Project, Sprint
from .store import store

oauth2_scheme = OAuth2PasswordBearer(tokenUrl="/auth/login")


def current_user(token: str = Depends(oauth2_scheme)) -> dict[str, str]:
    decoded = decode_access_token(token)
    user = store.get_user(decoded[0]) if decoded else None
    # A token signed before the user's last sign-out is no longer theirs to use.
    if not user or user.get("token_version", "1") != decoded[1]:
        raise HTTPException(status_code=401, detail="Invalid or expired token")
    return user


def require_project_member(project_id: UUID, user: dict[str, str]) -> Project:
    project = store.get_project(project_id)
    if not project or UUID(user["id"]) not in project.member_ids:
        raise HTTPException(status_code=404, detail="Project not found")
    return project


def require_project_sprint(
    project_id: UUID, sprint_id: UUID, user: dict[str, str]
) -> tuple[Project, Sprint]:
    project = require_project_member(project_id, user)
    sprint = store.get_sprint(sprint_id)
    if not sprint or sprint.project_id != project_id:
        raise HTTPException(status_code=404, detail="Sprint not found")
    return project, sprint
