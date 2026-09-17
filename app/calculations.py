from datetime import date, timedelta

from .models import Holiday, Issue, Member, MemberSprintSummary, Sprint, WorkLog, WorkStatus


def weekdays_between(start_date: date, end_date: date) -> int:
    days = (end_date - start_date).days + 1
    return sum((start_date + timedelta(days=offset)).weekday() < 5 for offset in range(days))


def holiday_weekdays(start_date: date, end_date: date, holidays: list[Holiday], member_id) -> int:
    """Weekdays of leave inside a range: a sprint, or a quarter being reviewed."""
    total = 0
    for holiday in holidays:
        if holiday.member_id != member_id:
            continue
        overlap_start = max(start_date, holiday.start_date)
        overlap_end = min(end_date, holiday.end_date)
        if overlap_start <= overlap_end:
            total += weekdays_between(overlap_start, overlap_end)
    return total


def member_capacity(
    sprint: Sprint, member: Member, holidays: list[Holiday]
) -> tuple[int, int, float]:
    """Working days, holiday days, and the hours left after leave.

    The single definition of "how much time does this person actually have",
    shared by the sprint summary and the assignment planner.
    """
    working_days = weekdays_between(sprint.start_date, sprint.end_date)
    leave = holiday_weekdays(sprint.start_date, sprint.end_date, holidays, member.id)
    holiday_days = min(working_days, leave)
    return working_days, holiday_days, (working_days - holiday_days) * member.capacity_hours_per_day


def build_member_summary(
    sprint: Sprint,
    member: Member,
    holidays: list[Holiday],
    work_logs: list[WorkLog],
    issues: list[Issue],
) -> MemberSprintSummary:
    """One row of the sprint summary.

    Points and hours come from different places on purpose. A story's points
    live on the story, so completed points are read off the board; counting the
    points repeated on work logs double-entered them and let the headline
    figure disagree with the burndown. Work logs carry the hours.
    """
    working_days, holiday_days, available_hours = member_capacity(sprint, member, holidays)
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
        hours_worked=round(hours_worked, 2),
        story_points_completed=story_points,
        utilization_percent=round(utilization, 1),
    )
