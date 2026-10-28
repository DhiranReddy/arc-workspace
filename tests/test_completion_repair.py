from uuid import UUID

from fastapi.testclient import TestClient

from app.main import app
from app.store import store
from tests.test_sprint_lifecycle import make_issue, make_sprint, workspace


def legacy_story(client, headers, project):
    sprint = make_sprint(client, headers, project, "Legacy", "2026-09-07", "2026-09-18")
    created = make_issue(client, headers, project, sprint, "Old completed work", 5, "done")
    issue = store.get_issue(UUID(created["id"]))
    issue.completed_on = None
    store.save_issue(issue)
    return sprint, issue


def test_lead_reviews_and_repairs_a_legacy_completion_date():
    client = TestClient(app)
    headers, project = workspace(client)
    sprint, issue = legacy_story(client, headers, project)
    base = f"/projects/{project['id']}/completion-gaps"

    [gap] = client.get(base, headers=headers).json()
    assert gap["issue_id"] == str(issue.id)
    assert gap["suggested_on"] == sprint["end_date"]
    outside = client.post(
        f"{base}/{issue.id}",
        headers=headers,
        json={"completed_on": "2026-09-19", "expected_version": issue.version},
    )
    assert outside.status_code == 422
    repaired = client.post(
        f"{base}/{issue.id}",
        headers=headers,
        json={"completed_on": "2026-09-16", "expected_version": issue.version},
    )
    assert repaired.status_code == 200
    assert repaired.json()["completed_on"] == "2026-09-16"
    assert client.get(base, headers=headers).json() == []


def test_completion_repair_rejects_stale_or_already_dated_changes():
    client = TestClient(app)
    headers, project = workspace(client)
    _, issue = legacy_story(client, headers, project)
    path = f"/projects/{project['id']}/completion-gaps/{issue.id}"
    body = {"completed_on": "2026-09-15", "expected_version": issue.version - 1}
    assert client.post(path, headers=headers, json=body).status_code == 409
    body["expected_version"] = issue.version
    assert client.post(path, headers=headers, json=body).status_code == 200
    assert client.post(path, headers=headers, json=body).status_code == 200
    changed = {**body, "completed_on": "2026-09-16"}
    assert client.post(path, headers=headers, json=changed).status_code == 409
