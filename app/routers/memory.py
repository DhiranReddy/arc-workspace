from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException

from .. import ratelimit
from ..dependencies import current_user, require_project_member
from ..memory import answer, extract
from ..models import Memory, MemoryAnswer, MemoryCreate, MemoryNotes, MemoryQuestion
from ..store import store

router = APIRouter(tags=["memory"])


def _limit(user: dict[str, str]) -> None:
    # Both of these can call the model, so one person holding a key down should
    # not be able to spend the team's budget.
    ratelimit.check(f"memory|{user['id']}", limit=30, window_seconds=60)


@router.get("/projects/{project_id}/memories", response_model=list[Memory])
def list_memories(project_id: UUID, user: dict[str, str] = Depends(current_user)) -> list[Memory]:
    require_project_member(project_id, user)
    return sorted(
        store.get_project_memories(project_id), key=lambda memory: memory.created_at, reverse=True
    )


@router.post("/projects/{project_id}/memories", response_model=list[Memory], status_code=201)
def remember(
    project_id: UUID, payload: list[MemoryCreate], user: dict[str, str] = Depends(current_user)
) -> list[Memory]:
    """Record one or more memories. A list, so reviewed extractions save together."""
    project = require_project_member(project_id, user)
    if not 1 <= len(payload) <= 50:
        raise HTTPException(status_code=400, detail="Send between 1 and 50 memories")
    if any(item.member_id and item.member_id not in project.member_ids for item in payload):
        raise HTTPException(status_code=400, detail="A memory is about someone not in the project")
    return store.add_memories(
        [
            Memory(project_id=project_id, author_id=UUID(user["id"]), **item.model_dump())
            for item in payload
        ]
    )


@router.delete("/projects/{project_id}/memories/{memory_id}", status_code=204)
def forget(project_id: UUID, memory_id: UUID, user: dict[str, str] = Depends(current_user)) -> None:
    require_project_member(project_id, user)
    memory = store.get_memory(memory_id)
    if not memory or memory.project_id != project_id:
        raise HTTPException(status_code=404, detail="Memory not found")
    store.delete_memory(memory_id)


@router.post("/projects/{project_id}/memory/ask", response_model=MemoryAnswer)
def ask(
    project_id: UUID, payload: MemoryQuestion, user: dict[str, str] = Depends(current_user)
) -> MemoryAnswer:
    """Answer from what the team has recorded, citing the memories used.

    Check `generated_by`: "rules" means no model was available, and the
    matching memories in `sources` are the answer.
    """
    project = require_project_member(project_id, user)
    _limit(user)
    return answer(
        payload.question,
        store.get_project_memories(project_id),
        store.get_project_members(project),
        payload.history,
    )


@router.post("/projects/{project_id}/memories/extract", response_model=list[MemoryCreate])
def extract_memories(
    project_id: UUID, payload: MemoryNotes, user: dict[str, str] = Depends(current_user)
) -> list[MemoryCreate]:
    """Propose memories from pasted notes. A preview: save the ones you keep."""
    project = require_project_member(project_id, user)
    _limit(user)
    return extract(payload.text, store.get_project_members(project))
