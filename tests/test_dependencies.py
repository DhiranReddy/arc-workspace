"""Blocking relationships, and the loop that must never be storable."""

from uuid import UUID, uuid4

import pytest

from app.dependencies_graph import is_blocked, unfinished_blockers, would_cycle
from app.models import Issue, WorkStatus

PROJECT = uuid4()


def story(name: str, *, blocked_by=(), done=False) -> Issue:
    return Issue(
        project_id=PROJECT,
        title=name,
        blocked_by=list(blocked_by),
        status=WorkStatus.DONE if done else WorkStatus.TODO,
    )


def graph(*issues: Issue) -> dict[UUID, Issue]:
    return {issue.id: issue for issue in issues}


# --- cycles -------------------------------------------------------------

def test_a_story_cannot_wait_on_itself() -> None:
    a = story('A')
    assert would_cycle(a.id, [a.id], graph(a))


def test_two_stories_cannot_wait_on_each_other() -> None:
    a, b = story('A'), story('B')
    b.blocked_by = [a.id]
    # A waiting on B closes the loop.
    assert would_cycle(a.id, [b.id], graph(a, b))


def test_a_longer_loop_is_caught() -> None:
    a, b, c, d = story('A'), story('B'), story('C'), story('D')
    b.blocked_by = [a.id]
    c.blocked_by = [b.id]
    d.blocked_by = [c.id]
    assert would_cycle(a.id, [d.id], graph(a, b, c, d))


def test_a_chain_that_does_not_close_is_allowed() -> None:
    a, b, c = story('A'), story('B'), story('C')
    b.blocked_by = [a.id]
    assert not would_cycle(c.id, [b.id], graph(a, b, c))


def test_a_diamond_is_not_a_cycle() -> None:
    """Two stories waiting on the same one, and a fourth waiting on both."""
    root, left, right, top = story('root'), story('left'), story('right'), story('top')
    left.blocked_by = [root.id]
    right.blocked_by = [root.id]
    assert not would_cycle(top.id, [left.id, right.id], graph(root, left, right, top))


def test_a_missing_blocker_does_not_derail_the_search() -> None:
    a = story('A')
    assert not would_cycle(a.id, [uuid4()], graph(a))


# --- being blocked ------------------------------------------------------

def test_a_story_is_blocked_until_every_blocker_is_done() -> None:
    first, second = story('first'), story('second')
    waiting = story('waiting', blocked_by=[first.id, second.id])
    issues = graph(first, second, waiting)

    assert is_blocked(waiting, issues)
    assert {b.title for b in unfinished_blockers(waiting, issues)} == {'first', 'second'}

    first.status = WorkStatus.DONE
    assert [b.title for b in unfinished_blockers(waiting, issues)] == ['second']
    second.status = WorkStatus.DONE
    assert not is_blocked(waiting, issues)


def test_a_deleted_blocker_does_not_strand_the_story() -> None:
    """An id pointing at nothing cannot be waited on, so it must not block."""
    waiting = story('waiting', blocked_by=[uuid4()])
    assert not is_blocked(waiting, graph(waiting))


def test_a_story_with_no_blockers_is_never_blocked() -> None:
    assert not is_blocked(story('free'), graph())


@pytest.mark.parametrize('status', [WorkStatus.TODO, WorkStatus.IN_PROGRESS])
def test_a_blocker_still_in_flight_counts(status) -> None:
    blocker = story('blocker')
    blocker.status = status
    waiting = story('waiting', blocked_by=[blocker.id])
    assert is_blocked(waiting, graph(blocker, waiting))
