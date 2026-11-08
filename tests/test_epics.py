"""Epics and labels: grouping stories, and what a story may be grouped under."""

from uuid import UUID

from fastapi.testclient import TestClient

from app.dependencies import project_today
from app.main import app
from app.store import store
from tests.test_review import team


def revoke_member_on_next_write(monkeypatch, project_id, member_id):
    original_atomic = store.atomic
    revoked = False

    def revoke_then_run(callback):
        nonlocal revoked
        if not revoked:
            revoked = True
            project = store.get_project(project_id)
            project.member_ids.remove(member_id)
            store.save_project(project)
        return original_atomic(callback)

    monkeypatch.setattr(store, "atomic", revoke_then_run)


def test_an_epic_shows_how_far_its_stories_have_got_and_outlives_nothing() -> None:
    client = TestClient(app)
    project, ada, grace, _ = team(client)
    base = f"/projects/{project['id']}"
    epic = client.post(f"{base}/epics", headers=ada, json={"name": "Payments"}).json()
    for title, points, status in (("Cards", 5, "done"), ("Refunds", 3, "todo")):
        client.post(
            f"{base}/issues",
            headers=grace,
            json={
                "title": title,
                "story_points": points,
                "status": status,
                "epic_id": epic["id"],
            },
        )
    client.post(f"{base}/issues", headers=grace, json={"title": "Elsewhere", "story_points": 8})

    [shown] = client.get(f"{base}/epics", headers=grace).json()
    assert (shown["stories"], shown["done_stories"], shown["points"], shown["done_points"]) == (
        2,
        1,
        8,
        5,
    )

    assert client.delete(f"{base}/epics/{epic['id']}", headers=grace).status_code == 204


def test_epic_listing_supports_bounded_pages_and_total_count() -> None:
    client = TestClient(app)
    project, ada, _, _ = team(client)
    base = f"/projects/{project['id']}"
    for index in range(5):
        client.post(f"{base}/epics", headers=ada, json={"name": f"Epic {index}"})

    page = client.get(f"{base}/epics", headers=ada, params={"limit": 2, "offset": 2})

    assert page.status_code == 200
    assert page.headers["x-total-count"] == "5"
    assert [epic["name"] for epic in page.json()] == ["Epic 2", "Epic 3"]


def test_a_story_cannot_join_another_projects_epic() -> None:
    client = TestClient(app)
    project, ada, *_ = team(client)
    base = f"/projects/{project['id']}"
    other = client.post("/projects", headers=ada, json={"name": "B", "key": "BEE"}).json()
    theirs = client.post(f"/projects/{other['id']}/epics", headers=ada, json={"name": "X"}).json()
    story = client.post(f"{base}/issues", headers=ada, json={"title": "S"}).json()

    into = {"epic_id": theirs["id"]}
    joined = client.post(f"{base}/issues", headers=ada, json={"title": "T", **into})
    moved = client.patch(f"{base}/issues/{story['id']}", headers=ada, json=into)
    peeked = client.patch(f"{base}/epics/{theirs['id']}", headers=ada, json={"name": "Mine"})

    assert joined.status_code == moved.status_code == 400
    assert peeked.status_code == 404


def test_labels_are_kept_once_each_whatever_their_case() -> None:
    client = TestClient(app)
    project, ada, *_ = team(client)
    base = f"/projects/{project['id']}"
    story = client.post(
        f"{base}/issues", headers=ada, json={"title": "S", "labels": ["iOS", " ios ", "", "API"]}
    ).json()
    assert story["labels"] == ["ios", "api"]

    cleared = client.patch(f"{base}/issues/{story['id']}", headers=ada, json={"labels": None})
    too_many = client.patch(
        f"{base}/issues/{story['id']}", headers=ada, json={"labels": [str(n) for n in range(11)]}
    )

    assert cleared.json()["labels"] == []
    assert too_many.status_code == 422


def test_the_assistant_is_told_about_epics_and_labels() -> None:
    from datetime import timedelta
    from unittest.mock import patch

    from tests.test_sprint_lifecycle import make_sprint

    client = TestClient(app)
    project, ada, *_ = team(client)
    base = f"/projects/{project['id']}"
    today = project_today(store.get_project(UUID(project["id"])))
    start, end = today - timedelta(days=3), today + timedelta(days=10)
    sprint = make_sprint(client, ada, project, "S1", start.isoformat(), end.isoformat())
    epic = client.post(f"{base}/epics", headers=ada, json={"name": "Payments"}).json()
    client.post(
        f"{base}/issues",
        headers=ada,
        json={
            "title": "Cards",
            "sprint_id": sprint["id"],
            "story_points": 5,
            "epic_id": epic["id"],
            "labels": ["ios"],
        },
    )

    with patch("app.model.ask", return_value="Fine.") as model:
        client.post(f"{base}/assistant", headers=ada, json={"question": "How is Payments?"})
    prompt = model.call_args.args[1]

    assert "- Payments: 0 of 1 stories done, 0 of 5 pts; still open: " in prompt
    assert "epic Payments · labels ios" in prompt


def test_an_epic_is_forecast_from_where_its_last_story_sits_in_the_queue() -> None:
    from datetime import timedelta

    from tests.test_sprint_lifecycle import make_issue, make_sprint

    client = TestClient(app)
    project, ada, *_ = team(client)
    base = f"/projects/{project['id']}"
    today = project_today(store.get_project(UUID(project["id"])))
    # A closed fortnight that delivered 10 points: the team's pace.
    old = make_sprint(
        client,
        ada,
        project,
        "S1",
        (today - timedelta(days=20)).isoformat(),
        (today - timedelta(days=7)).isoformat(),
    )
    make_issue(client, ada, project, old, "Done before", 10, status="done")
    client.post(f"{base}/sprints/{old['id']}/close", headers=ada, json={})
    epic = client.post(f"{base}/epics", headers=ada, json={"name": "Payments"}).json()
    other = client.post(f"{base}/epics", headers=ada, json={"name": "Search"}).json()
    for title, points, which in (("Ahead", 10, other), ("Cards", 5, epic), ("Behind", 8, other)):
        client.post(
            f"{base}/issues",
            headers=ada,
            json={
                "title": title,
                "story_points": points,
                "epic_id": which["id"],
            },
        )

    shown = {e["name"]: e for e in client.get(f"{base}/epics", headers=ada).json()}

    # 15 points to get through Payments at 10 a sprint of 14 days: 21 days.
    assert shown["Payments"]["finish_if_typical"] == (today + timedelta(days=21)).isoformat()
    assert shown["Search"]["finish_if_typical"] == (today + timedelta(days=32)).isoformat()
    assert "after 15 points" in shown["Payments"]["forecast_note"]
    assert [s["name"] for s in shown["Payments"]["sprints"]] == []  # all in the backlog


def test_epic_creation_rechecks_live_membership_inside_its_transaction(monkeypatch):
    client = TestClient(app)
    project, ada, *_ = team(client)
    project_id = UUID(project["id"])
    revoke_member_on_next_write(monkeypatch, project_id, UUID(project["owner_id"]))

    response = client.post(f"/projects/{project_id}/epics", headers=ada, json={"name": "Nope"})

    assert response.status_code == 404
    assert store.get_project_epics(project_id) == []


def test_epic_update_rechecks_live_membership_inside_its_transaction(monkeypatch):
    client = TestClient(app)
    project, ada, *_ = team(client)
    project_id = UUID(project["id"])
    epic = client.post(
        f"/projects/{project_id}/epics", headers=ada, json={"name": "Original"}
    ).json()
    revoke_member_on_next_write(monkeypatch, project_id, UUID(project["owner_id"]))

    response = client.patch(
        f"/projects/{project_id}/epics/{epic['id']}", headers=ada, json={"name": "Changed"}
    )

    assert response.status_code == 404
    assert store.get_epic(UUID(epic["id"])).name == "Original"


def test_epic_delete_rechecks_live_membership_before_unlinking_stories(monkeypatch):
    client = TestClient(app)
    project, ada, *_ = team(client)
    project_id = UUID(project["id"])
    epic = client.post(
        f"/projects/{project_id}/epics", headers=ada, json={"name": "Original"}
    ).json()
    story = client.post(
        f"/projects/{project_id}/issues",
        headers=ada,
        json={"title": "Linked story", "epic_id": epic["id"]},
    ).json()
    revoke_member_on_next_write(monkeypatch, project_id, UUID(project["owner_id"]))

    response = client.delete(f"/projects/{project_id}/epics/{epic['id']}", headers=ada)

    assert response.status_code == 404
    assert store.get_epic(UUID(epic["id"])) is not None
    assert store.get_issue(UUID(story["id"])).epic_id == UUID(epic["id"])
