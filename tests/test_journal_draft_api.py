from uuid import UUID, uuid4

from fastapi.testclient import TestClient

from app.main import app
from app.store import store
from tests.test_backlog import workspace


def note(text="Private thought", pending=None, updated=1_800_000_000_000):
    return {
        "text": text,
        "day": "2026-10-25",
        "shared": False,
        "revision": f"draft-{uuid4()}",
        "updatedAt": updated,
        "pending": pending,
    }


def test_journal_draft_is_private_versioned_and_deletable():
    client = TestClient(app)
    headers, project, _ = workspace(client)
    path = f"/projects/{project['id']}/work-entry-draft"
    saved = note()
    assert client.put(path, headers=headers, json=saved).status_code == 200
    assert client.get(path, headers=headers).json() == saved
    second = client.post(
        "/auth/signup",
        json={"name": "Grace", "email": "grace@example.com", "password": "long enough pass"},
    ).json()
    outsider = {"Authorization": f"Bearer {second['access_token']}"}
    assert client.get(path, headers=outsider).status_code == 404
    older = {**note(updated=saved["updatedAt"] - 1), "text": "Stale"}
    assert client.put(path, headers=headers, json=older).status_code == 409
    assert client.delete(path, headers=headers, params={"revision": "stale"}).status_code == 409
    response = client.delete(path, headers=headers, params={"revision": saved["revision"]})
    assert response.status_code == 204


def test_pending_journal_draft_requires_explicit_settlement():
    client = TestClient(app)
    headers, project, _ = workspace(client)
    path = f"/projects/{project['id']}/work-entry-draft"
    pending_note = {"text": "Possibly saved", "day": "2026-10-25", "shared": True}
    saved = note(text="Possibly saved", pending=pending_note)
    assert client.put(path, headers=headers, json=saved).status_code == 200
    editable = note(updated=saved["updatedAt"] + 1)
    assert client.put(path, headers=headers, json=editable).status_code == 409
    settled = client.put(
        path,
        headers=headers,
        json={**editable, "settled_revision": saved["revision"]},
    )
    assert settled.status_code == 200


def test_journal_batch_exact_retry_returns_original_entries():
    client = TestClient(app)
    headers, project, _ = workspace(client)
    path = f"/projects/{project['id']}/work-entries"
    operation = str(uuid4())
    request_headers = {**headers, "X-Operation-ID": operation}
    body = [{"day": "2026-10-25", "text": "Finished recovery", "shared": False}]
    first = client.post(path, headers=request_headers, json=body)
    repeated = client.post(path, headers=request_headers, json=body)
    changed = client.post(
        path,
        headers=request_headers,
        json=[{"day": "2026-10-25", "text": "Different", "shared": False}],
    )
    assert first.status_code == repeated.status_code == 201
    assert first.json() == repeated.json()
    assert changed.status_code == 409
    # The list defaults to the last 30 days; ask from the entry's day so the
    # fixed date keeps passing as the calendar moves on.
    assert len(client.get(f"{path}?since=2026-10-25", headers=headers).json()) == 1


def test_journal_draft_write_rechecks_membership_inside_its_transaction(monkeypatch):
    client = TestClient(app)
    headers, project, owner_id = workspace(client)
    project_id = UUID(project["id"])
    original_atomic = store.atomic
    revoked = False

    def revoke_then_run(callback):
        nonlocal revoked
        if not revoked:
            revoked = True
            current = store.get_project(project_id)
            current.member_ids.remove(UUID(owner_id))
            store.save_project(current)
        return original_atomic(callback)

    monkeypatch.setattr(store, "atomic", revoke_then_run)
    response = client.put(
        f"/projects/{project_id}/work-entry-draft", headers=headers, json=note()
    )

    assert response.status_code == 404
    assert (
        client.get(f"/projects/{project_id}/work-entry-draft", headers=headers).status_code
        == 404
    )


def test_journal_entry_delete_rechecks_membership_inside_its_transaction(monkeypatch):
    client = TestClient(app)
    headers, project, owner_id = workspace(client)
    project_id = UUID(project["id"])
    response = client.post(
        f"/projects/{project_id}/work-entries",
        headers=headers,
        json=[{"day": "2026-10-25", "text": "Keep if access is revoked"}],
    )
    entry = response.json()[0]
    original_atomic = store.atomic
    revoked = False

    def revoke_then_run(callback):
        nonlocal revoked
        if not revoked:
            revoked = True
            current = store.get_project(project_id)
            current.member_ids.remove(UUID(owner_id))
            store.save_project(current)
        return original_atomic(callback)

    monkeypatch.setattr(store, "atomic", revoke_then_run)
    deleted = client.delete(
        f"/projects/{project_id}/work-entries/{entry['id']}", headers=headers
    )

    assert deleted.status_code == 404
    assert store.get_work_entry(UUID(entry["id"])) is not None
