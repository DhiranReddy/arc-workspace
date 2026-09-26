"""Epics: larger pieces of work that several stories deliver between them."""

from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException

from ..dependencies import current_user, require_project_member
from ..models import Epic, EpicCreate, EpicProgress, EpicUpdate, WorkStatus
from ..store import store

router = APIRouter(tags=["epics"])


def check_epic(project_id: UUID, epic_id: UUID | None) -> None:
    """A story may only belong to an epic of its own project."""
    if epic_id is None:
        return
    epic = store.get_epic(epic_id)
    if not epic or epic.project_id != project_id:
        raise HTTPException(status_code=400, detail="That epic is not in this project")


def _project_epic(project_id: UUID, epic_id: UUID, user: dict[str, str]) -> Epic:
    require_project_member(project_id, user)
    epic = store.get_epic(epic_id)
    if not epic or epic.project_id != project_id:
        raise HTTPException(status_code=404, detail="Epic not found")
    return epic


@router.get("/projects/{project_id}/epics", response_model=list[EpicProgress])
def list_epics(
    project_id: UUID, user: dict[str, str] = Depends(current_user)
) -> list[EpicProgress]:
    """Every epic, oldest first, with how far its stories have got."""
    project = require_project_member(project_id, user)
    issues = store.get_project_issues(project)
    shown = []
    for epic in sorted(store.get_project_epics(project_id), key=lambda e: e.created_at):
        mine = [issue for issue in issues if issue.epic_id == epic.id]
        done = [issue for issue in mine if issue.status is WorkStatus.DONE]
        shown.append(
            EpicProgress(
                **epic.model_dump(),
                stories=len(mine),
                done_stories=len(done),
                points=sum(issue.story_points for issue in mine),
                done_points=sum(issue.story_points for issue in done),
            )
        )
    return shown


@router.post("/projects/{project_id}/epics", response_model=Epic, status_code=201)
def create_epic(
    project_id: UUID, payload: EpicCreate, user: dict[str, str] = Depends(current_user)
) -> Epic:
    require_project_member(project_id, user)
    epic = store.save_epic(Epic(project_id=project_id, **payload.model_dump()))
    store.record(project_id, user, f"{user['name']} started the epic {epic.name}")
    return epic


@router.patch("/projects/{project_id}/epics/{epic_id}", response_model=Epic)
def update_epic(
    project_id: UUID,
    epic_id: UUID,
    payload: EpicUpdate,
    user: dict[str, str] = Depends(current_user),
) -> Epic:
    epic = _project_epic(project_id, epic_id, user)
    for field, value in payload.model_dump(exclude_unset=True).items():
        setattr(epic, field, value)
    return store.save_epic(epic)


@router.delete("/projects/{project_id}/epics/{epic_id}", status_code=204)
def delete_epic(
    project_id: UUID, epic_id: UUID, user: dict[str, str] = Depends(current_user)
) -> None:
    """The epic goes; its stories stay, belonging to no epic."""
    epic = _project_epic(project_id, epic_id, user)
    for issue in store.get_project_issues(store.get_project(project_id)):
        if issue.epic_id == epic.id:
            issue.epic_id = None
            store.save_issue(issue)
    store.delete_epic(epic.id)
