from uuid import uuid4

from fastapi.testclient import TestClient

from app.main import app

PASSWORD = "correct horse battery staple"


def setup():
    client = TestClient(app)
    signup = client.post(
        "/auth/signup", json={"name": "Ada", "email": "ada@example.com", "password": PASSWORD}
    ).json()
    headers = {"Authorization": f"Bearer {signup['access_token']}"}
    project = client.post(
        "/projects", headers=headers, json={"name": "Atlas", "key": "ATL"}
    ).json()
    return client, headers, project


def record(kind, entity, operation=None):
    base = {
        "kind": kind,
        "entityId": str(entity),
        "title": "Refunds",
        "version": 1,
        "revision": str(uuid4()),
        "updatedAt": 1_800_000_000_000,
        "error": "",
        "request": operation,
    }
    if kind == "split":
        base.update(
            parts=[{"title": "Part", "description": "", "story_points": 1, "acceptance": []}],
            keepOriginal=False,
        )
    else:
        base.update(
            fields={
                "title": "Refunds",
                "description": "",
                "story_points": "3",
                "issue_type": "bug",
                "acceptance": "",
            },
            source="github",
            url="https://example.com/report",
        )
    return base


def test_review_drafts_persist_privately_and_use_revision_checked_deletion():
    client, headers, project = setup()
    entity = uuid4()
    path = f"/projects/{project['id']}/review-drafts/triage/{entity}"
    draft = record("triage", entity)
    assert client.put(path, headers=headers, json={"record": draft}).status_code == 200
    assert client.get(f"/projects/{project['id']}/review-drafts", headers=headers).json() == [draft]
    assert client.delete(path, headers=headers, params={"revision": "stale"}).status_code == 409
    response = client.delete(path, headers=headers, params={"revision": draft["revision"]})
    assert response.status_code == 204
    assert client.get(f"/projects/{project['id']}/review-drafts", headers=headers).json() == []


def test_pending_review_cannot_be_replaced_without_matching_settlement():
    client, headers, project = setup()
    entity, operation = uuid4(), uuid4()
    path = f"/projects/{project['id']}/review-drafts/split/{entity}"
    pending = record("split", entity, {"operation_id": str(operation)})
    assert client.put(path, headers=headers, json={"record": pending}).status_code == 200
    editable = record("split", entity)
    assert client.put(path, headers=headers, json={"record": editable}).status_code == 409
    response = client.put(
        path,
        headers=headers,
        json={"record": editable, "settled_operation": str(operation)},
    )
    assert response.status_code == 200


def test_older_device_cannot_overwrite_newer_review():
    client, headers, project = setup()
    entity = uuid4()
    path = f"/projects/{project['id']}/review-drafts/triage/{entity}"
    newer = record("triage", entity)
    older = {**record("triage", entity), "updatedAt": newer["updatedAt"] - 1}
    assert client.put(path, headers=headers, json={"record": newer}).status_code == 200
    assert client.put(path, headers=headers, json={"record": older}).status_code == 409
    saved = client.get(f"/projects/{project['id']}/review-drafts", headers=headers).json()
    assert saved == [newer]


def test_review_drafts_reject_credentials_and_cross_project_access():
    client, headers, project = setup()
    entity = uuid4()
    draft = record("triage", entity)
    draft["fields"]["password"] = "never"
    path = f"/projects/{project['id']}/review-drafts/triage/{entity}"
    assert client.put(path, headers=headers, json={"record": draft}).status_code == 422
    assert client.get(f"/projects/{uuid4()}/review-drafts", headers=headers).status_code == 404
