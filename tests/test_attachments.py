"""Images pasted into stories: kept, served as images, and nothing else accepted."""

from uuid import UUID

from fastapi.testclient import TestClient

from app.main import app
from app.routers import attachments
from app.store import store
from tests.test_review import team

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 32


def test_an_image_is_kept_and_served_as_what_its_bytes_say() -> None:
    client = TestClient(app)
    project, ada, *_ = team(client)

    saved = client.post(
        f"/projects/{project['id']}/attachments",
        headers={**ada, "Content-Type": "image/gif"},
        content=PNG,
    )
    shown = client.get(saved.json()["url"], headers=ada)

    assert saved.status_code == 201
    assert shown.content == PNG
    assert shown.headers["content-type"] == "image/png"  # its bytes, not its label
    assert shown.headers["x-content-type-options"] == "nosniff"
    assert "sandbox" in shown.headers["content-security-policy"]
    assert shown.headers["cache-control"] == "private, no-store"


def test_only_images_from_the_team_up_to_a_size() -> None:
    client = TestClient(app)
    project, ada, *_ = team(client)
    path = f"/projects/{project['id']}/attachments"
    outsider = client.post(
        "/auth/signup",
        json={
            "name": "Eve",
            "email": "eve@elsewhere.com",
            "password": "correct horse battery",
        },
    ).json()

    svg = client.post(path, headers=ada, content=b'<svg onload="alert(1)"/>')
    huge = client.post(path, headers=ada, content=PNG + b"\x00" * (5 * 1024 * 1024))
    theirs = client.post(
        path, headers={"Authorization": f"Bearer {outsider['access_token']}"}, content=PNG
    )

    assert svg.status_code == 415
    assert huge.status_code == 413
    assert theirs.status_code == 404
    saved = client.post(path, headers=ada, content=PNG).json()
    assert client.get(saved["url"]).status_code == 401
    assert (
        client.get(
            saved["url"], headers={"Authorization": f"Bearer {outsider['access_token']}"}
        ).status_code
        == 404
    )
    missing = client.get("/attachments/00000000-0000-0000-0000-000000000000", headers=ada)
    assert missing.status_code == 404


def test_project_attachment_storage_has_an_atomic_quota(monkeypatch) -> None:
    client = TestClient(app)
    project, ada, *_ = team(client)
    path = f"/projects/{project['id']}/attachments"
    monkeypatch.setattr(attachments, "MAX_PROJECT_BYTES", len(PNG))

    first = client.post(path, headers=ada, content=PNG)
    over = client.post(path, headers=ada, content=PNG)

    assert first.status_code == 201
    assert over.status_code == 413
    assert "storage limit" in over.json()["detail"]


def test_membership_is_rechecked_after_the_upload_body_arrives(monkeypatch) -> None:
    client = TestClient(app)
    project, ada, *_ = team(client)
    original_atomic = store.atomic
    project_id = UUID(project["id"])

    def revoke_then_apply(callback):
        current = store.get_project(project_id)
        current.member_ids.remove(current.owner_id)
        store.save_project(current)
        return original_atomic(callback)

    monkeypatch.setattr(store, "atomic", revoke_then_apply)
    response = client.post(
        f"/projects/{project['id']}/attachments", headers=ada, content=PNG
    )

    assert response.status_code == 404
    assert store.get_project_attachments(project_id) == []
