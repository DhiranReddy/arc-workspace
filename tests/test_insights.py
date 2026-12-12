from datetime import date
from uuid import uuid4

from app.insights import build_burndown, build_signals, sprint_weekdays
from app.models import Issue, MemberSprintSummary, SignalLevel, Sprint, WorkStatus

SPRINT = Sprint(
    project_id=uuid4(),
    name='Sprint 6',
    start_date=date(2026, 9, 7),   # Monday
    end_date=date(2026, 9, 18),    # Friday, two weeks later
    committed_story_points=20,
)


def issue(points: int, status: WorkStatus = WorkStatus.TODO, done: date | None = None) -> Issue:
    return Issue(
        project_id=SPRINT.project_id,
        sprint_id=SPRINT.id, title='w', story_points=points, status=status, completed_on=done
    )


def member(name: str, **kwargs) -> MemberSprintSummary:
    defaults = {
        'member_id': uuid4(),
        'member_name': name,
        'working_days': 10,
        'holiday_days': 0,
        'available_hours': 80.0,
        'hours_worked': 40.0,
        'story_points_completed': 5,
        'utilization_percent': 50.0,
    }
    return MemberSprintSummary(**{**defaults, **kwargs})


def test_weekdays_skip_the_weekend() -> None:
    days = sprint_weekdays(SPRINT)
    assert len(days) == 10
    assert days[0] == date(2026, 9, 7)
    assert days[4] == date(2026, 9, 11)
    assert days[5] == date(2026, 9, 14)  # Monday, not Saturday
    assert all(day.weekday() < 5 for day in days)


def test_ideal_line_runs_from_the_scoped_points_to_zero() -> None:
    series = build_burndown(SPRINT, [issue(20)], today=SPRINT.end_date)
    assert series[0].ideal_remaining == 20.0
    assert series[-1].ideal_remaining == 0.0
    ideals = [point.ideal_remaining for point in series]
    assert ideals == sorted(ideals, reverse=True)


def test_actual_line_falls_as_issues_complete_and_stops_at_today() -> None:
    issues = [
        issue(5, WorkStatus.DONE, date(2026, 9, 8)),
        issue(3, WorkStatus.DONE, date(2026, 9, 10)),
        issue(12, WorkStatus.TODO),
    ]
    series = build_burndown(SPRINT, issues, today=date(2026, 9, 11))
    plotted = {point.day: point.actual_remaining for point in series}

    assert plotted[date(2026, 9, 7)] == 20
    assert plotted[date(2026, 9, 8)] == 15
    assert plotted[date(2026, 9, 9)] == 15
    assert plotted[date(2026, 9, 10)] == 12
    assert plotted[date(2026, 9, 11)] == 12
    # Days after today are not drawn at all, rather than drawn flat.
    assert plotted[date(2026, 9, 14)] is None
    assert plotted[date(2026, 9, 18)] is None


def test_a_single_day_sprint_does_not_divide_by_zero() -> None:
    one_day = Sprint(
        project_id=uuid4(),
        name='Spike',
        start_date=date(2026, 9, 7),
        end_date=date(2026, 9, 7),
        committed_story_points=3,
    )
    story = Issue(project_id=one_day.project_id, sprint_id=one_day.id, title='w', story_points=3)
    series = build_burndown(one_day, [story], today=date(2026, 9, 7))
    assert [point.ideal_remaining for point in series] == [3.0]


def test_work_finished_on_a_weekend_is_not_lost() -> None:
    saturday = date(2026, 9, 12)
    series = build_burndown(
        SPRINT, [issue(8, WorkStatus.DONE, saturday), issue(12)], today=SPRINT.end_date
    )
    plotted = {point.day: point.actual_remaining for point in series}

    assert plotted[date(2026, 9, 11)] == 20   # the Friday before
    assert plotted[date(2026, 9, 14)] == 12   # the Monday after picks it up


def test_the_burndown_starts_at_the_board_not_the_commitment() -> None:
    # Committed to 20, one 3-point story scoped: 3 points of work, not 20.
    series = build_burndown(SPRINT, [issue(3)], today=SPRINT.start_date)
    assert series[0].actual_remaining == 3
    assert series[0].ideal_remaining == 3.0


def test_a_closed_sprint_burns_what_it_carried_and_stops_on_its_close() -> None:
    from datetime import UTC, datetime

    # Closed on day two with its one unfinished 3-point story moved to the backlog.
    closed = SPRINT.model_copy(update={'closed_at': datetime(2026, 9, 8, 15, tzinfo=UTC)})
    series = build_burndown(
        closed, [issue(5, WorkStatus.DONE, date(2026, 9, 7))], SPRINT.end_date, carried_points=3
    )
    assert series[0].ideal_remaining == 8.0
    assert [point.actual_remaining for point in series] == [3, 3]
    assert series[-1].day == date(2026, 9, 8)


def test_work_finished_before_the_sprint_opened_counts_from_day_one() -> None:
    series = build_burndown(
        SPRINT, [issue(6, WorkStatus.DONE, date(2026, 9, 1)), issue(14)], today=SPRINT.end_date
    )
    assert series[0].actual_remaining == 14


def test_a_weekend_only_sprint_produces_no_series() -> None:
    weekend = Sprint(
        project_id=uuid4(),
        name='Weekend',
        start_date=date(2026, 9, 12),
        end_date=date(2026, 9, 13),
        committed_story_points=3,
    )
    assert build_burndown(weekend, [], today=date(2026, 9, 12)) == []


def codes(**kwargs) -> dict[str, SignalLevel]:
    issues = kwargs.get('issues', [])
    today = kwargs.get('today', SPRINT.end_date)
    burndown = build_burndown(SPRINT, issues, today)
    signals = build_signals(SPRINT, kwargs.get('members', [member('Ada')]), issues, burndown, today)
    return {signal.code: signal.level for signal in signals}


def test_scoping_more_points_than_committed_is_a_risk() -> None:
    assert codes(issues=[issue(15), issue(12)])['overcommitted'] is SignalLevel.RISK


def test_scoping_far_less_than_committed_is_watched() -> None:
    assert codes(issues=[issue(5)])['under_scoped'] is SignalLevel.WATCH


def test_a_board_matching_the_commitment_raises_neither() -> None:
    found = codes(issues=[issue(20, WorkStatus.DONE, date(2026, 9, 8))])
    assert 'overcommitted' not in found and 'under_scoped' not in found


def test_over_and_under_worked_members_are_flagged() -> None:
    found = codes(
        members=[
            member('Overloaded', hours_worked=100.0, utilization_percent=125.0),
            member('Idle', hours_worked=0.0, utilization_percent=0.0),
        ]
    )
    assert found['overloaded'] is SignalLevel.RISK
    assert found['no_logged_work'] is SignalLevel.WATCH


def test_unassigned_and_holiday_pressure_are_flagged() -> None:
    found = codes(
        issues=[issue(10), issue(10)],
        members=[member('Ada', holiday_days=4), member('Grace', holiday_days=4)],
    )
    assert found['unassigned_work'] is SignalLevel.WATCH
    assert found['holiday_crunch'] is SignalLevel.WATCH


def test_pace_is_measured_against_the_ideal_line() -> None:
    nothing_done = codes(issues=[issue(20)], today=date(2026, 9, 16))
    assert nothing_done['behind_pace'] is SignalLevel.RISK

    all_done = codes(
        issues=[issue(20, WorkStatus.DONE, date(2026, 9, 8))], today=date(2026, 9, 9)
    )
    assert all_done['ahead_of_pace'] is SignalLevel.GOOD


def test_pace_is_silent_before_the_sprint_starts() -> None:
    assert 'behind_pace' not in codes(issues=[issue(20)], today=date(2026, 9, 1))


def test_risks_sort_above_watches_and_good_news() -> None:
    burndown = build_burndown(SPRINT, [issue(30)], date(2026, 9, 16))
    signals = build_signals(
        SPRINT,
        [member('Ada', hours_worked=0.0, utilization_percent=0.0)],
        [issue(30)],
        burndown,
        date(2026, 9, 16),
    )
    levels = [signal.level for signal in signals]
    assert levels == sorted(levels, key=lambda level: ['risk', 'watch', 'good'].index(level.value))


def test_unassigned_message_agrees_in_number() -> None:
    one = build_signals(SPRINT, [member('Ada')], [issue(13)], [], SPRINT.end_date)
    assert '1 issue worth 13 points has no assignee.' in [s.message for s in one]

    two = build_signals(SPRINT, [member('Ada')], [issue(8), issue(5)], [], SPRINT.end_date)
    assert '2 issues worth 13 points have no assignee.' in [s.message for s in two]


def test_completion_and_burndown_agree_on_the_same_completed_work() -> None:
    """The headline percentage and the chart must not tell different stories.

    They disagreed while points were counted from work logs and the burndown
    from the board: a sprint could read 47% complete beside a flat line.
    """
    from app.calculations import build_member_summary
    from app.models import Member

    ada = Member(name='Ada', email='ada@example.com', capacity_hours_per_day=8)
    issues = [
        issue(8, WorkStatus.DONE, date(2026, 9, 9)),
        issue(5, WorkStatus.DONE, date(2026, 9, 11)),
        issue(7, WorkStatus.IN_PROGRESS),
    ]
    for done in issues[:2]:
        done.assignee_id = ada.id

    row = build_member_summary(SPRINT, ada, [], [], issues)
    series = build_burndown(SPRINT, issues, today=SPRINT.end_date)
    committed = SPRINT.committed_story_points

    assert row.story_points_completed == 13
    assert series[-1].actual_remaining == committed - 13


def test_a_closed_sprint_raises_nothing() -> None:
    from datetime import UTC, datetime

    closed = SPRINT.model_copy(update={'closed_at': datetime(2026, 9, 10, tzinfo=UTC)})
    quiet = member('Ada', hours_worked=0.0)
    burndown = build_burndown(closed, [issue(5)], closed.end_date)
    assert build_signals(closed, [quiet], [issue(5)], burndown, closed.end_date) == []


def test_an_empty_sprint_asks_for_stories_and_nobody_is_nagged_on_day_one() -> None:
    found = codes(issues=[], members=[member('Ada', hours_worked=0.0)], today=SPRINT.start_date)
    assert found['nothing_scoped'] is SignalLevel.WATCH
    assert 'no_logged_work' not in found
