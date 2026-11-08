from datetime import UTC, date, datetime, timedelta
from uuid import NAMESPACE_URL, UUID, uuid5

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Response
from pydantic import BaseModel, ConfigDict, Field

from .. import ratelimit
from ..dependencies import (
    current_user,
    is_manager_of,
    oauth2_scheme,
    project_today,
    require_project_lead,
    require_project_member,
)
from ..memory import answer, extract
from ..models import (
    Goal,
    GoalCreate,
    Member,
    Memory,
    MemoryAnswer,
    MemoryCreate,
    MemoryNotes,
    MemoryQuestion,
    MutationReceipt,
    Project,
    ReviewNotes,
    SavedReview,
    TeamReview,
    WorkEntry,
    WorkEntryCreate,
    WorkReview,
)
from ..mutations import fingerprint, replay_receipt
from ..review import build_review, build_team_review, parse_period
from ..store import store
from ..workspace_models import JournalDraftRecord

router = APIRouter(tags=["memory"])


class JournalNoteDraft(BaseModel):
    model_config = ConfigDict(extra="forbid")

    text: str = Field(max_length=12000)
    day: date
    shared: bool


class PendingJournalNoteDraft(JournalNoteDraft):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    operation_id: UUID | None = Field(default=None, alias="operationId")


class JournalDraftSave(JournalNoteDraft):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    revision: str = Field(min_length=1, max_length=200)
    updated_at: float = Field(alias="updatedAt", ge=0)
    pending: PendingJournalNoteDraft | None = None
    settled_revision: str | None = Field(default=None, min_length=1, max_length=200)


def _limit(user: dict[str, str]) -> None:
    ratelimit.ai_budget(user["id"])


def _fresh_member(project_id: UUID, user: dict[str, str]) -> tuple[dict[str, str], Project]:
    fresh = store.get_user(UUID(user["id"]))
    if not fresh or fresh.get("token_version", "1") != user.get("token_version", "1"):
        raise HTTPException(status_code=401, detail="Invalid or expired token")
    return fresh, require_project_member(project_id, fresh)


@router.get("/projects/{project_id}/memories", response_model=list[Memory])
def list_memories(
    project_id: UUID,
    response: Response,
    limit: int | None = Query(default=None, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    user: dict[str, str] = Depends(current_user),
) -> list[Memory]:
    require_project_member(project_id, user)
    memories = sorted(
        store.get_project_memories(project_id), key=lambda memory: memory.created_at, reverse=True
    )
    response.headers["X-Total-Count"] = str(len(memories))
    return memories[offset : offset + limit] if limit else memories[offset:]


@router.post("/projects/{project_id}/memories", response_model=list[Memory], status_code=201)
def remember(
    project_id: UUID, payload: list[MemoryCreate], user: dict[str, str] = Depends(current_user)
) -> list[Memory]:
    """Record one or more memories. A list, so reviewed extractions save together."""
    if not 1 <= len(payload) <= 50:
        raise HTTPException(status_code=400, detail="Send between 1 and 50 memories")
    actor = UUID(user["id"])
    memories = [
        Memory(project_id=project_id, author_id=actor, **item.model_dump()) for item in payload
    ]

    def apply():
        fresh, project = _fresh_member(project_id, user)
        if any(item.member_id and item.member_id not in project.member_ids for item in memories):
            raise HTTPException(
                status_code=400, detail="A memory is about someone not in the project"
            )
        saved = store.add_memories(memories)
        store.record(
            project_id,
            fresh,
            f"{fresh['name']} added {len(saved)} to the team memory"
            if len(saved) > 1
            else f"{fresh['name']} remembered: {saved[0].summary}",
            "success",
        )
        return saved

    return store.atomic(apply)


@router.delete("/projects/{project_id}/memories/{memory_id}", status_code=204)
def forget(project_id: UUID, memory_id: UUID, user: dict[str, str] = Depends(current_user)) -> None:
    def apply():
        _fresh_member(project_id, user)
        memory = store.get_memory(memory_id)
        if not memory or memory.project_id != project_id:
            raise HTTPException(status_code=404, detail="Memory not found")
        store.delete_memory(memory_id)

    store.atomic(apply)


@router.post("/projects/{project_id}/memory/ask", response_model=MemoryAnswer)
def ask(
    project_id: UUID,
    payload: MemoryQuestion,
    user: dict[str, str] = Depends(current_user),
    token: str = Depends(oauth2_scheme),
) -> MemoryAnswer:
    """Answer from what the team has recorded, citing the memories used.

    Check `generated_by`: "rules" means no model was available, and the
    matching memories in `sources` are the answer.
    """
    project = require_project_member(project_id, user)
    model_policy = project.use_model
    _limit(user)
    result = answer(
        payload.question,
        store.get_project_memories(project_id),
        store.get_project_members(project),
        payload.history,
    )
    fresh_project = require_project_member(project_id, current_user(token))
    if fresh_project.use_model != model_policy:
        raise HTTPException(409, "AI mode changed while answering. Ask again.")
    # A generated answer may have spent seconds outside the store. Do not
    # return text grounded in a record removed or replaced in that interval.
    for source in result.sources:
        fresh_source = store.get_memory(source.id)
        if (
            not fresh_source
            or fresh_source.project_id != project_id
            or fresh_source != source
        ):
            raise HTTPException(409, "Team memory changed while answering. Ask again.")
    return result


@router.post("/projects/{project_id}/memories/extract", response_model=list[MemoryCreate])
def extract_memories(
    project_id: UUID,
    payload: MemoryNotes,
    user: dict[str, str] = Depends(current_user),
    token: str = Depends(oauth2_scheme),
) -> list[MemoryCreate]:
    """Propose memories from pasted notes. A preview: save the ones you keep."""
    project = require_project_member(project_id, user)
    model_policy = project.use_model
    _limit(user)
    result = extract(payload.text, store.get_project_members(project))
    fresh_project = require_project_member(project_id, current_user(token))
    if fresh_project.use_model != model_policy:
        raise HTTPException(409, "AI mode changed while extracting. Try again.")
    if any(item.member_id and item.member_id not in fresh_project.member_ids for item in result):
        raise HTTPException(409, "Team membership changed while extracting. Try again.")
    return result


# -- the work journal ------------------------------------------------------
#
# A journal and the reviews written from it are about one person's performance,
# so only that person and the project lead can see them. Teammates cannot.


@router.get("/projects/{project_id}/work-entry-draft")
def get_work_entry_draft(
    project_id: UUID, user: dict[str, str] = Depends(current_user)
) -> dict | None:
    require_project_member(project_id, user)
    actor = UUID(user["id"])
    draft_id = uuid5(NAMESPACE_URL, f"arc:journal-draft:{actor}:{project_id}")
    rows = store.workspace_records("journal_drafts", id=draft_id)
    if not rows:
        return None
    row = rows[0]
    if not row.draft.get("pending") and row.updated_at < datetime.now(UTC) - timedelta(days=7):
        store.delete_where("journal_drafts", id=draft_id)
        return None
    return row.draft


@router.put("/projects/{project_id}/work-entry-draft")
def save_work_entry_draft(
    project_id: UUID,
    payload: JournalDraftSave,
    user: dict[str, str] = Depends(current_user),
) -> dict:
    actor = UUID(user["id"])
    draft_id = uuid5(NAMESPACE_URL, f"arc:journal-draft:{actor}:{project_id}")
    draft = payload.model_dump(mode="json", by_alias=True, exclude={"settled_revision"})

    def apply():
        _fresh_member(project_id, user)
        previous = store.workspace_records("journal_drafts", id=draft_id)
        if previous and previous[0].draft.get("updatedAt", 0) > payload.updated_at:
            raise HTTPException(409, "Journal draft changed on another device")
        if previous and previous[0].draft.get("pending"):
            same = previous[0].draft["pending"] == draft.get("pending")
            settled = previous[0].revision == payload.settled_revision
            if not same and not settled:
                raise HTTPException(409, "An unconfirmed journal save must be settled first")
        store.save_workspace_record(
            "journal_drafts",
            JournalDraftRecord(
                id=draft_id,
                user_id=actor,
                project_id=project_id,
                revision=payload.revision,
                draft=draft,
            ),
        )
        return draft

    return store.atomic(apply)


@router.delete("/projects/{project_id}/work-entry-draft", status_code=204)
def delete_work_entry_draft(
    project_id: UUID,
    revision: str = Query(min_length=1, max_length=200),
    user: dict[str, str] = Depends(current_user),
) -> Response:
    actor = UUID(user["id"])
    draft_id = uuid5(NAMESPACE_URL, f"arc:journal-draft:{actor}:{project_id}")

    def apply():
        _fresh_member(project_id, user)
        rows = store.workspace_records("journal_drafts", id=draft_id)
        if rows and rows[0].revision != revision:
            raise HTTPException(409, "Journal draft changed on another device")
        store.delete_where("journal_drafts", id=draft_id)

    store.atomic(apply)
    return Response(status_code=204)


@router.post("/projects/{project_id}/work-entries", response_model=list[WorkEntry], status_code=201)
def log_work(
    project_id: UUID,
    payload: list[WorkEntryCreate],
    operation_id: UUID | None = Header(default=None, alias="X-Operation-ID"),
    user: dict[str, str] = Depends(current_user),
) -> list[WorkEntry]:
    """Add what you got done. A list, so five small things go in at once."""
    if not 1 <= len(payload) <= 30:
        raise HTTPException(status_code=400, detail="Send between 1 and 30 entries")
    actor = UUID(user["id"])
    entries = [
        WorkEntry(project_id=project_id, member_id=actor, **item.model_dump()) for item in payload
    ]
    if operation_id is None:
        def add():
            _fresh_member(project_id, user)
            return store.add_work_entries(entries)

        return store.atomic(add)
    request_hash = fingerprint("journal", [item.model_dump(mode="json") for item in payload])

    def attempt():
        _fresh_member(project_id, user)
        previous = replay_receipt(operation_id, project_id, user, "journal", request_hash)
        if previous is not None:
            return previous.work_entries
        saved = store.add_work_entries(entries)
        store.save_mutation(
            MutationReceipt(
                id=operation_id,
                project_id=project_id,
                actor_id=UUID(user["id"]),
                kind="journal",
                fingerprint=request_hash,
                work_entries=saved,
            )
        )
        return saved

    return store.atomic(attempt)


@router.get("/projects/{project_id}/work-entries", response_model=list[WorkEntry])
def my_work(
    project_id: UUID,
    response: Response,
    since: date | None = None,
    limit: int | None = Query(default=None, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    user: dict[str, str] = Depends(current_user),
) -> list[WorkEntry]:
    """Your own journal since `since` (default: the last 30 days), newest first.

    Only ever your own. A lead sees someone else's through their review.
    """
    today = project_today(require_project_member(project_id, user))
    entries = store.get_member_work_entries(
        project_id,
        UUID(user["id"]),
        since or today - timedelta(days=30),
        today + timedelta(days=1),
    )
    entries = sorted(entries, key=lambda entry: (entry.day, entry.created_at), reverse=True)
    response.headers["X-Total-Count"] = str(len(entries))
    return entries[offset : offset + limit] if limit else entries[offset:]


@router.delete("/projects/{project_id}/work-entries/{entry_id}", status_code=204)
def unlog_work(
    project_id: UUID, entry_id: UUID, user: dict[str, str] = Depends(current_user)
) -> None:
    actor = UUID(user["id"])

    def apply():
        _fresh_member(project_id, user)
        entry = store.get_work_entry(entry_id)
        # Someone else's entry is reported as missing, not as forbidden: its
        # existence is part of their journal too.
        if not entry or entry.project_id != project_id or entry.member_id != actor:
            raise HTTPException(status_code=404, detail="Entry not found")
        store.delete_work_entry(entry_id)

    store.atomic(apply)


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
    project, member = _person(project_id, member_id, user)
    _limit(user)
    result = _review(project, member, period)
    fresh_user, _ = _fresh_member(project_id, user)
    _person(project_id, member_id, fresh_user)
    return result


def _person(project_id: UUID, member_id: UUID, user: dict[str, str]) -> tuple[Project, Member]:
    """The member being reviewed, if the caller is them or leads the project."""
    project = require_project_member(project_id, user)
    member = store.get_member(member_id) if member_id in project.member_ids else None
    if not member:
        raise HTTPException(status_code=404, detail="Member not found")
    if UUID(user["id"]) != member_id and not is_manager_of(project, user, member_id):
        raise HTTPException(
            status_code=403,
            detail=f"Only {member.name} and their assigned manager can see this review",
        )
    return project, member


def _review(project: Project, member: Member, period: str) -> WorkReview:
    start, end = parse_period(period)
    return build_review(
        member,
        period,
        store.get_member_work_entries(project.id, member.id, start, end),
        store.get_project_issues(project),
        store.get_project_work_logs(project),
        store.get_project_holidays(project),
        project_today(project),
        store.get_member_goals(project.id, member.id),
    )


@router.get("/projects/{project_id}/members/{member_id}/goals", response_model=list[Goal])
def list_goals(
    project_id: UUID,
    member_id: UUID,
    response: Response,
    limit: int | None = Query(default=None, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    user: dict[str, str] = Depends(current_user),
) -> list[Goal]:
    """Every goal set for this person, soonest period first."""
    _person(project_id, member_id, user)
    goals = sorted(
        store.get_member_goals(project_id, member_id),
        key=lambda goal: (parse_period(goal.period)[0], goal.created_at),
    )
    response.headers["X-Total-Count"] = str(len(goals))
    return goals[offset : offset + limit] if limit else goals[offset:]


@router.post(
    "/projects/{project_id}/members/{member_id}/goals", response_model=Goal, status_code=201
)
def set_goal(
    project_id: UUID,
    member_id: UUID,
    payload: GoalCreate,
    user: dict[str, str] = Depends(current_user),
) -> Goal:
    """Set by the person or their lead, usually at the start of a quarter."""
    goal = Goal(
        project_id=project_id,
        member_id=member_id,
        created_by=UUID(user["id"]),
        **payload.model_dump(),
    )

    def apply():
        fresh, _ = _fresh_member(project_id, user)
        _person(project_id, member_id, fresh)
        return store.add_goal(goal)

    return store.atomic(apply)


@router.delete("/projects/{project_id}/members/{member_id}/goals/{goal_id}", status_code=204)
def drop_goal(
    project_id: UUID, member_id: UUID, goal_id: UUID, user: dict[str, str] = Depends(current_user)
) -> None:
    def apply():
        fresh, _ = _fresh_member(project_id, user)
        _person(project_id, member_id, fresh)
        goal = store.get_goal(goal_id)
        if not goal or goal.project_id != project_id or goal.member_id != member_id:
            raise HTTPException(status_code=404, detail="Goal not found")
        store.delete_goal(goal_id)

    store.atomic(apply)


@router.get("/projects/{project_id}/members/{member_id}/reviews", response_model=list[SavedReview])
def list_saved_reviews(
    project_id: UUID,
    member_id: UUID,
    response: Response,
    limit: int | None = Query(default=None, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    user: dict[str, str] = Depends(current_user),
) -> list[SavedReview]:
    """Reviews kept for past one-to-ones, newest first."""
    _person(project_id, member_id, user)
    reviews = [
        review_for(saved, user)
        for saved in sorted(
            store.get_saved_reviews(project_id, member_id),
            key=lambda saved: saved.saved_at,
            reverse=True,
        )
    ]
    response.headers["X-Total-Count"] = str(len(reviews))
    return reviews[offset : offset + limit] if limit else reviews[offset:]


@router.post(
    "/projects/{project_id}/members/{member_id}/reviews/{period}", response_model=SavedReview
)
def save_review(
    project_id: UUID, member_id: UUID, period: str, user: dict[str, str] = Depends(current_user)
) -> SavedReview:
    """Keep this period's review as it stands now.

    Written again on the server rather than taken from the caller, so nobody
    can save a review with different numbers in it. Saving again replaces the
    snapshot and keeps what both people wrote about it.
    """
    project, member = _person(project_id, member_id, user)
    _limit(user)
    review = _review(project, member, period)

    def keep():
        # Read the latest notes inside the write transaction, after synthesis.
        # A refreshed snapshot must not overwrite a concurrently saved draft.
        fresh, _ = _fresh_member(project_id, user)
        _person(project_id, member_id, fresh)
        existing = _saved(project_id, member_id, period)
        if existing:
            existing.review = review
            existing.saved_by = UUID(fresh["id"])
            existing.saved_at = datetime.now(UTC)
            return review_for(store.save_review(existing), fresh)
        return review_for(
            store.save_review(
                SavedReview(
                    project_id=project_id,
                    member_id=member_id,
                    period=period,
                    review=review,
                    saved_by=UUID(fresh["id"]),
                )
            ),
            fresh,
        )

    return store.atomic(keep)


@router.patch(
    "/projects/{project_id}/members/{member_id}/reviews/{period}", response_model=SavedReview
)
def write_review_notes(
    project_id: UUID,
    member_id: UUID,
    period: str,
    payload: ReviewNotes,
    user: dict[str, str] = Depends(current_user),
) -> SavedReview:
    return store.atomic(lambda: _write_review_notes(project_id, member_id, period, payload, user))


def _write_review_notes(project_id, member_id, period, payload, user):
    """The person writes their self-review; a lead writes the lead's comment.

    Each only their own part: a lead cannot put words in the self-review, and
    nobody writes the lead's comment on their own review.
    """
    fresh, _ = _fresh_member(project_id, user)
    project, _ = _person(project_id, member_id, fresh)
    saved = _saved(project_id, member_id, period)
    if not saved:
        raise HTTPException(status_code=404, detail="Save the review before writing about it")
    me = UUID(fresh["id"])
    if payload.self_review is not None:
        if me != member_id:
            raise HTTPException(status_code=403, detail="Only they can write their self-review")
        saved.self_review = payload.self_review.strip()
    if payload.lead_comment is not None:
        if me == member_id or not is_manager_of(project, fresh, member_id):
            raise HTTPException(
                status_code=403, detail="Only the assigned manager can write manager feedback"
            )
        if project.access_policy == 2:
            saved.manager_draft = payload.lead_comment.strip()
            saved.manager_draft_by = me
        else:
            saved.lead_comment = payload.lead_comment.strip()
            saved.lead_comment_by = me
    return review_for(store.save_review(saved), fresh)


def review_for(saved: SavedReview, user: dict[str, str]) -> SavedReview:
    visible = saved.model_copy(deep=True)
    if str(saved.manager_draft_by) != user["id"]:
        visible.manager_draft = ""
        visible.manager_draft_by = None
    return visible


@router.post(
    "/projects/{project_id}/members/{member_id}/reviews/{period}/publish",
    response_model=SavedReview,
)
def publish_feedback(
    project_id: UUID, member_id: UUID, period: str, user: dict[str, str] = Depends(current_user)
):
    def apply():
        fresh, _ = _fresh_member(project_id, user)
        project, _ = _person(project_id, member_id, fresh)
        if not is_manager_of(project, fresh, member_id):
            raise HTTPException(
                status_code=403, detail="Only the assigned manager can publish feedback"
            )
        saved = _saved(project_id, member_id, period)
        if (
            not saved
            or saved.manager_draft_by != UUID(fresh["id"])
            or not saved.manager_draft.strip()
        ):
            raise HTTPException(
                status_code=409, detail="Save your manager feedback draft before publishing"
            )
        saved.lead_comment = saved.manager_draft
        saved.lead_comment_by = UUID(fresh["id"])
        saved.published_at = datetime.now(UTC)
        saved.feedback_version += 1
        saved.feedback_history.append(
            {
                "version": saved.feedback_version,
                "text": saved.lead_comment,
                "by": fresh["id"],
                "at": saved.published_at.isoformat(),
            }
        )
        saved.manager_draft = ""
        saved.manager_draft_by = None
        return review_for(store.save_review(saved), fresh)

    return store.atomic(apply)


def _saved(project_id: UUID, member_id: UUID, period: str) -> SavedReview | None:
    return next(
        (s for s in store.get_saved_reviews(project_id, member_id) if s.period == period), None
    )


@router.get("/projects/{project_id}/review", response_model=TeamReview)
def review_team(
    project_id: UUID,
    period: str = Query(max_length=7, description='"2026-Q3", "2026-H1" or "2026"'),
    user: dict[str, str] = Depends(current_user),
) -> TeamReview:
    """A quarter, half or year of the whole team's work, for its lead only.

    It reads every journal in the project, which is why nobody else can open it.
    """
    project = require_project_member(project_id, user)
    if project.access_policy == 1:
        require_project_lead(project_id, user, "see the team review")
    members = store.get_project_members(project)
    if project.access_policy == 2:
        members = [member for member in members if is_manager_of(project, user, member.id)]
        if not members:
            raise HTTPException(
                status_code=403, detail="Only managers can review their assigned reports"
            )
    visible = {member.id for member in members}
    _limit(user)
    start, end = parse_period(period)
    result = build_team_review(
        period,
        members,
        [
            entry
            for entry in store.get_project_work_entries(project_id, start, end)
            if entry.member_id in visible
        ],
        [issue for issue in store.get_project_issues(project) if issue.assignee_id in visible],
        [log for log in store.get_project_work_logs(project) if log.member_id in visible],
        store.get_project_holidays(project),
        store.get_project_sprints(project_id),
        project_today(project),
    )
    fresh_user, fresh_project = _fresh_member(project_id, user)
    if fresh_project.access_policy == 1:
        require_project_lead(project_id, fresh_user, "see the team review")
    elif fresh_project.access_policy == 2:
        fresh_visible = {
            member.id
            for member in store.get_project_members(fresh_project)
            if is_manager_of(fresh_project, fresh_user, member.id)
        }
        if not fresh_visible:
            raise HTTPException(
                status_code=403, detail="Only managers can review their assigned reports"
            )
        if fresh_visible != visible:
            raise HTTPException(
                status_code=403, detail="Report access changed while the review was generated"
            )
    return result
