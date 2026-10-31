"""A teammate's title and photo: what the top bar, the roster and the standup show."""

import base64
from uuid import UUID

import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.store import store
from tests.image_fixtures import raster
from tests.test_review import team

PHOTO = "data:image/png;base64," + base64.b64encode(raster()).decode()


def test_a_person_sets_their_own_photo_and_a_lead_sets_titles() -> None:
    client = TestClient(app)
    project, ada, grace, grace_id = team(client)
    ada_id = client.get("/auth/me", headers=ada).json()["id"]
    base = f"/projects/{project['id']}/members"

    mine = client.patch(f"{base}/{grace_id}", headers=grace, json={"avatar": PHOTO})
    titled = client.patch(f"{base}/{grace_id}", headers=ada, json={"title": "Senior Engineer"})
    others_photo = client.patch(f"{base}/{ada_id}", headers=grace, json={"avatar": PHOTO})
    others_title = client.patch(f"{base}/{ada_id}", headers=grace, json={"title": "Intern"})

    assert mine.status_code == 200 and mine.json()["avatar"] == PHOTO
    assert titled.json()["title"] == "Senior Engineer"
    assert others_photo.status_code == others_title.status_code == 403
    listed = {m["id"]: m for m in client.get(base, headers=ada).json()}
    assert (listed[grace_id]["title"], listed[grace_id]["avatar"]) == ("Senior Engineer", PHOTO)


def test_only_a_picture_is_taken_as_a_photo() -> None:
    client = TestClient(app)
    project, _, grace, grace_id = team(client)
    path = f"/projects/{project['id']}/members/{grace_id}"

    for bad in (
        "javascript:alert(1)",
        "data:image/svg+xml;base64,PHN2Zz4=",
        "data:text/html,hi",
        "data:image/png;base64,iVBORw0KGgo=",
        PHOTO.replace("image/png", "image/jpeg"),
    ):
        assert client.patch(path, headers=grace, json={"avatar": bad}).status_code == 422
    assert client.patch(path, headers=grace, json={"avatar": ""}).json()["avatar"] == ""


@pytest.mark.parametrize(
    "field,value",
    [
        ("skills", "Postgres"),
        ("capacity_hours_per_day", 4),
        ("github_login", "other-handle"),
    ],
)
def test_only_self_or_project_lead_can_edit_planning_profile_fields(field, value):
    client = TestClient(app)
    project, ada, grace, grace_id = team(client)
    owner = project["owner_id"]
    base = f"/projects/{project['id']}/members"
    before = store.get_member(UUID(owner)).model_dump()
    denied = client.patch(f"{base}/{owner}", headers=grace, json={field: value})
    assert denied.status_code == 403
    assert store.get_member(UUID(owner)).model_dump() == before
    assert client.patch(f"{base}/{grace_id}", headers=grace, json={field: value}).status_code == 200
    assert client.patch(f"{base}/{grace_id}", headers=ada, json={field: value}).status_code == 200


@pytest.mark.parametrize(
    "field", ["skills", "capacity_hours_per_day", "github_login", "title", "avatar"]
)
def test_explicit_null_profile_values_are_rejected_without_mutation(field):
    client = TestClient(app)
    project, _, grace, grace_id = team(client)
    before = store.get_member(UUID(grace_id)).model_dump()
    response = client.patch(
        f"/projects/{project['id']}/members/{grace_id}", headers=grace, json={field: None}
    )
    assert response.status_code == 422
    assert store.get_member(UUID(grace_id)).model_dump() == before


@pytest.mark.parametrize(
    "change,expected",
    [
        ("actor_removed", 404),
        ("target_removed", 404),
        ("demoted", 403),
        ("account_revoked", 401),
        ("account_deleted", 401),
    ],
)
def test_profile_mutation_rechecks_authority_after_waiting(monkeypatch, change, expected):
    client = TestClient(app)
    project, ada, grace, grace_id = team(client)
    project_id, actor_id, target_id = UUID(project["id"]), UUID(grace_id), UUID(project["owner_id"])
    current = store.get_project(project_id)
    current.lead_ids.append(actor_id)
    store.save_project(current)
    before = store.get_member(target_id).model_dump()
    original = store.atomic

    def changed_then_apply(callback):
        current = store.get_project(project_id)
        if change == "actor_removed":
            current.member_ids.remove(actor_id)
        elif change == "target_removed":
            current.member_ids.remove(target_id)
        elif change == "demoted":
            current.lead_ids.remove(actor_id)
        elif change == "account_revoked":
            user = store.get_user(actor_id)
            store.add_user({**user, "token_version": "99"})
        elif change == "account_deleted":
            store.users.pop(actor_id)
        store.save_project(current)
        return original(callback)

    monkeypatch.setattr(store, "atomic", changed_then_apply)
    response = client.patch(
        f"/projects/{project_id}/members/{target_id}",
        headers=grace,
        json={"skills": "Unauthorized override"},
    )
    assert response.status_code == expected
    assert store.get_member(target_id).model_dump() == before


def test_profile_update_merges_into_fresh_member_record(monkeypatch):
    client = TestClient(app)
    project, _, grace, grace_id = team(client)
    member_id = UUID(grace_id)
    original = store.atomic

    def changed_then_apply(callback):
        current = store.get_member(member_id)
        store.add_member(current.model_copy(update={"skills": "Concurrent skill edit"}))
        return original(callback)

    monkeypatch.setattr(store, "atomic", changed_then_apply)
    response = client.patch(
        f"/projects/{project['id']}/members/{grace_id}", headers=grace, json={"title": "Engineer"}
    )
    assert response.status_code == 200
    assert response.json()["skills"] == "Concurrent skill edit"
    assert response.json()["title"] == "Engineer"
