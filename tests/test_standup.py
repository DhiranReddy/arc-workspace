"""The daily standup, read off the board rather than typed by anyone."""

from datetime import date, datetime
from uuid import uuid4

from app.models import Issue, Member, Sprint, WorkLog, WorkStatus
from app.standup import build_standup, previous_working_day

SPRINT = Sprint(
    project_id=uuid4(),
    name='Sprint 06',
    start_date=date(2026, 9, 7),    # Monday
    end_date=date(2026, 9, 18),     # Friday
    committed_story_points=20,
)
ADA = Member(name='Ada', email='ada@example.com')
GRACE = Member(name='Grace', email='grace@example.com')


def story(title, owner=None, status=WorkStatus.TODO, done_on=None, points=3, blocked_by=()):
    return Issue(
        sprint_id=SPRINT.id,
        project_id=SPRINT.project_id,
        title=title,
        story_points=points,
        assignee_id=owner.id if owner else None,
        status=status,
        completed_on=done_on,
        blocked_by=list(blocked_by),
    )


def log(member, hours, when):
    return WorkLog(
        sprint_id=SPRINT.id, member_id=member.id, title='w', hours_worked=hours, logged_at=when
    )


def standup(issues, members=(ADA,), logs=(), today=date(2026, 9, 10), since=None, extra=()):
    return build_standup(
        SPRINT, list(members), list(issues), list(logs),
        [*issues, *extra], today, since,
    )


def who(result, name):
    return next(person for person in result.people if person.member_name == name)


# --- the window ---------------------------------------------------------

def test_monday_reaches_back_over_the_weekend() -> None:
    """One calendar day back would show an empty standup every Monday."""
    assert previous_working_day(date(2026, 9, 14), SPRINT) == date(2026, 9, 11)   # Mon -> Fri
    assert previous_working_day(date(2026, 9, 10), SPRINT) == date(2026, 9, 9)    # Thu -> Wed


def test_the_first_morning_reaches_to_the_start_of_the_sprint() -> None:
    assert previous_working_day(SPRINT.start_date, SPRINT) == SPRINT.start_date


# --- the three questions ------------------------------------------------

def test_what_moved_covers_only_the_window() -> None:
    issues = [
        story('Shipped yesterday', ADA, WorkStatus.DONE, date(2026, 9, 9)),
        story('Shipped last week', ADA, WorkStatus.DONE, date(2026, 9, 7)),
    ]
    assert who(standup(issues), 'Ada').finished == ['Shipped yesterday']


def test_what_is_moving_is_whatever_is_in_flight_now() -> None:
    issues = [
        story('Underway', ADA, WorkStatus.IN_PROGRESS),
        story('Not started', ADA),
        story('Someone elses', GRACE, WorkStatus.IN_PROGRESS),
    ]
    assert who(standup(issues), 'Ada').in_flight == ['Underway']


def test_what_is_in_the_way_names_the_blocker() -> None:
    blocker = story('Do this first')
    waiting = story('Cannot start', ADA, blocked_by=[blocker.id])
    result = standup([blocker, waiting])

    assert [item.title for item in who(result, 'Ada').blocked] == ['Cannot start']
    assert who(result, 'Ada').blocked[0].waiting_on == ['Do this first']


def test_a_blocker_in_the_backlog_still_shows_as_in_the_way() -> None:
    """It is not in the sprint, so the sprint's own stories cannot name it."""
    elsewhere = Issue(project_id=SPRINT.project_id, title='Backlog groundwork')
    waiting = story('Waits on backlog', ADA, blocked_by=[elsewhere.id])
    result = standup([waiting], extra=[elsewhere])

    assert who(result, 'Ada').blocked[0].waiting_on == ['Backlog groundwork']


def test_hours_are_counted_only_inside_the_window() -> None:
    logs = [
        log(ADA, 6, datetime(2026, 9, 9, 10)),
        log(ADA, 4, datetime(2026, 9, 10, 10)),
        log(ADA, 9, datetime(2026, 9, 7, 10)),   # before the window
    ]
    assert who(standup([], logs=logs), 'Ada').hours_logged == 10.0


# --- what a lead would otherwise miss -----------------------------------

def test_someone_with_nothing_moving_is_marked_quiet() -> None:
    result = standup([story('Untouched', ADA)], members=(ADA, GRACE))

    assert who(result, 'Ada').quiet
    assert who(result, 'Grace').quiet


def test_anyone_with_work_or_hours_is_not_quiet() -> None:
    busy = standup([story('Underway', ADA, WorkStatus.IN_PROGRESS)])
    assert not who(busy, 'Ada').quiet

    logging_only = standup([], logs=[log(ADA, 2, datetime(2026, 9, 9, 10))])
    assert not who(logging_only, 'Ada').quiet


def test_in_flight_work_with_no_owner_is_surfaced_separately() -> None:
    """No person's section would show it, so it would go unmentioned."""
    issues = [story('Nobody owns this', None, WorkStatus.IN_PROGRESS)]
    assert standup(issues).ownerless_in_flight == ['Nobody owns this']


# --- where the sprint stands --------------------------------------------

def test_the_standup_says_how_much_sprint_is_left() -> None:
    issues = [
        story('Done', ADA, WorkStatus.DONE, date(2026, 9, 9), points=8),
        story('Open', ADA, WorkStatus.TODO, points=5),
    ]
    result = standup(issues, today=date(2026, 9, 10))

    # The unfinished work on the board, never the commitment minus what is done.
    assert result.points_left == 5
    assert result.days_left == 7          # 10th to 18th inclusive, weekdays only
    assert result.since == date(2026, 9, 9)


def test_an_explicit_window_is_honoured() -> None:
    issues = [story('Older', ADA, WorkStatus.DONE, date(2026, 9, 8))]
    result = standup(issues, since=date(2026, 9, 8))

    assert result.since == date(2026, 9, 8)
    assert who(result, 'Ada').finished == ['Older']
