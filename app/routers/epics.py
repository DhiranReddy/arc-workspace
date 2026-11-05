"""Epics: larger pieces of work that several stories deliver between them."""

from datetime import timedelta
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Response

from ..dependencies import current_user, project_today, require_project_member
from ..forecast import build_forecast
from ..models import (
    Epic,
    EpicCreate,
    EpicProgress,
    EpicSprint,
    EpicUpdate,
    Project,
    WorkStatus,
)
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
    project_id: UUID,
    response: Response,
    limit: int | None = Query(default=None, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    user: dict[str, str] = Depends(current_user),
) -> list[EpicProgress]:
    """Every epic, oldest first, with how far its stories have got, the sprints
    they were in, and when it is likely to be finished."""
    epics = epic_progress(require_project_member(project_id, user))
    response.headers["X-Total-Count"] = str(len(epics))
    return epics[offset : offset + limit] if limit else epics[offset:]


def epic_progress(project: Project) -> list[EpicProgress]:
    project_id = project.id
    issues = store.get_project_issues(project)
    sprints = sorted(store.get_project_sprints(project_id), key=lambda s: s.start_date)
    today = project_today(project)
    lengths = [(s.end_date - s.start_date).days + 1 for s in sprints if s.closed_at] or [
        (s.end_date - s.start_date).days + 1 for s in sprints
    ]
    days_per_sprint = round(sum(lengths) / len(lengths)) if lengths else 14
    pace = build_forecast(sprints, issues, today, horizon_days=days_per_sprint)
    # The open work in the order the team will reach it: the sprints still
    # running, earliest first, then the backlog as it is ranked.
    order = {s.id: index for index, s in enumerate(sprints) if not s.closed_at}
    queue = sorted(
        (
            i
            for i in issues
            if i.status is not WorkStatus.DONE and (i.sprint_id in order or not i.sprint_id)
        ),
        key=lambda i: (0, order[i.sprint_id], i.order) if i.sprint_id else (1, 0, i.order),
    )
    ahead, through = 0, {}
    for issue in queue:
        ahead += issue.story_points
        if issue.epic_id:
            through[issue.epic_id] = ahead  # the last of its stories wins

    shown = []
    for epic in sorted(store.get_project_epics(project_id), key=lambda e: e.created_at):
        mine = [issue for issue in issues if issue.epic_id == epic.id]
        done = [issue for issue in mine if issue.status is WorkStatus.DONE]
        finish, note = None, ""
        if not mine:
            note = "No stories yet."
        elif len(done) == len(mine):
            note = "Done."
        elif epic.id not in through:
            note = "Its open stories are in closed sprints."
        elif not pace.average_velocity:
            note = "Needs a finished sprint that delivered something to go on."
        else:
            sprints_needed = through[epic.id] / pace.average_velocity
            finish = today + timedelta(days=round(sprints_needed * days_per_sprint))
            unsized = sum(1 for i in mine if i.status is not WorkStatus.DONE and not i.story_points)
            note = (
                f"At {pace.average_velocity:g} points a sprint, after {through[epic.id]} "
                "points of work ahead of it and in it"
                + (
                    f"; {unsized} of its stories {'has' if unsized == 1 else 'have'} no estimate"
                    if unsized
                    else ""
                )
                + "."
            )
        shown.append(
            EpicProgress(
                **epic.model_dump(),
                stories=len(mine),
                done_stories=len(done),
                points=sum(issue.story_points for issue in mine),
                done_points=sum(issue.story_points for issue in done),
                sprints=[
                    EpicSprint(
                        sprint_id=sprint.id,
                        name=sprint.name,
                        start_date=sprint.start_date,
                        end_date=sprint.end_date,
                        points=sum(i.story_points for i in mine if i.sprint_id == sprint.id),
                        done_points=sum(i.story_points for i in done if i.sprint_id == sprint.id),
                    )
                    for sprint in sprints
                    if any(i.sprint_id == sprint.id for i in mine)
                ],
                finish_if_typical=finish,
                forecast_note=note,
            )
        )
    return shown


@router.post("/projects/{project_id}/epics", response_model=Epic, status_code=201)
def create_epic(
    project_id: UUID, payload: EpicCreate, user: dict[str, str] = Depends(current_user)
) -> Epic:
    actor = UUID(user["id"])
    epic = Epic(project_id=project_id, **payload.model_dump())

    def apply():
        fresh = store.get_user(actor)
        if not fresh or fresh.get("token_version", "1") != user.get("token_version", "1"):
            raise HTTPException(status_code=401, detail="Invalid or expired token")
        require_project_member(project_id, fresh)
        return store.save_epic(epic), fresh

    epic, fresh = store.atomic(apply)
    store.record(project_id, fresh, f"{fresh['name']} started the epic {epic.name}")
    return epic


@router.patch("/projects/{project_id}/epics/{epic_id}", response_model=Epic)
def update_epic(
    project_id: UUID,
    epic_id: UUID,
    payload: EpicUpdate,
    user: dict[str, str] = Depends(current_user),
) -> Epic:
    actor = UUID(user["id"])

    def apply():
        fresh = store.get_user(actor)
        if not fresh or fresh.get("token_version", "1") != user.get("token_version", "1"):
            raise HTTPException(status_code=401, detail="Invalid or expired token")
        epic = _project_epic(project_id, epic_id, fresh)
        for field, value in payload.model_dump(exclude_unset=True).items():
            setattr(epic, field, value)
        return store.save_epic(epic)

    return store.atomic(apply)


@router.delete("/projects/{project_id}/epics/{epic_id}", status_code=204)
def delete_epic(
    project_id: UUID, epic_id: UUID, user: dict[str, str] = Depends(current_user)
) -> None:
    """The epic goes; its stories stay, belonging to no epic."""
    actor = UUID(user["id"])

    def apply():
        fresh = store.get_user(actor)
        if not fresh or fresh.get("token_version", "1") != user.get("token_version", "1"):
            raise HTTPException(status_code=401, detail="Invalid or expired token")
        epic = _project_epic(project_id, epic_id, fresh)
        project = store.get_project(project_id)
        for issue in store.get_project_issues(project):
            if issue.epic_id == epic.id:
                issue.epic_id = None
                store.save_issue(issue)
        store.delete_epic(epic.id)

    store.atomic(apply)
