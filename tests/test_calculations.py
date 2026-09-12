from datetime import date
from uuid import uuid4

from app.calculations import build_member_summary
from app.models import Holiday, Issue, Member, Sprint, WorkLog, WorkStatus


def test_member_summary_removes_weekday_holidays_from_capacity() -> None:
    member = Member(name="Ada", email="ada@example.com", capacity_hours_per_day=8)
    sprint = Sprint(
        name="Sprint 1",
        start_date=date(2026, 9, 7),
        end_date=date(2026, 9, 18),
        committed_story_points=20,
        project_id=uuid4(),
    )
    holiday = Holiday(
        member_id=member.id,
        start_date=date(2026, 9, 10),
        end_date=date(2026, 9, 11),
    )
    log = WorkLog(
        sprint_id=sprint.id,
        member_id=member.id,
        title="Build API",
        story_points=5,
        hours_worked=12,
    )

    # Points are read off the board; the work log supplies the hours.
    done = Issue(
        project_id=sprint.project_id,
        sprint_id=sprint.id,
        title="Build API",
        story_points=5,
        assignee_id=member.id,
        status=WorkStatus.DONE,
    )

    summary = build_member_summary(sprint, member, [holiday], [log], [done])

    assert summary.working_days == 10
    assert summary.holiday_days == 2
    assert summary.available_hours == 64
    assert summary.hours_worked == 12
    assert summary.story_points_completed == 5
    assert summary.utilization_percent == 18.8
