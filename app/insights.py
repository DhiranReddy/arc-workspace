"""Sprint analysis derived from stored data.

Everything here is deterministic and needs no network. app/narrator.py turns
these facts into prose; the facts themselves stay correct when it cannot.
"""

import math
from datetime import date, timedelta
from uuid import UUID

from .calculations import weekdays_between
from .dependencies_graph import unfinished_blockers
from .models import (
    BurndownPoint,
    Issue,
    MemberSprintSummary,
    Signal,
    SignalLevel,
    Sprint,
    WorkStatus,
)


def sprint_weekdays(sprint: Sprint) -> list[date]:
    days = (sprint.end_date - sprint.start_date).days + 1
    return [
        day
        for offset in range(days)
        if (day := sprint.start_date + timedelta(days=offset)).weekday() < 5
    ]


def build_burndown(
    sprint: Sprint, issues: list[Issue], today: date, carried_points: int = 0
) -> list[BurndownPoint]:
    """Points still outstanding on each working day, against a straight ideal line.

    Burns down from the points on the board, not the commitment: a sprint
    committed to 40 with 3 scoped has 3 points of work to burn, and starting
    the line at 40 showed 37 points of work that never existed.

    A closed sprint's unfinished stories have left its board, but they were on
    it while it ran: `carried_points` puts them back, and its chart ends on
    the day it closed instead of running on to the planned end.
    """
    weekdays = sprint_weekdays(sprint)
    if not weekdays:
        return []
    if sprint.closed_at:
        today = min(today, sprint.closed_at.date())
    committed = sum(issue.story_points for issue in issues) + carried_points
    step = committed / (len(weekdays) - 1) if len(weekdays) > 1 else committed
    finished = [
        (issue.completed_on, issue.story_points)
        for issue in issues
        if issue.status is WorkStatus.DONE and issue.completed_on
    ]

    # A closed sprint's chart ends on its close: no days, and no ideal line,
    # after it. The pace stays the planned one, so an early close reads as such.
    if sprint.closed_at:
        weekdays = [day for day in weekdays if day <= today] or weekdays[:1]

    series: list[BurndownPoint] = []
    for index, day in enumerate(weekdays):
        # Counted as completed on or before this day, not exactly on it, so work
        # finished over a weekend or before the sprint opened is not lost.
        completed = sum(points for completed_on, points in finished if completed_on <= day)
        series.append(
            BurndownPoint(
                day=day,
                ideal_remaining=round(max(0.0, committed - step * index), 1),
                # The future is not drawn as a flat line: it is simply absent.
                actual_remaining=max(0, committed - completed) if day <= today else None,
            )
        )
    return series


def _pace(series: list[BurndownPoint], today: date) -> tuple[float, float] | None:
    """Actual and ideal remaining on the most recent elapsed working day."""
    elapsed = [point for point in series if point.actual_remaining is not None]
    if not elapsed or today < series[0].day:
        return None
    last = elapsed[-1]
    return float(last.actual_remaining), last.ideal_remaining


def story_risks(
    issues: list[Issue], daily_hours: dict[UUID, float], rate: float, today: date
) -> dict[UUID, str]:
    """Stories in progress for longer than work their size usually takes, and why.

    "Usually" is this team's own measure: points times the hours a point has
    cost them, over the owner's hours a day. A story is flagged once it has run
    half as long again as that, and never before two working days -- starting
    something and finishing it the next morning is not a risk. A story with no
    date it was started, from before that was recorded, is never flagged: there
    is nothing honest to say about it.
    """
    risks = {}
    for issue in issues:
        if issue.status is not WorkStatus.IN_PROGRESS or not issue.started_on:
            continue
        spent = weekdays_between(issue.started_on, today) - 1
        if issue.story_points:
            per_day = daily_hours.get(issue.assignee_id) or 8.0
            expected = max(1, math.ceil(issue.story_points * rate / per_day))
            if spent > max(2, round(expected * 1.5)):
                article = "an" if str(issue.story_points).startswith(("8", "11", "18")) else "a"
                risks[issue.id] = (
                    f"In progress {spent} working days; {article} {issue.story_points}-point "
                    f"story usually takes this team about {expected} working days."
                )
        elif spent > 5:
            risks[issue.id] = f"In progress {spent} working days, with no estimate to judge by."
    return risks


def build_signals(
    sprint: Sprint,
    members: list[MemberSprintSummary],
    issues: list[Issue],
    burndown: list[BurndownPoint],
    today: date,
    project_issues: list[Issue] | None = None,
    hours_per_point: float | None = None,
    risks: dict[UUID, str] | None = None,
) -> list[Signal]:
    """Things a lead would want flagged, most severe first.

    `project_issues` is every story in the project. Blockers are resolved
    against it rather than against this sprint's stories, because a story
    waiting on backlog work or on another sprint is the case most worth
    raising -- and looking only at this sprint made those blockers invisible,
    so the story read as ready.

    `hours_per_point` is the planner's rate. With it, each person's assigned
    points are checked against the hours they have left, which is what catches
    leave booked after the sprint was planned.
    """
    signals: list[Signal] = []
    # A closed sprint is a record. Pace, scope and quiet teammates were worth
    # raising while it ran; afterwards they only contradict "Closed".
    if sprint.closed_at:
        return signals
    committed = sprint.committed_story_points
    scoped = sum(issue.story_points for issue in issues)

    if scoped > committed:
        signals.append(
            Signal(
                level=SignalLevel.RISK,
                code="overcommitted",
                message=(
                    f"{scoped} points are on the board against a {committed} point "
                    f"commitment, {scoped - committed} over."
                ),
            )
        )
    elif not issues and committed:
        signals.append(
            Signal(
                level=SignalLevel.WATCH,
                code="nothing_scoped",
                message=f"No stories are on the board yet against a {committed} point commitment.",
            )
        )
    elif issues and scoped < committed * 0.8:
        signals.append(
            Signal(
                level=SignalLevel.WATCH,
                code="under_scoped",
                message=(
                    f"Only {scoped} of {committed} committed points are scoped onto the board."
                ),
            )
        )

    pace = _pace(burndown, today)
    if pace and pace[0] > pace[1]:
        behind = round(pace[0] - pace[1], 1)
        signals.append(
            Signal(
                level=SignalLevel.RISK if behind > committed * 0.2 else SignalLevel.WATCH,
                code="behind_pace",
                message=f"Burndown is {behind} points behind the ideal line.",
            )
        )
    elif pace and pace[0] < pace[1]:
        signals.append(
            Signal(
                level=SignalLevel.GOOD,
                code="ahead_of_pace",
                message=f"Burndown is {round(pace[1] - pace[0], 1)} points ahead of the line.",
            )
        )

    for member in members:
        if member.utilization_percent > 100:
            signals.append(
                Signal(
                    level=SignalLevel.RISK,
                    code="overloaded",
                    message=(
                        f"{member.member_name} has logged {member.hours_worked} hours against "
                        f"{member.available_hours} available."
                    ),
                    member_id=member.member_id,
                )
            )
        # Not on the sprint's first day: nobody has had a day to log yet.
        elif member.available_hours > 0 and member.hours_worked == 0 and today > sprint.start_date:
            signals.append(
                Signal(
                    level=SignalLevel.WATCH,
                    code="no_logged_work",
                    message=f"{member.member_name} has logged no work this sprint.",
                    member_id=member.member_id,
                )
            )
        if not hours_per_point:
            continue
        # The planner's arithmetic exactly -- every story this person owns in the
        # sprint, at the team's rate, against their hours after leave -- so a plan
        # it accepted never trips this, and leave booked afterwards always can.
        points = sum(i.story_points for i in issues if i.assignee_id == member.member_id)
        needed = round(points * hours_per_point, 1)
        if needed > member.available_hours + 0.01:
            signals.append(
                Signal(
                    level=SignalLevel.RISK,
                    code="over_assigned",
                    message=(
                        f"{member.member_name} owns {points} points, about {needed} hours, "
                        f"but has {member.available_hours} hours this sprint after leave."
                    ),
                    member_id=member.member_id,
                )
            )

    by_id = {issue.id: issue for issue in (project_issues or issues)}
    stuck = [
        (issue, waiting)
        for issue in issues
        if issue.status is not WorkStatus.DONE and (waiting := unfinished_blockers(issue, by_id))
    ]
    if stuck:
        points = sum(issue.story_points for issue, _ in stuck)
        # Work that cannot start is worse than work nobody has picked up: no
        # amount of capacity moves it.
        outside = [
            issue
            for issue, waiting in stuck
            if any(blocker.sprint_id != sprint.id for blocker in waiting)
        ]
        signals.append(
            Signal(
                level=SignalLevel.RISK if outside else SignalLevel.WATCH,
                code="blocked_work",
                message=(
                    f"{len(stuck)} {'story' if len(stuck) == 1 else 'stories'} worth {points} "
                    f"points cannot start yet"
                    + (
                        f", and {len(outside)} of them wait on work outside this sprint."
                        if outside
                        else "."
                    )
                ),
            )
        )

    unassigned = [issue for issue in issues if not issue.assignee_id]
    if unassigned:
        signals.append(
            Signal(
                level=SignalLevel.WATCH,
                code="unassigned_work",
                message=(
                    f"{len(unassigned)} issue{'s' if len(unassigned) > 1 else ''} worth "
                    f"{sum(issue.story_points for issue in unassigned)} points "
                    f"{'have' if len(unassigned) > 1 else 'has'} no assignee."
                ),
            )
        )

    working_days = weekdays_between(sprint.start_date, sprint.end_date)
    holiday_days = sum(member.holiday_days for member in members)
    if members and working_days and holiday_days > working_days * len(members) * 0.25:
        signals.append(
            Signal(
                level=SignalLevel.WATCH,
                code="holiday_crunch",
                message=(
                    f"{holiday_days:g} holiday days across the team remove a quarter or more "
                    f"of the sprint's capacity."
                ),
            )
        )

    titles = {issue.id: issue.title for issue in issues}
    for issue_id, why in (risks or {}).items():
        signals.append(
            Signal(level=SignalLevel.WATCH, code="at_risk", message=f"{titles[issue_id]}: {why}")
        )

    order = {SignalLevel.RISK: 0, SignalLevel.WATCH: 1, SignalLevel.GOOD: 2}
    return sorted(signals, key=lambda signal: order[signal.level])
