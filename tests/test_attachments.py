"""Images pasted into stories: kept, served as images, and nothing else accepted."""

from concurrent.futures import ThreadPoolExecutor
from uuid import UUID, uuid4

from fastapi.testclient import TestClient

from app import images
from app.main import app
from app.routers import attachments
from app.store import store
from tests.image_fixtures import raster
from tests.test_review import team

PNG = raster()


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


def test_a_member_of_another_project_cannot_retrieve_its_attachment() -> None:
    client = TestClient(app)
    project_a, member_a, *_ = team(client)
    other = client.post(
        "/auth/signup",
        json={
            "name": "Lin",
            "email": f"lin-{uuid4()}@elsewhere.com",
            "password": "correct horse battery staple",
        },
    ).json()
    member_b = {"Authorization": f"Bearer {other['access_token']}"}
    project_b = client.post(
        "/projects", headers=member_b, json={"name": "B", "key": f"B{uuid4().hex[:5]}"}
    ).json()
    saved = client.post(f"/projects/{project_b['id']}/attachments", headers=member_b, content=PNG)

    assert saved.status_code == 201
    assert client.get(saved.json()["url"], headers=member_b).status_code == 200
    denied = client.get(saved.json()["url"], headers=member_a)
    assert denied.status_code == 404
    assert denied.json()["detail"] == "Project not found"


def test_project_attachment_storage_has_an_atomic_quota(monkeypatch) -> None:
    client = TestClient(app)
    project, ada, *_ = team(client)
    path = f"/projects/{project['id']}/attachments"
    monkeypatch.setattr(attachments, "MAX_PROJECT_BYTES", len(PNG))

    first = client.post(path, headers=ada, content=PNG)
    over = client.post(path, headers=ada, content=raster(color="blue"))

    assert first.status_code == 201
    assert over.status_code == 413
    assert "storage limit" in over.json()["detail"]


def test_exact_retry_reuses_the_attachment_even_when_quota_is_full(monkeypatch):
    client = TestClient(app)
    project, ada, *_ = team(client)
    path = f"/projects/{project['id']}/attachments"
    monkeypatch.setattr(attachments, "MAX_PROJECT_BYTES", len(PNG))
    first = client.post(path, headers=ada, content=PNG)
    again = client.post(path, headers=ada, content=PNG)
    assert first.status_code == again.status_code == 201
    assert first.json() == again.json()
    assert len(store.get_project_attachments(UUID(project["id"]))) == 1


def test_identical_images_from_different_uploaders_are_not_reused():
    client = TestClient(app)
    project, ada, grace, *_ = team(client)
    path = f"/projects/{project['id']}/attachments"
    first = client.post(path, headers=ada, content=PNG)
    other = client.post(path, headers=grace, content=PNG)
    assert first.status_code == other.status_code == 201
    assert first.json()["id"] != other.json()["id"]


def test_concurrent_exact_uploads_create_one_attachment():
    client = TestClient(app)
    project, ada, *_ = team(client)
    path = f"/projects/{project['id']}/attachments"
    with ThreadPoolExecutor(max_workers=2) as pool:
        responses = list(pool.map(lambda _: client.post(path, headers=ada, content=PNG), range(2)))
    assert all(response.status_code == 201 for response in responses)
    assert responses[0].json() == responses[1].json()
    assert len(store.get_project_attachments(UUID(project["id"]))) == 1


def test_same_upload_in_another_project_has_its_own_attachment():
    client = TestClient(app)
    project, ada, *_ = team(client)
    other = client.post(
        "/projects", headers=ada, json={"name": "Other team", "key": "OTHER"}
    ).json()
    first = client.post(f"/projects/{project['id']}/attachments", headers=ada, content=PNG)
    second = client.post(f"/projects/{other['id']}/attachments", headers=ada, content=PNG)
    assert first.status_code == second.status_code == 201
    assert first.json()["id"] != second.json()["id"]


def test_invalid_image_data_never_reaches_storage():
    client = TestClient(app)
    project, ada, *_ = team(client)
    path = f"/projects/{project['id']}/attachments"
    for data in (b"\x89PNG\r\n\x1a\n" + b"\0" * 32, PNG[:-12], PNG + b"<script>bad</script>"):
        assert client.post(path, headers=ada, content=data).status_code == 422
    assert store.get_project_attachments(UUID(project["id"])) == []


def test_busy_validation_returns_retryable_error_without_saving(monkeypatch):
    import threading

    client = TestClient(app)
    project, ada, *_ = team(client)
    slots = threading.BoundedSemaphore(1)
    monkeypatch.setattr(images, "_decoders", slots)
    slots.acquire()
    path = f"/projects/{project['id']}/attachments"
    try:
        assert client.post(path, headers=ada, content=PNG).status_code == 503
        assert store.get_project_attachments(UUID(project["id"])) == []
    finally:
        slots.release()
    assert client.post(path, headers=ada, content=PNG).status_code == 201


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
    response = client.post(f"/projects/{project['id']}/attachments", headers=ada, content=PNG)

    assert response.status_code == 404
    assert store.get_project_attachments(project_id) == []


def test_token_revocation_is_rechecked_after_the_upload_body_arrives(monkeypatch) -> None:
    client = TestClient(app)
    project, ada, *_ = team(client)
    # Read the current account through the fixture's stable project owner ID,
    # without decoding or depending on the token's internal representation.
    owner_id = UUID(project["owner_id"])
    original_atomic = store.atomic
    revoked = False

    def revoke_then_apply(callback):
        nonlocal revoked
        if not revoked:
            revoked = True
            current = store.get_user(owner_id)
            current["token_version"] = str(int(current.get("token_version", "1")) + 1)
            store.add_user(current)
        return original_atomic(callback)

    monkeypatch.setattr(store, "atomic", revoke_then_apply)
    response = client.post(f"/projects/{project['id']}/attachments", headers=ada, content=PNG)

    assert response.status_code == 401
    assert store.get_project_attachments(UUID(project["id"])) == []
