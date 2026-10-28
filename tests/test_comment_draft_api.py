from uuid import uuid4

from fastapi.testclient import TestClient

from app.main import app
from tests.test_comments import story


def draft(text="Keep this", pending=None, updated=1_800_000_000_000):
    return {
        "text": text,
        "revision": f"comment-{uuid4()}",
        "updatedAt": updated,
        "pending": pending,
    }


def test_comment_draft_sync_is_private_versioned_and_deletable():
    client = TestClient(app)
    _, ada, grace, _, _, comments = story(client)
    path = comments.removesuffix("/comments") + "/comment-draft"
    saved = draft()

    assert client.put(path, headers=ada, json=saved).status_code == 200
    assert client.get(path, headers=ada).json() == saved
    assert client.get(path, headers=grace).json() is None
    older = {**draft(updated=saved["updatedAt"] - 1), "text": "Old"}
    assert client.put(path, headers=ada, json=older).status_code == 409
    assert client.delete(path, headers=ada, params={"revision": "stale"}).status_code == 409
    response = client.delete(path, headers=ada, params={"revision": saved["revision"]})
    assert response.status_code == 204


def test_pending_comment_draft_requires_settlement_and_cannot_follow_posted_operation():
    client = TestClient(app)
    _, ada, _, _, _, comments = story(client)
    path = comments.removesuffix("/comments") + "/comment-draft"
    operation = str(uuid4())
    pending = {"id": operation, "text": "Possibly sent"}
    saved = draft(text="Possibly sent", pending=pending)
    assert client.put(path, headers=ada, json=saved).status_code == 200
    editable = draft(updated=saved["updatedAt"] + 1)
    assert client.put(path, headers=ada, json=editable).status_code == 409
    assert (
        client.put(path, headers=ada, json={**editable, "settled_operation": operation}).status_code
        == 200
    )

    posted_operation = str(uuid4())
    posted = client.post(
        comments,
        headers=ada,
        json={"text": "Already there", "operation_id": posted_operation},
    )
    assert posted.status_code == 201
    too_late = draft(pending={"id": posted_operation, "text": "Already there"})
    assert client.put(path, headers=ada, json=too_late).status_code == 409
