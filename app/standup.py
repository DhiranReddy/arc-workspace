"""The daily standup, assembled from what the board and the logs already know.

Answers the three questions a standup asks -- what moved, what is moving, what
is in the way -- per person, from stored facts rather than from anybody typing
an update. Nothing here calls a model: the value is that it is true.
"""

from datetime import date, datetime

from .dependencies_graph import unfinished_blockers
from .insights import sprint_weekdays
from .models import (
    BlockedItem,
    Issue,
    Member,
    PersonStandup,
    Sprint,
    SprintStandup,
    WorkEntry,
    WorkLog,
    WorkStatus,
)


def previous_working_day(today: date, sprint: Sprint) -> date:
    """What "since yesterday" means on a Monday.

    Reporting one calendar day back over a weekend would show an empty standup
    every Monday, so it reaches to the last working day inside the sprint.
    """
    earlier = [day for day in sprint_weekdays(sprint) if day < today]
    return earlier[-1] if earlier else sprint.start_date


def build_standup(
    sprint: Sprint,
    members: list[Member],
    issues: list[Issue],
    work_logs: list[WorkLog],
    project_issues: list[Issue],
    today: date,
    since: date | None = None,
    journal: list[WorkEntry] = (),
) -> SprintStandup:
    """One reading of where the team is, as of `today`.

    `project_issues` is every story in the project, because a blocker may live
    in the backlog or another sprint and still be what someone is waiting on.

    `journal` is what people wrote down. Only entries they chose to share are
    read, so a private line never reaches the team through the standup.
    """
    since = since or previous_working_day(today, sprint)
    by_id = {issue.id: issue for issue in project_issues}

    def logged_since(member_id) -> float:
        return round(
            sum(
                log.hours_worked
                for log in work_logs
                if log.member_id == member_id and since <= _as_date(log.logged_at) <= today
            ),
            1,
        )

    people = []
    for member in members:
        mine = [issue for issue in issues if issue.assignee_id == member.id]
        finished = [
            issue.title
            for issue in mine
            if issue.status is WorkStatus.DONE
            and issue.completed_on
            and since <= issue.completed_on <= today
        ]
        in_flight = [issue.title for issue in mine if issue.status is WorkStatus.IN_PROGRESS]
        blocked = [
            BlockedItem(title=issue.title, waiting_on=[b.title for b in waiting])
            for issue in mine
            if issue.status is not WorkStatus.DONE
            and (waiting := unfinished_blockers(issue, by_id))
        ]
        hours = logged_since(member.id)
        noted = [
            entry.text
            for entry in sorted(journal, key=lambda entry: (entry.day, entry.created_at))
            if entry.member_id == member.id and entry.shared and since <= entry.day <= today
        ]
        people.append(
            PersonStandup(
                member_id=member.id,
                member_name=member.name,
                finished=finished,
                in_flight=in_flight,
                blocked=blocked,
                hours_logged=hours,
                noted=noted,
                # Someone who wrote down what they did has not been quiet, even
                # if none of it was a story on the board.
                quiet=not finished and not in_flight and hours == 0 and not noted,
            )
        )

    # A closed sprint has no days left, whatever its planned end date says.
    remaining = [] if sprint.closed_at else [d for d in sprint_weekdays(sprint) if d >= today]
    return SprintStandup(
        sprint_id=sprint.id,
        since=since,
        days_left=len(remaining),
        # The work on the board, not the commitment: a 40-point commitment
        # with one 3-point story has 3 points left, not 40.
        points_left=sum(
            issue.story_points for issue in issues if issue.status is not WorkStatus.DONE
        ),
        people=people,
        ownerless_in_flight=[
            issue.title
            for issue in issues
            if issue.status is WorkStatus.IN_PROGRESS and not issue.assignee_id
        ],
    )


def _as_date(value: datetime | date) -> date:
    return value.date() if isinstance(value, datetime) else value
