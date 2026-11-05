"""Apply a reviewed split as one recoverable operation, retaining its history."""

from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException

from ..dependencies import current_user, require_open_project_sprint, require_project_member
from ..models import ChecklistItem, Issue, MutationReceipt, SplitApplied, SplitApply, WorkStatus
from ..mutations import fingerprint, replay
from ..store import store
from .timers import settle_issue_timers

router = APIRouter(tags=["stories"])


@router.post("/projects/{project_id}/issues/{issue_id}/split/apply", response_model=SplitApplied)
def apply_split(
    project_id: UUID,
    issue_id: UUID,
    payload: SplitApply,
    user: dict[str, str] = Depends(current_user),
) -> SplitApplied:
    request_hash = fingerprint(
        f"split:{issue_id}",
        payload.model_dump(mode="json", exclude={"operation_id"}),
    )

    def attempt():
        actor = UUID(user["id"])
        fresh = store.get_user(actor)
        if not fresh or fresh.get("token_version", "1") != user.get("token_version", "1"):
            raise HTTPException(status_code=401, detail="Invalid or expired token")
        project = require_project_member(project_id, fresh)
        previous = replay(payload.operation_id, project_id, fresh, "split", request_hash)
        if previous is not None:
            return previous
        source = store.get_issue(issue_id)
        if not source or source.project_id != project_id:
            raise HTTPException(status_code=404, detail="Story not found")
        if source.sprint_id:
            require_open_project_sprint(project_id, source.sprint_id, fresh)
        if source.split_into or source.status is WorkStatus.DONE:
            raise HTTPException(
                status_code=409, detail="Only an unfinished, active story can be split"
            )
        if source.version != payload.expected_version:
            raise HTTPException(
                status_code=409,
                detail=(
                    "This story changed while the split was being reviewed. Request a fresh split."
                ),
            )
        others = store.get_project_issues(project)
        following = sorted(issue.order for issue in others if issue.order > source.order)
        next_rank = following[0] if following else source.order + 1
        step = (next_rank - source.order) / (len(payload.parts) + 1)
        children = []
        for index, part in enumerate(payload.parts):
            checklist = {
                item.text.casefold(): ChecklistItem(text=item.text, done=item.done)
                for item in source.checklist
            }
            for text in part.acceptance:
                checklist.setdefault(text.strip().casefold(), ChecklistItem(text=text))
            if len(checklist) > 30:
                raise HTTPException(
                    status_code=422,
                    detail=(
                        "A replacement story would have more than 30 acceptance criteria. "
                        "Simplify the split before applying it."
                    ),
                )
            child = Issue(
                project_id=project_id,
                sprint_id=source.sprint_id,
                title=part.title,
                description=part.description or source.description,
                issue_type=source.issue_type,
                priority=source.priority,
                story_points=part.story_points,
                assignee_id=source.assignee_id,
                epic_id=source.epic_id,
                labels=source.labels.copy(),
                blocked_by=source.blocked_by.copy(),
                checklist=list(checklist.values()),
                split_from=source.id,
                rank=source.order + step * (index + 1),
            )
            children.append(store.add_issue(child))

        original = source.model_copy(deep=True)
        if not payload.keep_original:
            # Time remains on the source story and its original sprint. A live
            # timer is settled in this transaction before the source is archived.
            settle_issue_timers(project_id, [source.id])
            original.split_into = [child.id for child in children]
            for other in others:
                if source.id not in other.blocked_by:
                    continue
                changed = other.model_copy(deep=True)
                changed.blocked_by = list(
                    dict.fromkeys(
                        blocker
                        for old in other.blocked_by
                        for blocker in (
                            [child.id for child in children] if old == source.id else [old]
                        )
                    )
                )
                if store.compare_and_save_issue(changed, other.version) is None:
                    raise HTTPException(
                        status_code=409,
                        detail=(
                            "A dependent story changed. No split was saved. Review and try again."
                        ),
                    )
        if store.compare_and_save_issue(original, source.version) is None:
            raise HTTPException(status_code=409, detail="This story changed. No split was saved.")
        store.record(
            project_id,
            fresh,
            f"{fresh['name']} split {source.title} into {len(children)} stories",
            "success",
        )
        store.save_mutation(
            MutationReceipt(
                id=payload.operation_id,
                project_id=project_id,
                actor_id=actor,
                kind="split",
                fingerprint=request_hash,
                issues=children,
            )
        )
        return children

    children = store.atomic(attempt)
    return SplitApplied(
        operation_id=payload.operation_id,
        original_id=issue_id,
        kept_original=payload.keep_original,
        issues=children,
    )
