from datetime import date, timedelta

from .models import Holiday, Issue, Member, MemberSprintSummary, Sprint, WorkLog, WorkStatus


def weekdays_between(start_date: date, end_date: date) -> int:
    days = (end_date - start_date).days + 1
    return sum((start_date + timedelta(days=offset)).weekday() < 5 for offset in range(days))


def holiday_weekdays(start_date: date, end_date: date, holidays: list[Holiday], member_id) -> float:
    """Weekdays of leave inside a range: a sprint, or a quarter being reviewed.

    Counted by date rather than by booking, so a public holiday inside someone's
    own leave is not taken off their capacity twice. A half day counts half,
    unless a full day covers the same date. Team-wide holidays (no member) count
    for everyone they were passed for.
    """
    taken: dict[date, float] = {}
    for holiday in holidays:
        if holiday.member_id not in (member_id, None):
            continue
        day = max(start_date, holiday.start_date)
        last = min(end_date, holiday.end_date)
        while day <= last:
            if day.weekday() < 5:
                taken[day] = max(taken.get(day, 0.0), 0.5 if holiday.half_day else 1.0)
            day += timedelta(days=1)
    return sum(taken.values())


def member_capacity(
    sprint: Sprint, member: Member, holidays: list[Holiday]
) -> tuple[int, float, float]:
    """Working days, holiday days, and the hours left after leave.

    The single definition of "how much time does this person actually have",
    shared by the sprint summary and the assignment planner.
    """
    working_days = weekdays_between(sprint.start_date, sprint.end_date)
    leave = holiday_weekdays(sprint.start_date, sprint.end_date, holidays, member.id)
    holiday_days = min(working_days, leave)
    from .workspace import blocked_hours

    meeting, focus = blocked_hours(sprint, member, holidays)
    return (
        working_days,
        holiday_days,
        max(0, (working_days - holiday_days) * member.capacity_hours_per_day - meeting - focus),
    )


def build_member_summary(
    sprint: Sprint,
    member: Member,
    holidays: list[Holiday],
    work_logs: list[WorkLog],
    issues: list[Issue],
    former: bool = False,
) -> MemberSprintSummary:
    """One row of the sprint summary.

    Points and hours come from different places on purpose. A story's points
    live on the story, so completed points are read off the board; counting the
    points repeated on work logs double-entered them and let the headline
    figure disagree with the burndown. Work logs carry the hours.
    """
    from .workspace import blocked_hours

    working_days, holiday_days, available_hours = member_capacity(sprint, member, holidays)
    meeting_hours, focus_hours = (0, 0) if former else blocked_hours(sprint, member, holidays)
    if former:
        # They were not here for the sprint, so counting their hours against a
        # full capacity would read as someone doing nothing.
        working_days, holiday_days, available_hours = 0, 0, 0.0
    member_logs = [log for log in work_logs if log.member_id == member.id]
    hours_worked = sum(log.hours_worked for log in member_logs)
    story_points = sum(
        issue.story_points
        for issue in issues
        if issue.assignee_id == member.id and issue.status is WorkStatus.DONE
    )
    utilization = (hours_worked / available_hours * 100) if available_hours else 0
    return MemberSprintSummary(
        member_id=member.id,
        member_name=member.name,
        working_days=working_days,
        holiday_days=holiday_days,
        available_hours=round(available_hours, 2),
        meeting_hours=meeting_hours,
        focus_hours=focus_hours,
        hours_worked=round(hours_worked, 2),
        story_points_completed=story_points,
        utilization_percent=round(utilization, 1),
        former=former,
    )


def day_label(day: date) -> str:
    """A day as people read it in a title: 9 Dec."""
    return f"{day.day} {day:%b}"
