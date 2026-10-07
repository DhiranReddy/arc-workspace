"""A timer on a story: paused, resumed, stopped into a work log that counts."""

from datetime import UTC, date, datetime, timedelta
from unittest.mock import patch
from uuid import UUID

import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.models import Issue, WorkLog, WorkStatus
from app.planner import hours_per_point
from app.store import store
from tests.test_review import team
from tests.test_sprint_lifecycle import make_issue, make_sprint


def at(moment):
    """Pretend it is `moment` inside the timer's own clock."""
    return patch("app.routers.timers.datetime", wraps=datetime, now=lambda tz=None: moment)


def test_a_timer_runs_pauses_and_logs_its_time_against_the_story() -> None:
    client = TestClient(app)
    project, ada, *_ = team(client)
    base = f"/projects/{project['id']}"
    today = date.today()
    sprint = make_sprint(
        client,
        ada,
        project,
        "S1",
        (today - timedelta(days=2)).isoformat(),
        (today + timedelta(days=9)).isoformat(),
    )
    story = make_issue(client, ada, project, sprint, "Refunds", 3)
    start = datetime(2026, 9, 26, 9, 0, tzinfo=UTC)

    with at(start):
        client.post(f"{base}/timer", headers=ada, json={"issue_id": story["id"]})
    with at(start + timedelta(minutes=45)):
        paused = client.post(f"{base}/timer/pause", headers=ada).json()
    with at(start + timedelta(hours=3)):  # a long lunch: not work
        still = client.get(f"{base}/timer", headers=ada).json()
        client.post(f"{base}/timer/resume", headers=ada)
    with at(start + timedelta(hours=3, minutes=45)):
        stopped = client.post(f"{base}/timer/stop", headers=ada).json()

    assert paused["running"] is False and paused["elapsed_seconds"] == 45 * 60
    assert still["elapsed_seconds"] == 45 * 60
    assert stopped["logged_hours"] == 1.5
    [log] = client.get(f"{base}/work-logs", headers=ada).json()
    assert (log["hours_worked"], log["issue_id"], log["story_points"]) == (1.5, story["id"], 0)
    assert client.get(f"{base}/timer", headers=ada).json() is None


def test_starting_another_stops_the_first_and_backlog_work_cannot_be_timed() -> None:
    client = TestClient(app)
    project, ada, *_ = team(client)
    base = f"/projects/{project['id']}"
    today = date.today()
    sprint = make_sprint(
        client,
        ada,
        project,
        "S1",
        (today - timedelta(days=2)).isoformat(),
        (today + timedelta(days=9)).isoformat(),
    )
    first = make_issue(client, ada, project, sprint, "First", 3)
    second = make_issue(client, ada, project, sprint, "Second", 3)
    waiting = client.post(f"{base}/issues", headers=ada, json={"title": "Backlog"}).json()
    start = datetime(2026, 9, 26, 9, 0, tzinfo=UTC)

    with at(start):
        client.post(f"{base}/timer", headers=ada, json={"issue_id": first["id"]})
    with at(start + timedelta(minutes=30)):
        now = client.post(f"{base}/timer", headers=ada, json={"issue_id": second["id"]}).json()
    refused = client.post(f"{base}/timer", headers=ada, json={"issue_id": waiting["id"]})

    assert now["label"].endswith("Second") and now["elapsed_seconds"] == 0
    [log] = client.get(f"{base}/work-logs", headers=ada).json()
    assert (log["issue_id"], log["hours_worked"]) == (first["id"], 0.5)
    assert refused.status_code == 409


def test_timed_hours_count_toward_a_points_cost_once_the_story_is_done() -> None:
    sprint, member, project = UUID(int=1), UUID(int=2), UUID(int=3)
    done = Issue(project_id=project, title="Done", story_points=4, status=WorkStatus.DONE)
    open_ = Issue(project_id=project, title="Open", story_points=8)
    logs = [
        WorkLog(sprint_id=sprint, member_id=member, title="typed", story_points=2, hours_worked=10),
        WorkLog(sprint_id=sprint, member_id=member, title="t", hours_worked=6, issue_id=done.id),
        WorkLog(sprint_id=sprint, member_id=member, title="t", hours_worked=6, issue_id=done.id),
        WorkLog(sprint_id=sprint, member_id=member, title="t", hours_worked=50, issue_id=open_.id),
    ]

    # 10h for 2 points typed in, plus 12h timed on a finished 4-point story.
    assert hours_per_point(logs, [done, open_]) == round(22 / 6, 2)
    assert hours_per_point(logs) == 5.0  # no stories given: timed hours are left out


@pytest.mark.parametrize("carry", [False, True])
def test_closing_settles_each_person_before_carrying_the_story(carry):
    client = TestClient(app)
    project, ada, grace, grace_id = team(client)
    base = f"/projects/{project['id']}"
    sprint = make_sprint(client, ada, project, "S1", "2026-09-07", "2026-09-18")
    next_sprint = make_sprint(client, ada, project, "S2", "2026-09-21", "2026-10-02")
    story = make_issue(client, ada, project, sprint, "Unfinished", 3)
    start = datetime(2026, 9, 7, 9, tzinfo=UTC)
    with at(start):
        for who in (ada, grace):
            assert (
                client.post(
                    f"{base}/timer", headers=who, json={"issue_id": story["id"]}
                ).status_code
                == 200
            )
    with at(start + timedelta(minutes=30)):
        client.post(f"{base}/timer/pause", headers=grace)
    with at(start + timedelta(hours=1)):
        closed = client.post(
            f"{base}/sprints/{sprint['id']}/close",
            headers=ada,
            json={"carry_over_to": next_sprint["id"]} if carry else {},
        )
    assert closed.status_code == 200
    logs = client.get(f"{base}/work-logs", headers=ada).json()
    assert {log["member_id"]: log["hours_worked"] for log in logs} == {
        project["owner_id"]: 1,
        str(grace_id): 0.5,
    }
    assert all(log["sprint_id"] == sprint["id"] for log in logs)
    assert client.get(f"/issues/{story['id']}", headers=ada).json()["sprint_id"] == (
        next_sprint["id"] if carry else None
    )
    for who in (ada, grace):
        assert client.get(f"{base}/timer", headers=who).json() is None


@pytest.mark.parametrize("operation", ["move", "delete", "close_done"])
def test_story_lifecycle_settles_time_before_changing_its_record(operation):
    client = TestClient(app)
    project, ada, *_ = team(client)
    base = f"/projects/{project['id']}"
    sprint = make_sprint(client, ada, project, "S1", "2026-09-07", "2026-09-18")
    story = make_issue(client, ada, project, sprint, "Timed", 3)
    start = datetime(2026, 9, 7, 9, tzinfo=UTC)
    with at(start):
        client.post(f"{base}/timer", headers=ada, json={"issue_id": story["id"]})
    with at(start + timedelta(hours=1)):
        if operation == "move":
            response = client.patch(
                f"{base}/issues/{story['id']}", headers=ada, json={"sprint_id": None}
            )
        elif operation == "delete":
            response = client.delete(f"{base}/issues/{story['id']}", headers=ada)
        else:
            client.patch(f"{base}/issues/{story['id']}", headers=ada, json={"status": "done"})
            response = client.post(f"{base}/sprints/{sprint['id']}/close", headers=ada, json={})
    assert response.is_success
    [log] = client.get(f"{base}/work-logs", headers=ada).json()
    assert (log["sprint_id"], log["hours_worked"]) == (sprint["id"], 1)
    assert client.get(f"{base}/timer", headers=ada).json() is None


def test_failed_log_write_keeps_timer_and_prevents_sprint_closure():
    client = TestClient(app, raise_server_exceptions=False)
    project, ada, *_ = team(client)
    base = f"/projects/{project['id']}"
    sprint = make_sprint(client, ada, project, "S1", "2026-09-07", "2026-09-18")
    story = make_issue(client, ada, project, sprint, "Timed", 3)
    start = datetime(2026, 9, 7, 9, tzinfo=UTC)
    with at(start):
        client.post(f"{base}/timer", headers=ada, json={"issue_id": story["id"]})
    with (
        at(start + timedelta(hours=1)),
        patch.object(store, "add_work_log", side_effect=RuntimeError("write failed")),
    ):
        assert (
            client.post(f"{base}/sprints/{sprint['id']}/close", headers=ada, json={}).status_code
            == 500
        )
    assert not store.get_sprint(UUID(sprint["id"])).closed_at
    assert store.get_issue(UUID(story["id"])).sprint_id == UUID(sprint["id"])
    assert store.get_timer(UUID(project["owner_id"])).banked == 3600
    with at(start + timedelta(hours=2)):
        assert (
            client.post(f"{base}/sprints/{sprint['id']}/close", headers=ada, json={}).status_code
            == 200
        )
    [log] = client.get(f"{base}/work-logs", headers=ada).json()
    assert log["hours_worked"] == 1  # retry time is not recorded as work


def test_retry_after_log_saved_but_timer_cleanup_failed_does_not_double_hours():
    client = TestClient(app, raise_server_exceptions=False)
    project, ada, *_ = team(client)
    base = f"/projects/{project['id']}"
    sprint = make_sprint(client, ada, project, "S1", "2026-09-07", "2026-09-18")
    story = make_issue(client, ada, project, sprint, "Timed", 3)
    start = datetime(2026, 9, 7, 9, tzinfo=UTC)
    with at(start):
        client.post(f"{base}/timer", headers=ada, json={"issue_id": story["id"]})
    with (
        at(start + timedelta(hours=1)),
        patch.object(store, "delete_timer", side_effect=RuntimeError("cleanup failed")),
    ):
        assert client.post(f"{base}/timer/stop", headers=ada).status_code == 500
    with at(start + timedelta(hours=2)):
        assert client.post(f"{base}/timer/resume", headers=ada).status_code == 409
        stopped = client.post(f"{base}/timer/stop", headers=ada)
    assert stopped.status_code == 200
    assert stopped.json()["logged_hours"] == 1
    assert len(client.get(f"{base}/work-logs", headers=ada).json()) == 1
    assert client.get(f"{base}/timer", headers=ada).json() is None
