from datetime import UTC, date, datetime, timedelta
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query

from .. import ratelimit
from ..dependencies import current_user, require_project_member
from ..memory import answer, extract
from ..models import (
    Memory,
    MemoryAnswer,
    MemoryCreate,
    MemoryNotes,
    MemoryQuestion,
    WorkEntry,
    WorkEntryCreate,
    WorkReview,
)
from ..review import build_review, parse_period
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


# -- the work journal ------------------------------------------------------
#
# A journal and the reviews written from it are about one person's performance,
# so only that person and the project lead can see them. Teammates cannot.


@router.post(
    "/projects/{project_id}/work-entries", response_model=list[WorkEntry], status_code=201
)
def log_work(
    project_id: UUID, payload: list[WorkEntryCreate], user: dict[str, str] = Depends(current_user)
) -> list[WorkEntry]:
    """Add what you got done. A list, so five small things go in at once."""
    require_project_member(project_id, user)
    if not 1 <= len(payload) <= 30:
        raise HTTPException(status_code=400, detail="Send between 1 and 30 entries")
    return store.add_work_entries(
        [
            WorkEntry(project_id=project_id, member_id=UUID(user["id"]), **item.model_dump())
            for item in payload
        ]
    )


@router.get("/projects/{project_id}/work-entries", response_model=list[WorkEntry])
def my_work(
    project_id: UUID,
    since: date | None = None,
    user: dict[str, str] = Depends(current_user),
) -> list[WorkEntry]:
    """Your own journal since `since` (default: the last 30 days), newest first.

    Only ever your own. A lead sees someone else's through their review.
    """
    require_project_member(project_id, user)
    today = datetime.now(UTC).date()
    entries = store.get_member_work_entries(
        project_id,
        UUID(user["id"]),
        since or today - timedelta(days=30),
        today + timedelta(days=1),
    )
    return sorted(entries, key=lambda entry: (entry.day, entry.created_at), reverse=True)


@router.delete("/projects/{project_id}/work-entries/{entry_id}", status_code=204)
def unlog_work(
    project_id: UUID, entry_id: UUID, user: dict[str, str] = Depends(current_user)
) -> None:
    require_project_member(project_id, user)
    entry = store.get_work_entry(entry_id)
    # Someone else's entry is reported as missing, not as forbidden: its
    # existence is part of their journal too.
    if not entry or entry.project_id != project_id or entry.member_id != UUID(user["id"]):
        raise HTTPException(status_code=404, detail="Entry not found")
    store.delete_work_entry(entry_id)


@router.get("/projects/{project_id}/members/{member_id}/review", response_model=WorkReview)
def review_work(
    project_id: UUID,
    member_id: UUID,
    period: str = Query(max_length=7, description='"2026-Q3", "2026-H1" or "2026"'),
    user: dict[str, str] = Depends(current_user),
) -> WorkReview:
    """A quarter, half or year of one person's work, for their one-to-one.

    Open to that person and the project lead only. `generated_by` is "rules"
    when no model wrote remarks; the counted facts and entries are complete
    either way.
    """
    project = require_project_member(project_id, user)
    member = store.get_member(member_id) if member_id in project.member_ids else None
    if not member:
        raise HTTPException(status_code=404, detail="Member not found")
    if UUID(user["id"]) not in (member_id, project.owner_id):
        lead = "" if member_id == project.owner_id else " and the project lead"
        raise HTTPException(
            status_code=403, detail=f"Only {member.name}{lead} can see this review"
        )
    _limit(user)
    start, end = parse_period(period)
    return build_review(
        member,
        period,
        store.get_member_work_entries(project_id, member_id, start, end),
        store.get_project_issues(project),
        store.get_project_work_logs(project),
        store.get_project_holidays(project),
        datetime.now(UTC).date(),
    )
