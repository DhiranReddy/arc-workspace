"""Closing a sprint, and what happens to work that did not finish."""

from concurrent.futures import ThreadPoolExecutor
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.store import store

PASSWORD = "correct horse battery staple"


def workspace(client: TestClient) -> tuple[dict, dict]:
    signup = client.post(
        "/auth/signup",
        json={"name": "Ada", "email": "ada@example.com", "password": PASSWORD},
    ).json()
    headers = {"Authorization": f"Bearer {signup['access_token']}"}
    project = client.post("/projects", headers=headers, json={"name": "A", "key": "ATL"}).json()
    return headers, project


def make_sprint(client, headers, project, name, start, end, points=20) -> dict:
    return client.post(
        f"/projects/{project['id']}/sprints",
        headers=headers,
        json={
            "name": name,
            "start_date": start,
            "end_date": end,
            "committed_story_points": points,
        },
    ).json()


def make_issue(client, headers, project, sprint, title, points, status="todo") -> dict:
    issue = client.post(
        f"/projects/{project['id']}/issues",
        headers=headers,
        json={"sprint_id": sprint["id"], "title": title, "story_points": points},
    ).json()
    if status != "todo":
        client.patch(
            f"/projects/{project['id']}/issues/{issue['id']}",
            headers=headers,
            json={"status": status},
        )
    return issue


def test_closing_carries_unfinished_work_into_the_next_sprint() -> None:
    client = TestClient(app)
    headers, project = workspace(client)
    first = make_sprint(client, headers, project, "Sprint 1", "2026-09-07", "2026-09-18")
    second = make_sprint(client, headers, project, "Sprint 2", "2026-09-21", "2026-10-02")
    make_issue(client, headers, project, first, "Shipped", 8, "done")
    make_issue(client, headers, project, first, "Half done", 5, "in_progress")
    make_issue(client, headers, project, first, "Not started", 3)

    report = client.post(
        f"/projects/{project['id']}/sprints/{first['id']}/close",
        headers=headers,
        json={"carry_over_to": second["id"]},
    )

    assert report.status_code == 200
    body = report.json()
    assert body["delivered_story_points"] == 8
    assert body["carried_story_points"] == 8
    assert sorted(body["carried_titles"]) == ["Half done", "Not started"]
    assert body["carried_to"] == "Sprint 2"
    assert body["sprint"]["closed_at"] is not None

    # The finished story stays put; the rest moved.
    remaining = client.get(
        f"/projects/{project['id']}/sprints/{first['id']}/issues", headers=headers
    ).json()
    moved = client.get(
        f"/projects/{project['id']}/sprints/{second['id']}/issues", headers=headers
    ).json()
    assert [issue["title"] for issue in remaining] == ["Shipped"]
    assert sorted(issue["title"] for issue in moved) == ["Half done", "Not started"]


def test_sprint_create_retry_returns_the_committed_sprint_once() -> None:
    client = TestClient(app)
    headers, project = workspace(client)
    operation_id = str(uuid4())
    body = {
        "name": "Sprint with a safe retry",
        "goal": "Deliver the reviewed work",
        "start_date": "2026-09-07",
        "end_date": "2026-09-18",
        "committed_story_points": 20,
        "operation_id": operation_id,
    }

    first = client.post(f"/projects/{project['id']}/sprints", headers=headers, json=body)
    retry = client.post(f"/projects/{project['id']}/sprints", headers=headers, json=body)

    assert first.status_code == retry.status_code == 201
    assert retry.json() == first.json()
    assert len(store.get_project_sprints(UUID(project["id"]))) == 1
    assert (
        sum(
            "started Sprint with a safe retry" in item.message for item in store.activities.values()
        )
        == 1
    )
    receipt = store.get_mutation(UUID(operation_id))
    assert receipt is not None and receipt.sprint.id == UUID(first.json()["id"])

    changed = {**body, "name": "Different sprint"}
    conflict = client.post(f"/projects/{project['id']}/sprints", headers=headers, json=changed)
    assert conflict.status_code == 409
    assert len(store.get_project_sprints(UUID(project["id"]))) == 1


def test_sprint_close_retry_returns_the_original_report_once() -> None:
    client = TestClient(app)
    headers, project = workspace(client)
    sprint = make_sprint(client, headers, project, "Sprint 1", "2026-09-07", "2026-09-18")
    next_sprint = make_sprint(client, headers, project, "Sprint 2", "2026-09-21", "2026-10-02")
    story = make_issue(client, headers, project, sprint, "Carry me once", 5)
    operation_id = str(uuid4())
    body = {"carry_over_to": next_sprint["id"], "operation_id": operation_id}
    url = f"/projects/{project['id']}/sprints/{sprint['id']}/close"

    first = client.post(url, headers=headers, json=body)
    retry = client.post(url, headers=headers, json=body)

    assert first.status_code == retry.status_code == 200
    assert retry.json() == first.json()
    assert store.get_issue(UUID(story["id"])).sprint_id == UUID(next_sprint["id"])
    assert sum("closed Sprint 1" in item.message for item in store.activities.values()) == 1
    receipt = store.get_mutation(UUID(operation_id))
    assert receipt is not None and receipt.sprint_close.sprint.id == UUID(sprint["id"])

    changed = {**body, "carry_over_to": None}
    conflict = client.post(url, headers=headers, json=changed)
    assert conflict.status_code == 409


def test_closing_without_a_target_returns_the_work_to_the_backlog() -> None:
    """Unfinished work must not be left inside a closed sprint, where nobody looks."""
    client = TestClient(app)
    headers, project = workspace(client)
    sprint = make_sprint(client, headers, project, "Sprint 1", "2026-09-07", "2026-09-18")
    make_issue(client, headers, project, sprint, "Finished", 3, "done")
    make_issue(client, headers, project, sprint, "Unfinished", 5)

    body = client.post(
        f"/projects/{project['id']}/sprints/{sprint['id']}/close", headers=headers, json={}
    ).json()

    assert body["carried_story_points"] == 5
    assert body["carried_to"] == "the backlog"
    # The finished story stays as the record of what the sprint delivered.
    assert [
        i["title"]
        for i in client.get(
            f"/projects/{project['id']}/sprints/{sprint['id']}/issues", headers=headers
        ).json()
    ] == ["Finished"]
    # And the rest is waiting to be scheduled again.
    assert [
        i["title"] for i in client.get(f"/projects/{project['id']}/backlog", headers=headers).json()
    ] == ["Unfinished"]
    # The closed sprint still remembers it had two stories, not one: its
    # history and ledger count what it handed on.
    history = client.get(f"/projects/{project['id']}/history", headers=headers).json()
    row = next(r for r in history["sprints"] if r["sprint_id"] == sprint["id"])
    assert (row["stories"], row["done_stories"]) == (2, 1)
    ledger = client.get(
        f"/projects/{project['id']}/sprints/{sprint['id']}/issues?include_carried=true",
        headers=headers,
    ).json()
    assert sorted(i["title"] for i in ledger) == ["Finished", "Unfinished"]


def test_a_sprint_closes_once_and_then_stops_changing() -> None:
    client = TestClient(app)
    headers, project = workspace(client)
    sprint = make_sprint(client, headers, project, "Sprint 1", "2026-09-07", "2026-09-18")
    client.post(f"/projects/{project['id']}/sprints/{sprint['id']}/close", headers=headers, json={})

    assert (
        client.post(
            f"/projects/{project['id']}/sprints/{sprint['id']}/close", headers=headers, json={}
        ).status_code
        == 409
    )
    assert (
        client.patch(
            f"/projects/{project['id']}/sprints/{sprint['id']}",
            headers=headers,
            json={"name": "Renamed"},
        ).status_code
        == 409
    )


def test_closed_sprint_capacity_is_frozen_when_member_settings_change() -> None:
    client = TestClient(app)
    headers, project = workspace(client)
    sprint = make_sprint(client, headers, project, "Sprint 1", "2026-09-07", "2026-09-18")
    member_id = project["member_ids"][0]
    base = f"/projects/{project['id']}/sprints/{sprint['id']}"

    report = client.post(base + "/close", headers=headers, json={})
    assert report.status_code == 200
    before = client.get(base + "/summary", headers=headers).json()["members"][0]
    assert report.json()["sprint"]["closed_capacity"][0]["available_hours"] == 80

    changed = client.patch(
        f"/projects/{project['id']}/members/{member_id}",
        headers=headers,
        json={"capacity_hours_per_day": 1},
    )
    assert changed.status_code == 200
    after = client.get(base + "/summary", headers=headers).json()["members"][0]
    assert after["available_hours"] == before["available_hours"] == 80
    assert after["working_days"] == before["working_days"] == 10


def test_work_cannot_be_carried_into_itself_or_a_closed_sprint() -> None:
    client = TestClient(app)
    headers, project = workspace(client)
    first = make_sprint(client, headers, project, "Sprint 1", "2026-09-07", "2026-09-18")
    old = make_sprint(client, headers, project, "Sprint 0", "2026-08-24", "2026-09-04")
    client.post(f"/projects/{project['id']}/sprints/{old['id']}/close", headers=headers, json={})

    assert (
        client.post(
            f"/projects/{project['id']}/sprints/{first['id']}/close",
            headers=headers,
            json={"carry_over_to": first["id"]},
        ).status_code
        == 400
    )
    assert (
        client.post(
            f"/projects/{project['id']}/sprints/{first['id']}/close",
            headers=headers,
            json={"carry_over_to": old["id"]},
        ).status_code
        == 400
    )


def test_a_sprint_can_be_corrected_while_it_is_open() -> None:
    client = TestClient(app)
    headers, project = workspace(client)
    sprint = make_sprint(client, headers, project, "Sprint 1", "2026-09-07", "2026-09-18")

    updated = client.patch(
        f"/projects/{project['id']}/sprints/{sprint['id']}",
        headers=headers,
        json={"goal": "Ship the beta", "committed_story_points": 26, "end_date": "2026-09-25"},
    )

    assert updated.status_code == 200
    assert updated.json()["goal"] == "Ship the beta"
    assert updated.json()["committed_story_points"] == 26
    assert updated.json()["end_date"] == "2026-09-25"


def test_sprint_version_conflicts_preserve_latest_state_and_support_reviewed_retry():
    client = TestClient(app)
    headers, project = workspace(client)
    sprint = make_sprint(client, headers, project, "Sprint", "2026-09-07", "2026-09-18")
    path = f"/projects/{project['id']}/sprints/{sprint['id']}"
    assert sprint["version"] == 1
    first = client.patch(path, headers=headers, json={"goal": "New goal", "expected_version": 1})
    assert first.status_code == 200
    assert first.json()["version"] == 2
    stale = client.patch(path, headers=headers, json={"goal": "Stale goal", "expected_version": 1})
    assert stale.status_code == 409
    latest = client.get(path, headers=headers)
    assert latest.json()["goal"] == "New goal"
    assert latest.json()["version"] == 2
    reviewed = client.patch(
        path, headers=headers, json={"goal": "Reviewed goal", "expected_version": 2}
    )
    assert reviewed.status_code == 200
    assert reviewed.json()["version"] == 3
    assert "expected_version" not in reviewed.json()
    assert client.patch(path, headers=headers, json={"expected_version": 3}).json()["version"] == 3
    closed = client.post(path + "/close", headers=headers, json={})
    assert closed.json()["sprint"]["version"] == 4
    assert (
        client.patch(
            path, headers=headers, json={"goal": "Late", "expected_version": 4}
        ).status_code
        == 409
    )


def test_simultaneous_sprint_edits_have_one_version_winner():
    client = TestClient(app)
    headers, project = workspace(client)
    sprint = make_sprint(client, headers, project, "Sprint", "2026-09-07", "2026-09-18")
    path = f"/projects/{project['id']}/sprints/{sprint['id']}"
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(
            pool.map(
                lambda goal: client.patch(
                    path, headers=headers, json={"goal": goal, "expected_version": 1}
                ),
                ["First", "Second"],
            )
        )
    assert sorted(response.status_code for response in results) == [200, 409]
    winner = next(response.json() for response in results if response.status_code == 200)
    assert client.get(path, headers=headers).json() == winner


def test_sprint_read_is_project_scoped_and_old_records_default_to_version_one():
    from app.models import Sprint

    client = TestClient(app)
    headers, project = workspace(client)
    sprint = make_sprint(client, headers, project, "Sprint", "2026-09-07", "2026-09-18")
    legacy = dict(sprint)
    legacy.pop("version")
    assert Sprint.model_validate(legacy).version == 1
    other = client.post("/projects", headers=headers, json={"name": "Other", "key": "OTHER"}).json()
    assert (
        client.get(f"/projects/{other['id']}/sprints/{sprint['id']}", headers=headers).status_code
        == 404
    )
    assert client.get(f"/projects/{project['id']}/sprints/{sprint['id']}").status_code == 401


@pytest.mark.parametrize(
    "field", ["name", "goal", "start_date", "end_date", "committed_story_points"]
)
def test_sprint_null_edits_leave_stored_data_unchanged(field):
    client = TestClient(app)
    headers, project = workspace(client)
    sprint = make_sprint(client, headers, project, "Sprint", "2026-09-07", "2026-09-18")
    before = store.get_sprint(UUID(sprint["id"])).model_dump()
    response = client.patch(
        f"/projects/{project['id']}/sprints/{sprint['id']}", headers=headers, json={field: None}
    )
    assert response.status_code == 422
    assert store.get_sprint(UUID(sprint["id"])).model_dump() == before


def test_scoped_members_cannot_edit_or_close_sprints():
    from tests.test_review import team

    client = TestClient(app)
    project, ada, grace, _ = team(client)
    current = store.get_project(UUID(project["id"]))
    current.access_policy = 2
    store.save_project(current)
    sprint = make_sprint(client, ada, project, "Sprint", "2026-09-07", "2026-09-18")
    path = f"/projects/{project['id']}/sprints/{sprint['id']}"
    assert client.patch(path, headers=grace, json={"goal": "Override"}).status_code == 403
    assert client.post(path + "/close", headers=grace, json={}).status_code == 403
    assert client.delete(path, headers=grace).status_code == 403
    assert client.patch(path, headers=ada, json={"goal": "Reviewed goal"}).status_code == 200


def test_failed_sprint_closure_rolls_back_carried_work_and_closed_state(monkeypatch):
    client = TestClient(app, raise_server_exceptions=False)
    headers, project = workspace(client)
    first = make_sprint(client, headers, project, "First", "2026-09-07", "2026-09-18")
    second = make_sprint(client, headers, project, "Next", "2026-09-21", "2026-10-02")
    issue = make_issue(client, headers, project, first, "Unfinished", 3)
    before_issue = store.get_issue(UUID(issue["id"])).model_dump()
    before_sprint = store.get_sprint(UUID(first["id"])).model_dump()
    before_activity = [row.model_dump() for row in store.get_project_activity(UUID(project["id"]))]
    before_memories = [row.model_dump() for row in store.get_project_memories(UUID(project["id"]))]

    def fail(*args, **kwargs):
        raise RuntimeError("Synthetic memory-write failure")

    monkeypatch.setattr(store, "add_memories", fail)
    response = client.post(
        f"/projects/{project['id']}/sprints/{first['id']}/close",
        headers=headers,
        json={"carry_over_to": second["id"]},
    )
    assert response.status_code == 500
    assert store.get_sprint(UUID(first["id"])).model_dump() == before_sprint
    assert store.get_issue(UUID(issue["id"])).model_dump() == before_issue
    assert [
        row.model_dump() for row in store.get_project_activity(UUID(project["id"]))
    ] == before_activity
    assert [
        row.model_dump() for row in store.get_project_memories(UUID(project["id"]))
    ] == before_memories


@pytest.mark.parametrize("action", ["edit", "close"])
@pytest.mark.parametrize("change,expected", [("removed", 404), ("revoked", 401), ("closed", 409)])
def test_sprint_mutations_recheck_state_after_transaction_wait(
    monkeypatch, action, change, expected
):
    client = TestClient(app)
    headers, project = workspace(client)
    sprint = make_sprint(client, headers, project, "Sprint", "2026-09-07", "2026-09-18")
    project_id, sprint_id = UUID(project["id"]), UUID(sprint["id"])
    original = store.atomic

    def changed_then_apply(callback):
        if change == "removed":
            current = store.get_project(project_id)
            current.member_ids.remove(current.owner_id)
            store.save_project(current)
        elif change == "revoked":
            current = store.get_user(UUID(project["owner_id"]))
            store.add_user({**current, "token_version": "99"})
        else:
            from datetime import UTC, datetime

            current = store.get_sprint(sprint_id)
            store.save_sprint(current.model_copy(update={"closed_at": datetime.now(UTC)}))
        return original(callback)

    monkeypatch.setattr(store, "atomic", changed_then_apply)
    path = f"/projects/{project_id}/sprints/{sprint_id}"
    response = (
        client.patch(path, headers=headers, json={"goal": "Late edit"})
        if action == "edit"
        else client.post(path + "/close", headers=headers, json={})
    )
    assert response.status_code == expected
    assert store.get_sprint(sprint_id).goal != "Late edit"


def test_an_edit_that_breaks_the_dates_is_refused() -> None:
    client = TestClient(app)
    headers, project = workspace(client)
    sprint = make_sprint(client, headers, project, "Sprint 1", "2026-09-07", "2026-09-18")

    # Moving only the end date, so the clash is with the stored start date.
    assert (
        client.patch(
            f"/projects/{project['id']}/sprints/{sprint['id']}",
            headers=headers,
            json={"end_date": "2026-09-01"},
        ).status_code
        == 422
    )
    assert (
        client.patch(
            f"/projects/{project['id']}/sprints/{sprint['id']}",
            headers=headers,
            json={"end_date": "2030-01-01"},
        ).status_code
        == 422
    )
