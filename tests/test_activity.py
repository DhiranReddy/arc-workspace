from uuid import UUID, uuid4

from fastapi.testclient import TestClient

from app.auth import create_access_token
from app.main import app
from app.routers import auth
from app.store import store
from tests.test_review import team


def test_memory_mode_does_not_pretend_to_have_durable_database_history():
    actor = uuid4()
    store.add_user({"id": str(actor), "email": "ada@example.com", "name": "Ada"})
    headers = {"Authorization": f"Bearer {create_access_token(actor)}"}
    response = TestClient(app).get("/auth/me/activity", headers=headers)
    assert response.json() == {"items": [], "next_cursor": None, "durable": False}
    assert response.headers["cache-control"] == "no-store"
    assert response.headers["x-request-id"]


def test_project_activity_supports_bounded_pages_and_total_count():
    client = TestClient(app)
    project, ada, _, _ = team(client)
    base = f"/projects/{project['id']}"
    for index in range(5):
        assert (
            client.post(
                f"{base}/issues",
                headers=ada,
                json={"title": f"Activity story {index}"},
            ).status_code
            == 201
        )

    page = client.get(f"{base}/activity", headers=ada, params={"limit": 2, "offset": 2})

    assert page.status_code == 200
    assert int(page.headers["x-total-count"]) >= 5
    assert len(page.json()) == 2


def test_project_activity_pagination_reaches_rows_beyond_the_default_page():
    client = TestClient(app)
    project, ada, _, _ = team(client)
    project_id = UUID(project["id"])
    actor = {"id": project["owner_id"], "name": "Ada"}
    before = store.get_project_activity_page(project_id, 0, 100)[1]
    for index in range(35):
        store.record(project_id, actor, f"Older activity {index}")

    page = client.get(
        f"/projects/{project_id}/activity",
        headers=ada,
        params={"limit": 5, "offset": 30},
    )

    assert page.status_code == 200
    assert int(page.headers["x-total-count"]) == before + 35
    assert len(page.json()) == 5


def test_appearance_is_scoped_exported_and_rejects_a_forged_owner():
    client = TestClient(app)
    actor, other = uuid4(), uuid4()
    for person in (actor, other):
        store.add_user({"id": str(person), "email": f"{person}@example.com", "name": "Ada"})
    headers = {"Authorization": f"Bearer {create_access_token(actor)}"}
    response = client.put("/auth/me/appearance", headers=headers, json={"theme": "dark"})
    assert response.json()["user_id"] == str(actor)
    assert client.get("/auth/me/workspace", headers=headers).json()["appearance"]["theme"] == "dark"
    assert (
        client.get("/auth/me/export", headers=headers).json()["workspace"]["ui_preferences"][0][
            "theme"
        ]
        == "dark"
    )
    assert store.workspace_records("ui_preferences", user_id=other) == []
    assert (
        client.put(
            "/auth/me/appearance", headers=headers, json={"theme": "dark", "user_id": str(other)}
        ).status_code
        == 422
    )
    assert (
        client.put("/auth/me/appearance", headers=headers, json={"theme": "invalid"}).status_code
        == 422
    )


def test_atomic_user_writes_do_not_resurrect_deleted_or_reset_accounts():
    import pytest
    from fastapi import HTTPException

    from app.models import UserUpdate

    actor = uuid4()
    initial = {"id": str(actor), "email": "ada@example.com", "name": "Ada", "token_version": "1"}
    store.add_user(initial)
    # Independent reads behave like the SQL repository, not live dict aliases.
    read = store.get_user(actor)
    read["name"] = "Unsaved"
    assert store.get_user(actor)["name"] == "Ada"
    store.add_user({**initial, "token_version": "2", "password_hash": "new-hash"})
    with pytest.raises(HTTPException) as error:
        auth.update_me(UserUpdate(email_notifications=False), user=initial)
    assert error.value.status_code == 401
    assert store.get_user(actor)["token_version"] == "2"
    assert store.get_user(actor)["password_hash"] == "new-hash"
    store.delete_user(actor)
    with pytest.raises(HTTPException):
        auth.update_me(UserUpdate(email_notifications=False), user=initial)
    assert store.get_user(actor) is None
