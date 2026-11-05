"""Closed delivery records must survive every public mutation path unchanged."""

from uuid import UUID

import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.store import store
from tests.test_integrations import merged_pull, signed
from tests.test_sprint_lifecycle import make_issue, make_sprint, workspace


def read_story(client, headers, path):
    return client.get(f"/issues/{path.rsplit('/', 1)[-1]}", headers=headers).json()


def closed_workspace(client):
    headers, project = workspace(client)
    sprint = make_sprint(client, headers, project, "Archived", "2026-09-07", "2026-09-18")
    story = make_issue(client, headers, project, sprint, "Delivered", 3, "done")
    base = f"/projects/{project['id']}"
    assert client.post(
        f"{base}/sprints/{sprint['id']}/close", headers=headers, json={}
    ).status_code == 200
    path = f"{base}/issues/{story['id']}"
    return headers, project, sprint, path, read_story(client, headers, path)


@pytest.mark.parametrize("changes", [
    {"title": "Rewritten"},
    {"description": "Rewritten scope"},
    {"story_points": 13},
    {"status": "todo"},
    {"column": "in_progress"},
    {"labels": ["changed"]},
    {"checklist": [{"text": "New criterion", "done": False}]},
    {"sprint_id": None},
])
def test_closed_story_changes_are_refused_without_changing_history(changes):
    client = TestClient(app)
    headers, project, _, path, before = closed_workspace(client)
    history_path = f"/projects/{project['id']}/history"
    history = client.get(history_path, headers=headers).json()

    response = client.patch(
        path, headers=headers, json={**changes, "expected_version": before["version"]}
    )

    assert response.status_code == 409
    assert read_story(client, headers, path) == before
    assert client.get(history_path, headers=headers).json() == history


def test_closed_sprint_refuses_new_stories_work_logs_and_plans():
    client = TestClient(app)
    headers, project, sprint, _, _ = closed_workspace(client)
    base = f"/projects/{project['id']}"
    backlog = client.post(f"{base}/issues", headers=headers, json={"title": "Next"}).json()
    before = client.get(f"{base}/activity", headers=headers).json()

    assert client.post(
        f"{base}/issues", headers=headers,
        json={"title": "Late work", "sprint_id": sprint["id"]},
    ).status_code == 409
    assert client.post(
        f"{base}/work-logs", headers=headers,
        json={"sprint_id": sprint["id"], "member_id": project["owner_id"],
              "title": "Late hours", "hours_worked": 2},
    ).status_code == 409
    assert client.post(
        f"{base}/sprints/{sprint['id']}/plan", headers=headers
    ).status_code == 409
    assert client.post(
        f"{base}/sprints/{sprint['id']}/plan/apply", headers=headers,
        json=[{"issue_id": backlog["id"], "assignee_id": project["owner_id"],
               "story_points": 5}],
    ).status_code == 409

    assert read_story(client, headers, f"{base}/issues/{backlog['id']}") == backlog
    assert client.get(f"{base}/work-logs", headers=headers).json() == []
    assert client.get(f"{base}/activity", headers=headers).json() == before


def test_issue_ids_cannot_cross_project_boundaries_on_direct_read_routes():
    client = TestClient(app)
    owner, project = workspace(client)
    issue = client.post(
        f"/projects/{project['id']}/issues", headers=owner, json={"title": "Private story"}
    ).json()
    outsider = client.post(
        "/auth/signup",
        json={
            "name": "Eve",
            "email": "eve@example.com",
            "password": "correct horse battery staple",
        },
    ).json()
    stranger = {"Authorization": f"Bearer {outsider['access_token']}"}
    other = client.post(
        "/projects", headers=stranger, json={"name": "Other", "key": "OTHER"}
    ).json()

    assert client.get(f"/issues/{issue['id']}", headers=stranger).status_code == 404
    assert client.get(
        f"/projects/{other['id']}/issues/{issue['id']}/comments", headers=stranger
    ).status_code == 404
    assert client.get(
        f"/projects/{other['id']}/issues/{issue['id']}/comment-draft", headers=stranger
    ).status_code == 404
    assert client.get(f"/issues/{issue['id']}", headers=owner).json()["title"] == "Private story"
    comment = client.post(
        f"/projects/{project['id']}/issues/{issue['id']}/comments",
        headers=owner,
        json={"text": "Owned by the original project"},
    ).json()
    foreign_story_path = f"/projects/{other['id']}/issues/{issue['id']}"
    assert (
        client.post(
            f"{foreign_story_path}/comments", headers=stranger, json={"text": "No"}
        ).status_code
        == 404
    )
    assert client.delete(
        f"{foreign_story_path}/comments/{comment['id']}", headers=stranger
    ).status_code == 404
    assert client.put(
        f"{foreign_story_path}/comment-draft",
        headers=stranger,
        json={"text": "Foreign draft", "revision": "r1", "updatedAt": 1},
    ).status_code == 404
    assert client.get(
        f"/projects/{project['id']}/issues/{issue['id']}/comments", headers=owner
    ).json()[0]["text"] == "Owned by the original project"


def test_holiday_create_rechecks_live_project_membership(monkeypatch):
    client = TestClient(app)
    headers, project = workspace(client)
    project_id = UUID(project["id"])
    original_atomic = store.atomic
    revoked = False

    def revoke_then_run(callback):
        nonlocal revoked
        if not revoked:
            revoked = True
            current = store.get_project(project_id)
            current.member_ids.remove(current.owner_id)
            store.save_project(current)
        return original_atomic(callback)

    monkeypatch.setattr(store, "atomic", revoke_then_run)
    response = client.post(
        f"/projects/{project_id}/holidays",
        headers=headers,
        json={"member_id": None, "start_date": "2026-11-10", "end_date": "2026-11-10"},
    )

    assert response.status_code == 404
    assert store.get_project_holidays(store.get_project(project_id)) == []


def test_holiday_delete_rechecks_live_project_membership(monkeypatch):
    client = TestClient(app)
    headers, project = workspace(client)
    project_id = UUID(project["id"])
    holiday = client.post(
        f"/projects/{project_id}/holidays",
        headers=headers,
        json={"member_id": None, "start_date": "2026-11-10", "end_date": "2026-11-10"},
    ).json()
    original_atomic = store.atomic
    revoked = False

    def revoke_then_run(callback):
        nonlocal revoked
        if not revoked:
            revoked = True
            current = store.get_project(project_id)
            current.member_ids.remove(current.owner_id)
            store.save_project(current)
        return original_atomic(callback)

    monkeypatch.setattr(store, "atomic", revoke_then_run)
    response = client.delete(f"/projects/{project_id}/holidays/{holiday['id']}", headers=headers)

    assert response.status_code == 404
    assert store.get_holiday(UUID(holiday["id"])) is not None


def test_closed_stories_still_allow_reading_and_discussion():
    client = TestClient(app)
    headers, project, sprint, path, before = closed_workspace(client)
    response = client.post(f"{path}/comments", headers=headers, json={"text": "Retro context"})
    assert response.status_code == 201
    assert client.get(f"{path}/comments", headers=headers).json()[0]["text"] == "Retro context"
    assert read_story(client, headers, path) == before
    assert client.get(
        f"/projects/{project['id']}/sprints/{sprint['id']}/summary", headers=headers
    ).status_code == 200


def test_delayed_github_event_skips_archived_story_but_updates_open_work():
    client = TestClient(app)
    headers, project, _, path, before = closed_workspace(client)
    base = f"/projects/{project['id']}"
    open_sprint = make_sprint(client, headers, project, "Next", "2026-09-21", "2026-10-02")
    open_story = make_issue(client, headers, project, open_sprint, "New work", 5)
    secret = client.post(f"{base}/integrations/github", headers=headers).json()["secret"]
    payload = merged_pull(title=f"ATL-{before['number']} and ATL-{open_story['number']}")
    payload["pull_request"].update({
        "html_url": "https://github.com/acme/app/pull/9", "number": 9,
    })

    assert signed(client, project["id"], secret, payload).status_code == 204
    assert read_story(client, headers, path) == before
    updated = read_story(client, headers, f"{base}/issues/{open_story['id']}")
    assert updated["status"] == "done"
    assert updated["pull_requests"][0]["state"] == "merged"
