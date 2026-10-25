"""Images pasted into stories: kept, served as images, and nothing else accepted."""

from fastapi.testclient import TestClient

from app.main import app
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
