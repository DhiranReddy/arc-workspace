"""The chance a sprint finishes: the team's own days, replayed."""

from datetime import UTC, date, datetime, timedelta
from uuid import uuid4

from app.forecast import finish_chance
from app.models import Issue, Sprint, WorkStatus

PROJECT = uuid4()
MONDAY = date(2026, 9, 28)


def sprint(start, days=12, closed=False):
    return Sprint(
        project_id=PROJECT, name='S', start_date=start, end_date=start + timedelta(days=days - 1),
        committed_story_points=20, closed_at=datetime(2026, 1, 1, tzinfo=UTC) if closed else None,
    )


def done_each_day(old, points_a_day):
    """A finished story for every working day of `old`, of `points_a_day` points."""
    day, stories = old.start_date, []
    while day <= old.end_date:
        if day.weekday() < 5:
            stories.append(Issue(project_id=PROJECT, sprint_id=old.id, title='x',
                                 story_points=points_a_day, status=WorkStatus.DONE,
                                 completed_on=day))
        day += timedelta(days=1)
    return stories


def open_story(current, points):
    return Issue(project_id=PROJECT, sprint_id=current.id, title='open', story_points=points)


def test_a_steady_team_finishes_what_fits_and_not_what_does_not() -> None:
    old = sprint(MONDAY - timedelta(days=14), closed=True)
    current = sprint(MONDAY, days=5)  # Monday to Friday
    history = done_each_day(old, 2)  # 10 days, 2 points each

    fits = finish_chance(current, [old, current], history + [open_story(current, 6)], MONDAY)
    too_much = finish_chance(current, [old, current], history + [open_story(current, 20)], MONDAY)

    assert (fits.probability, fits.days_left) == (100, 5)
    assert fits.likely_by == MONDAY + timedelta(days=2)
    assert too_much.probability == 0
    assert too_much.likely_by == MONDAY + timedelta(days=11)  # the tenth working day
    assert fits.days_sampled == 10


def test_an_uneven_team_gets_a_chance_between_and_the_same_one_each_time() -> None:
    old = sprint(MONDAY - timedelta(days=14), closed=True)
    current = sprint(MONDAY, days=5)
    history = done_each_day(old, 4)
    # Every other day nothing at all: those days are samples too.
    for story in history[::2]:
        story.status = WorkStatus.TODO
    issues = history + [open_story(current, 10)]

    first = finish_chance(current, [old, current], issues, MONDAY)
    again = finish_chance(current, [old, current], issues, MONDAY)

    assert 0 < first.probability < 100
    assert first == again
    assert first.likely_by <= first.safe_by


def test_too_little_history_says_so_and_nothing_left_is_certain() -> None:
    current = sprint(MONDAY, days=5)
    unknown = finish_chance(current, [current], [open_story(current, 5)], MONDAY)
    done = Issue(project_id=PROJECT, sprint_id=current.id, title='d', story_points=3,
                 status=WorkStatus.DONE, completed_on=MONDAY)
    finished = finish_chance(current, [current], [done], MONDAY)
    empty = finish_chance(current, [current], [], MONDAY)

    assert unknown.probability is None and 'Needs 10 working days' in unknown.note
    assert finished.probability == 100
    assert empty.probability is None and 'No stories' in empty.note
