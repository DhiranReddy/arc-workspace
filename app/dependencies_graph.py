"""What blocks what, and whether a story can start.

Kept apart from the routers because the interesting part -- refusing a cycle --
is graph work, and because the planner and the signals both need to ask the same
questions of the same answers.
"""

from uuid import UUID

from .models import Issue, WorkStatus


def would_cycle(issue_id: UUID, blockers: list[UUID], issues: dict[UUID, Issue]) -> bool:
    """True if making `issue_id` wait on `blockers` closes a loop.

    A loop means every story in it waits for another to finish first, so none of
    them can ever start. Refusing it at the point of writing is the only way to
    keep that out of the data.
    """
    if issue_id in blockers:
        return True
    seen: set[UUID] = set()
    frontier = list(blockers)
    while frontier:
        current = frontier.pop()
        if current == issue_id:
            return True
        if current in seen:
            continue
        seen.add(current)
        blocker = issues.get(current)
        if blocker:
            frontier.extend(blocker.blocked_by)
    return False


def unfinished_blockers(issue: Issue, issues: dict[UUID, Issue]) -> list[Issue]:
    """The stories this one is still waiting on.

    A blocker that has been deleted is not a blocker: it cannot be waited on,
    and treating a missing id as an obstacle would strand the story forever.
    """
    return [
        blocker
        for blocker_id in issue.blocked_by
        if (blocker := issues.get(blocker_id)) and blocker.status is not WorkStatus.DONE
    ]


def is_blocked(issue: Issue, issues: dict[UUID, Issue]) -> bool:
    return bool(unfinished_blockers(issue, issues))
