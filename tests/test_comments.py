"""Discussion on a story: who can say what, and what outlives whom."""

from uuid import UUID, uuid4

from fastapi.testclient import TestClient

from app.main import app
from app.store import store
from tests.test_account import erase
from tests.test_review import team
from tests.test_sprint_lifecycle import PASSWORD, make_issue, make_sprint


def story(client):
    project, ada, grace, grace_id = team(client)
    sprint = make_sprint(client, ada, project, "Sprint 5", "2026-09-14", "2026-09-25")
    issue = make_issue(client, ada, project, sprint, "Refund webhooks", 5)
    path = f"/projects/{project['id']}/issues/{issue['id']}/comments"
    return project, ada, grace, grace_id, issue, path


def test_the_team_talks_on_a_story_and_reads_it_back_in_order() -> None:
    client = TestClient(app)
    project, ada, grace, _, issue, path = story(client)

    first = client.post(path, headers=grace, json={"text": "  Which provider version?  "})
    client.post(path, headers=ada, json={"text": "v2 -- v1 is gone in March."})

    assert first.status_code == 201
    assert first.json()["text"] == "Which provider version?"
    assert first.json()["author_name"] == "Grace"
    thread = client.get(path, headers=ada).json()
    assert [(c["author_name"], c["text"]) for c in thread] == [
        ("Grace", "Which provider version?"),
        ("Ada", "v2 -- v1 is gone in March."),
    ]
    feed = [
        item["message"]
        for item in client.get(f"/projects/{project['id']}/activity", headers=ada).json()
    ]
    title = issue["title"]
    assert feed[:2] == [f"Ada commented on {title}", f"Grace commented on {title}"]


def test_a_blank_comment_is_refused() -> None:
    client = TestClient(app)
    _, ada, _, _, _, path = story(client)

    assert client.post(path, headers=ada, json={"text": "   "}).status_code == 422
    assert client.post(path, headers=ada, json={"text": "x" * 4001}).status_code == 422
    assert client.get(path, headers=ada).json() == []


def test_an_exact_comment_retry_never_posts_or_notifies_twice() -> None:
    client = TestClient(app)
    project, ada, _, _, _, path = story(client)
    operation = str(uuid4())
    body = {"text": "Retry this safely", "operation_id": operation}

    first = client.post(path, headers=ada, json=body)
    repeated = client.post(path, headers=ada, json=body)
    changed = client.post(path, headers=ada, json={**body, "text": "Different"})

    assert first.status_code == repeated.status_code == 201
    assert first.json()["id"] == repeated.json()["id"] == operation
    assert changed.status_code == 409
    assert len(client.get(path, headers=ada).json()) == 1
    activity = client.get(f"/projects/{project['id']}/activity", headers=ada).json()
    assert len([row for row in activity if "commented on" in row["message"]]) == 1


def test_only_whoever_wrote_a_comment_can_take_it_back_not_even_the_lead() -> None:
    client = TestClient(app)
    _, ada, grace, _, _, path = story(client)
    said = client.post(path, headers=grace, json={"text": "Mine"}).json()

    assert client.delete(f"{path}/{said['id']}", headers=ada).status_code == 403
    assert client.delete(f"{path}/{said['id']}", headers=grace).status_code == 204
    assert client.get(path, headers=ada).json() == []


def test_nobody_outside_the_project_reads_or_writes_it() -> None:
    client = TestClient(app)
    *_, path = story(client)
    signup = client.post(
        "/auth/signup",
        json={
            "name": "Eve",
            "email": "eve@elsewhere.com",
            "password": PASSWORD,
        },
    ).json()
    eve = {"Authorization": f"Bearer {signup['access_token']}"}

    assert client.get(path, headers=eve).status_code == 404
    assert client.post(path, headers=eve, json={"text": "hi"}).status_code == 404


def test_comment_write_rechecks_membership_inside_its_transaction(monkeypatch) -> None:
    client = TestClient(app)
    project, _, grace, grace_id, _, path = story(client)
    original_atomic = store.atomic
    revoked = False

    def revoke_then_run(callback):
        nonlocal revoked
        if not revoked:
            revoked = True
            current = store.get_project(UUID(project["id"]))
            current.member_ids.remove(UUID(grace_id))
            store.save_project(current)
        return original_atomic(callback)

    monkeypatch.setattr(store, "atomic", revoke_then_run)
    response = client.post(path, headers=grace, json={"text": "Should not persist"})

    assert response.status_code == 404
    assert store.get_project_comments(UUID(project["id"])) == []


def test_story_edit_rechecks_membership_inside_its_conditional_save(monkeypatch) -> None:
    client = TestClient(app)
    project, _, grace, grace_id, issue, _ = story(client)
    original_atomic = store.atomic
    revoked = False

    def revoke_then_run(callback):
        nonlocal revoked
        if not revoked:
            revoked = True
            current = store.get_project(UUID(project["id"]))
            current.member_ids.remove(UUID(grace_id))
            store.save_project(current)
        return original_atomic(callback)

    monkeypatch.setattr(store, "atomic", revoke_then_run)
    response = client.patch(
        f"/projects/{project['id']}/issues/{issue['id']}",
        headers=grace,
        json={"title": "Should not persist", "expected_version": issue["version"]},
    )

    assert response.status_code == 404
    assert store.get_issue(UUID(issue["id"])).title == issue["title"]


def test_story_create_rechecks_membership_inside_its_transaction(monkeypatch) -> None:
    client = TestClient(app)
    project, _, grace, grace_id, _, _ = story(client)
    original_atomic = store.atomic
    revoked = False

    def revoke_then_run(callback):
        nonlocal revoked
        if not revoked:
            revoked = True
            current = store.get_project(UUID(project["id"]))
            current.member_ids.remove(UUID(grace_id))
            store.save_project(current)
        return original_atomic(callback)

    monkeypatch.setattr(store, "atomic", revoke_then_run)
    response = client.post(
        f"/projects/{project['id']}/issues",
        headers=grace,
        json={"title": "Should not be created"},
    )

    assert response.status_code == 404
    assert all(
        issue.title != "Should not be created"
        for issue in store.get_project_issues_by_id(UUID(project["id"]))
    )


def test_story_delete_rechecks_membership_inside_its_transaction(monkeypatch) -> None:
    client = TestClient(app)
    project, _, grace, grace_id, issue, _ = story(client)
    original_atomic = store.atomic
    revoked = False

    def revoke_then_run(callback):
        nonlocal revoked
        if not revoked:
            revoked = True
            current = store.get_project(UUID(project["id"]))
            current.member_ids.remove(UUID(grace_id))
            store.save_project(current)
        return original_atomic(callback)

    monkeypatch.setattr(store, "atomic", revoke_then_run)
    response = client.delete(
        f"/projects/{project['id']}/issues/{issue['id']}", headers=grace
    )

    assert response.status_code == 404
    assert store.get_issue(UUID(issue["id"])) is not None


def test_work_log_rechecks_membership_and_sprint_inside_its_transaction(monkeypatch) -> None:
    client = TestClient(app)
    project, _, grace, grace_id, issue, _ = story(client)
    original_atomic = store.atomic
    revoked = False

    def revoke_then_run(callback):
        nonlocal revoked
        if not revoked:
            revoked = True
            current = store.get_project(UUID(project["id"]))
            current.member_ids.remove(UUID(grace_id))
            store.save_project(current)
        return original_atomic(callback)

    monkeypatch.setattr(store, "atomic", revoke_then_run)
    response = client.post(
        f"/projects/{project['id']}/work-logs",
        headers=grace,
        json={
            "sprint_id": issue["sprint_id"],
            "member_id": grace_id,
            "title": "Should not be logged",
            "hours_worked": 1,
        },
    )

    assert response.status_code == 404
    assert store.get_sprint_work_logs(UUID(issue["sprint_id"])) == []


def test_deleting_a_story_takes_its_discussion_with_it() -> None:
    client = TestClient(app)
    project, ada, _, _, issue, path = story(client)
    client.post(path, headers=ada, json={"text": "Soon gone"})
    project_id = UUID(project["id"])
    assert len(store.get_project_comments(project_id)) == 1

    client.delete(f"/projects/{project['id']}/issues/{issue['id']}", headers=ada)

    assert store.get_project_comments(project_id) == []


def test_a_departed_persons_words_stay_and_their_name_goes() -> None:
    client = TestClient(app)
    project, ada, grace, grace_id, _, path = story(client)
    client.post(path, headers=grace, json={"text": "Use the v2 endpoint."})

    exported = client.get("/auth/me/export", headers=grace).json()
    assert [c["text"] for c in exported["projects"][0]["comments"]] == ["Use the v2 endpoint."]

    assert erase(client, grace).status_code == 204
    [kept] = client.get(path, headers=ada).json()
    assert kept["text"] == "Use the v2 endpoint."
    assert kept["author_id"] is None
    assert kept["author_name"] == "A former member"
