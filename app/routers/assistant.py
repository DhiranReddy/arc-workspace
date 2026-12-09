"""The AI's endpoints: the assistant, and everything it writes for the team.

Each can call a model, so each spends from one allowance per person. Each also
answers without a model, from the facts, so nothing here fails for want of one.
"""

import json
import threading
from datetime import datetime
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException

from .. import ratelimit
from ..assistant import ask, ask_streaming
from ..dependencies import (
    current_user,
    project_today,
    require_open_project_sprint,
    require_project_member,
    require_project_sprint,
)
from ..models import (
    AssistantAnswer,
    AssistantQuestion,
    BacklogEstimates,
    BacklogReview,
    Digest,
    Issue,
    MeetingNotes,
    Project,
    Retrospective,
    StakeholderUpdate,
    StoriesFromNotes,
    StoryDraft,
    StoryIdea,
    StorySplit,
    ThreadSummary,
    WorkStatus,
)
from ..store import store
from ..streaming import GenerationResponse
from ..writer import (
    digest,
    draft_story,
    estimate_backlog,
    retrospective,
    review_backlog,
    split_story,
    stakeholder_update,
    stories_from_notes,
    summarise_thread,
)

router = APIRouter(tags=["assistant"])


def _member(project_id: UUID, user: dict[str, str]) -> Project:
    project = require_project_member(project_id, user)
    ratelimit.ai_budget(user["id"])
    return project


def _still_member(project_id: UUID, user: dict[str, str]) -> Project:
    """Recheck identity and membership after work that may outlive access."""
    fresh = store.get_user(UUID(user["id"]))
    if not fresh or fresh.get("token_version", "1") != user.get("token_version", "1"):
        raise HTTPException(status_code=401, detail="Invalid or expired token")
    return require_project_member(project_id, fresh)


def _checked(project_id: UUID, user: dict[str, str], result):
    _still_member(project_id, user)
    return result


def _story(project_id: UUID, issue_id: UUID) -> Issue:
    issue = store.get_issue(issue_id)
    if not issue or issue.project_id != project_id:
        raise HTTPException(status_code=404, detail="Issue not found")
    return issue


@router.post("/projects/{project_id}/assistant", response_model=AssistantAnswer)
def ask_assistant(
    project_id: UUID, payload: AssistantQuestion, user: dict[str, str] = Depends(current_user)
) -> AssistantAnswer:
    """Ask anything about the workspace. Answered from what the asker can see."""
    result = ask(_member(project_id, user), user, payload.question, payload.history)
    return _checked(project_id, user, result)


@router.post("/projects/{project_id}/assistant/stream")
def ask_assistant_streaming(
    project_id: UUID, payload: AssistantQuestion, user: dict[str, str] = Depends(current_user)
) -> GenerationResponse:
    """The same answer, as server-sent events while it is written: "text" pieces
    to show as they come, then "done" with the checked answer, which replaces
    them. A slow model's ten seconds read as an answer arriving, not a wait."""
    project = _member(project_id, user)
    cancelled = threading.Event()

    def events():
        iterator = ask_streaming(
            project, user, payload.question, payload.history, cancelled=cancelled
        )
        try:
            for event in iterator:
                if cancelled.is_set():
                    return
                try:
                    _still_member(project_id, user)
                except HTTPException:
                    return
                yield f"data: {json.dumps(event)}\n\n"
        finally:
            iterator.close()

    return GenerationResponse(events(), cancelled)


@router.post("/projects/{project_id}/stories/draft", response_model=StoryDraft)
def draft_a_story(
    project_id: UUID, payload: StoryIdea, user: dict[str, str] = Depends(current_user)
) -> StoryDraft:
    """A whole story from one line. Nothing is saved: the draft fills the form."""
    return _checked(project_id, user, draft_story(_member(project_id, user), payload.idea))


@router.post("/projects/{project_id}/issues/{issue_id}/split", response_model=StorySplit)
def split_a_story(
    project_id: UUID, issue_id: UUID, user: dict[str, str] = Depends(current_user)
) -> StorySplit:
    """Smaller stories to replace a big one. Proposed only; nothing is saved."""
    project = require_project_member(project_id, user)
    story = _story(project_id, issue_id)
    if story.split_into or story.status is WorkStatus.DONE:
        raise HTTPException(status_code=409, detail="Only an unfinished, active story can be split")
    if story.sprint_id:
        require_open_project_sprint(project_id, story.sprint_id, user)
    ratelimit.ai_budget(user["id"])
    return _checked(project_id, user, split_story(project, story))


@router.post("/projects/{project_id}/sprints/{sprint_id}/retro", response_model=Retrospective)
def sprint_retrospective(
    project_id: UUID, sprint_id: UUID, user: dict[str, str] = Depends(current_user)
) -> Retrospective:
    """A draft retrospective. Kept only if the team saves it to its memory."""
    project, sprint = require_project_sprint(project_id, sprint_id, user)
    today = project_today(project)
    # On day one there is nothing to look back on, and the rules called every
    # open story "did not finish".
    if not sprint.closed_at and today < sprint.end_date:
        raise HTTPException(
            status_code=409,
            detail=(
                "A retrospective can be drafted from the sprint's last day, or once it is closed."
            ),
        )
    ratelimit.ai_budget(user["id"])
    return _checked(project_id, user, retrospective(project, sprint, today))


@router.post(
    "/projects/{project_id}/issues/{issue_id}/comments/summary", response_model=ThreadSummary
)
def summarise_discussion(
    project_id: UUID, issue_id: UUID, user: dict[str, str] = Depends(current_user)
) -> ThreadSummary:
    project = _member(project_id, user)
    issue = _story(project_id, issue_id)
    if len(store.get_issue_comments(issue.id)) < 2:
        raise HTTPException(status_code=422, detail="There is not enough said to sum up yet")
    return _checked(project_id, user, summarise_thread(project, issue))


@router.get("/projects/{project_id}/digest", response_model=Digest)
def since_you_looked(
    project_id: UUID, since: datetime, user: dict[str, str] = Depends(current_user)
) -> Digest:
    """What others did in the project since `since`, which the page remembers."""
    return _checked(project_id, user, digest(_member(project_id, user), user, since))


@router.get("/projects/{project_id}/backlog/review", response_model=BacklogReview)
def review_the_backlog(
    project_id: UUID, user: dict[str, str] = Depends(current_user)
) -> BacklogReview:
    """What in the backlog needs attention: duplication, unclear scope,
    estimates, acceptance, size, dependencies and skill coverage. Computed;
    no model is asked."""
    return _checked(project_id, user, review_backlog(require_project_member(project_id, user)))


@router.post("/projects/{project_id}/backlog/estimate", response_model=BacklogEstimates)
def estimate_the_backlog(
    project_id: UUID, user: dict[str, str] = Depends(current_user)
) -> BacklogEstimates:
    """Proposed points for up to twenty unestimated backlog stories, judged
    against the team's own. Nothing is saved: a person accepts them."""
    return _checked(project_id, user, estimate_backlog(_member(project_id, user)))


@router.post("/projects/{project_id}/stories/from-notes", response_model=StoriesFromNotes)
def stories_from_meeting_notes(
    project_id: UUID, payload: MeetingNotes, user: dict[str, str] = Depends(current_user)
) -> StoriesFromNotes:
    """The work a meeting's notes ask for, as draft stories. Nothing is saved:
    a person ticks the ones to add."""
    return _checked(
        project_id,
        user,
        stories_from_notes(
            _member(project_id, user), payload.notes, private=payload.context == "private_1on1"
        ),
    )


@router.post("/projects/{project_id}/stakeholder-update", response_model=StakeholderUpdate)
def write_stakeholder_update(
    project_id: UUID, user: dict[str, str] = Depends(current_user)
) -> StakeholderUpdate:
    """The week, written for people outside the team, to edit and send. Nothing
    is sent from here."""
    project = _member(project_id, user)
    return _checked(project_id, user, stakeholder_update(project, project_today(project)))
