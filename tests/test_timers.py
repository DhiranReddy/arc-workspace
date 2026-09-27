"""A timer on a story: paused, resumed, stopped into a work log that counts."""

from datetime import UTC, date, datetime, timedelta
from unittest.mock import patch
from uuid import UUID

from fastapi.testclient import TestClient

from app.main import app
from app.models import Issue, WorkLog, WorkStatus
from app.planner import hours_per_point
from tests.test_review import team
from tests.test_sprint_lifecycle import make_issue, make_sprint


def at(moment):
    """Pretend it is `moment` inside the timer's own clock."""
    return patch('app.routers.timers.datetime', wraps=datetime, now=lambda tz=None: moment)


def test_a_timer_runs_pauses_and_logs_its_time_against_the_story() -> None:
    client = TestClient(app)
    project, ada, *_ = team(client)
    base = f"/projects/{project['id']}"
    today = date.today()
    sprint = make_sprint(client, ada, project, 'S1', (today - timedelta(days=2)).isoformat(),
                         (today + timedelta(days=9)).isoformat())
    story = make_issue(client, ada, project, sprint, 'Refunds', 3)
    start = datetime(2026, 9, 26, 9, 0, tzinfo=UTC)

    with at(start):
        client.post(f'{base}/timer', headers=ada, json={'issue_id': story['id']})
    with at(start + timedelta(minutes=45)):
        paused = client.post(f'{base}/timer/pause', headers=ada).json()
    with at(start + timedelta(hours=3)):  # a long lunch: not work
        still = client.get(f'{base}/timer', headers=ada).json()
        client.post(f'{base}/timer/resume', headers=ada)
    with at(start + timedelta(hours=3, minutes=45)):
        stopped = client.post(f'{base}/timer/stop', headers=ada).json()

    assert paused['running'] is False and paused['elapsed_seconds'] == 45 * 60
    assert still['elapsed_seconds'] == 45 * 60
    assert stopped['logged_hours'] == 1.5
    [log] = client.get(f'{base}/work-logs', headers=ada).json()
    assert (log['hours_worked'], log['issue_id'], log['story_points']) == (1.5, story['id'], 0)
    assert client.get(f'{base}/timer', headers=ada).json() is None


def test_starting_another_stops_the_first_and_backlog_work_cannot_be_timed() -> None:
    client = TestClient(app)
    project, ada, *_ = team(client)
    base = f"/projects/{project['id']}"
    today = date.today()
    sprint = make_sprint(client, ada, project, 'S1', (today - timedelta(days=2)).isoformat(),
                         (today + timedelta(days=9)).isoformat())
    first = make_issue(client, ada, project, sprint, 'First', 3)
    second = make_issue(client, ada, project, sprint, 'Second', 3)
    waiting = client.post(f'{base}/issues', headers=ada, json={'title': 'Backlog'}).json()
    start = datetime(2026, 9, 26, 9, 0, tzinfo=UTC)

    with at(start):
        client.post(f'{base}/timer', headers=ada, json={'issue_id': first['id']})
    with at(start + timedelta(minutes=30)):
        now = client.post(f'{base}/timer', headers=ada, json={'issue_id': second['id']}).json()
    refused = client.post(f'{base}/timer', headers=ada, json={'issue_id': waiting['id']})

    assert now['label'].endswith('Second') and now['elapsed_seconds'] == 0
    [log] = client.get(f'{base}/work-logs', headers=ada).json()
    assert (log['issue_id'], log['hours_worked']) == (first['id'], 0.5)
    assert refused.status_code == 409


def test_timed_hours_count_toward_a_points_cost_once_the_story_is_done() -> None:
    sprint, member, project = UUID(int=1), UUID(int=2), UUID(int=3)
    done = Issue(project_id=project, title='Done', story_points=4, status=WorkStatus.DONE)
    open_ = Issue(project_id=project, title='Open', story_points=8)
    logs = [
        WorkLog(sprint_id=sprint, member_id=member, title='typed', story_points=2, hours_worked=10),
        WorkLog(sprint_id=sprint, member_id=member, title='t', hours_worked=6, issue_id=done.id),
        WorkLog(sprint_id=sprint, member_id=member, title='t', hours_worked=6, issue_id=done.id),
        WorkLog(sprint_id=sprint, member_id=member, title='t', hours_worked=50, issue_id=open_.id),
    ]

    # 10h for 2 points typed in, plus 12h timed on a finished 4-point story.
    assert hours_per_point(logs, [done, open_]) == round(22 / 6, 2)
    assert hours_per_point(logs) == 5.0  # no stories given: timed hours are left out
