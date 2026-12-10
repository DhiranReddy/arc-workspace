"""What the workspace reads on every sync has to stay the size of one sprint.

It used to read every story the project ever had -- 400 KB for a year of work,
after every card drag -- because analytics added up done points per sprint in
the browser. The sums now come from the server, the board reads its own
sprint, and the backlog comes a page at a time.
"""

from datetime import UTC, datetime, timedelta
from uuid import UUID

from fastapi.testclient import TestClient

from app.main import app
from app.store import store
from tests.test_review import team
from tests.test_sprint_lifecycle import PASSWORD, make_issue, make_sprint, workspace


def test_history_is_a_row_per_sprint_and_a_figure_per_person() -> None:
    client = TestClient(app)
    project, ada, grace, grace_id = team(client)
    base = f"/projects/{project['id']}"
    first = make_sprint(client, ada, project, "Sprint 1", "2026-08-31", "2026-09-11")
    second = make_sprint(client, ada, project, "Sprint 2", "2026-09-14", "2026-09-25")
    make_issue(client, ada, project, first, "Shipped", 5, status="done")
    make_issue(client, ada, project, first, "Also shipped", 3, status="done")
    make_issue(client, ada, project, first, "Slipped", 8)
    make_issue(client, ada, project, second, "Running", 2, status="in_progress")
    # Backlog work belongs to no sprint's history.
    client.post(f"{base}/issues", headers=ada, json={"title": "Someday", "story_points": 13})
    for who, hours in ((project["owner_id"], 6), (grace_id, 4), (grace_id, 1.5)):
        client.post(
            f"{base}/work-logs",
            headers=ada,
            json={
                "sprint_id": first["id"],
                "member_id": who,
                "title": "Work",
                "hours_worked": hours,
            },
        )

    history = client.get(f"{base}/history", headers=grace).json()

    rows = {row["sprint_id"]: row for row in history["sprints"]}
    assert rows[first["id"]] == {
        "sprint_id": first["id"],
        "stories": 3,
        "done_stories": 2,
        "delivered_points": 8,
        "carried_stories": 0,
        "carried_points": 0,
    }
    assert rows[second["id"]]["stories"] == 1
    assert rows[second["id"]]["delivered_points"] == 0
    assert history["hours_by_member"] == {project["owner_id"]: 6.0, grace_id: 5.5}
    sustainability = history["sustainability"]
    assert any(
        row["member_id"] == project["owner_id"] and row["utilization_percent"] > 0
        for row in sustainability
    )
    assert any(
        row["member_id"] == grace_id and row["utilization_percent"] > 0 for row in sustainability
    )
    assert all("score" not in row for row in history["sustainability"])


def test_hours_stay_with_someone_after_they_leave_the_project() -> None:
    client = TestClient(app)
    project, ada, _, grace_id = team(client)
    base = f"/projects/{project['id']}"
    sprint = make_sprint(client, ada, project, "Sprint 1", "2026-09-14", "2026-09-25")
    client.post(
        f"{base}/work-logs",
        headers=ada,
        json={
            "sprint_id": sprint["id"],
            "member_id": grace_id,
            "title": "Work",
            "hours_worked": 7,
        },
    )
    client.delete(f"{base}/members/{grace_id}", headers=ada)

    assert client.get(f"{base}/history", headers=ada).json()["hours_by_member"] == {grace_id: 7.0}


def test_history_is_for_the_team_only() -> None:
    client = TestClient(app)
    project, _, _, _ = team(client)
    signup = client.post(
        "/auth/signup",
        json={
            "name": "Eve",
            "email": "eve@elsewhere.com",
            "password": PASSWORD,
        },
    ).json()
    outsider = {"Authorization": f"Bearer {signup['access_token']}"}

    assert client.get(f"/projects/{project['id']}/history", headers=outsider).status_code == 404


def test_journal_suggestions_can_ask_for_one_persons_recent_work_only() -> None:
    client = TestClient(app)
    project, ada, grace, grace_id = team(client)
    base = f"/projects/{project['id']}"
    sprint = make_sprint(client, ada, project, "Sprint 1", "2026-09-14", "2026-09-25")
    today = datetime.now(UTC).date()
    mine_now = make_issue(client, ada, project, sprint, "Mine, this week", 3)
    mine_old = make_issue(client, ada, project, sprint, "Mine, last month", 3)
    theirs = make_issue(client, ada, project, sprint, "Ada’s", 3)
    for issue, owner, finished in (
        (mine_now, grace_id, today - timedelta(days=2)),
        (mine_old, grace_id, today - timedelta(days=30)),
        (theirs, project["owner_id"], today),
    ):
        client.patch(
            f"{base}/issues/{issue['id']}",
            headers=ada,
            json={
                "assignee_id": owner,
                "status": "done",
                "completed_on": finished.isoformat(),
            },
        )

    since = (today - timedelta(days=7)).isoformat()
    found = client.get(
        f"{base}/issues", headers=grace, params={"assignee_id": grace_id, "completed_since": since}
    ).json()

    assert [issue["title"] for issue in found] == ["Mine, this week"]
    # Unfiltered, it is still every story, for anyone calling the API directly.
    assert len(client.get(f"{base}/issues", headers=grace).json()) == 3


def test_the_backlog_comes_a_page_at_a_time_and_says_how_much_there_is() -> None:
    client = TestClient(app)
    ada, project = workspace(client)
    base = f"/projects/{project['id']}"
    for n in range(7):
        client.post(f"{base}/issues", headers=ada, json={"title": f"Story {n}"})

    first = client.get(f"{base}/backlog", headers=ada, params={"limit": 3})
    rest = client.get(f"{base}/backlog", headers=ada, params={"limit": 3, "offset": 3})

    assert first.headers["x-total-count"] == "7"
    # In the order they arrived, which for an import is the rank it was in.
    assert [story["title"] for story in first.json()] == ["Story 0", "Story 1", "Story 2"]
    assert [story["title"] for story in rest.json()] == ["Story 3", "Story 4", "Story 5"]
    assert len(client.get(f"{base}/backlog", headers=ada).json()) == 7
    assert client.get(f"{base}/backlog", headers=ada, params={"limit": 0}).status_code == 422


def test_search_finds_any_story_in_the_project_best_match_first() -> None:
    # ⌘K could only find what the page had loaded: the running sprint and the
    # first hundred of the backlog. Story 300 of an import was unfindable.
    client = TestClient(app)
    ada, project = workspace(client)
    base = f"/projects/{project['id']}"
    for n in range(150):
        client.post(f"{base}/issues", headers=ada, json={"title": f"Imported {n}"})
    refunds = client.post(
        f"{base}/issues",
        headers=ada,
        json={
            "title": "Refund webhooks",
            "description": "Retry failed refunds",
        },
    ).json()
    client.post(
        f"{base}/issues",
        headers=ada,
        json={
            "title": "Retry policy",
            "description": "Covers refund retries too",
        },
    )

    def search(q, **params):
        return client.get(f"{base}/issues", headers=ada, params={"q": q, **params}).json()

    # A title match ranks above a description match.
    assert [s["title"] for s in search("refund")] == ["Refund webhooks", "Retry policy"]
    # The key a comment email quotes finds exactly that story.
    assert [s["title"] for s in search(f"atl-{refunds['number']}")] == ["Refund webhooks"]
    assert [s["title"] for s in search("Imported 149")] == ["Imported 149"]
    assert len(search("imported", limit=20)) == 20
    assert search("nothing like this") == []


def test_project_issue_search_supports_stable_pages_and_total_count() -> None:
    client = TestClient(app)
    ada, project = workspace(client)
    base = f"/projects/{project['id']}"
    for n in range(5):
        client.post(f"{base}/issues", headers=ada, json={"title": f"Story {n}"})

    page = client.get(
        f"{base}/issues",
        headers=ada,
        params={"limit": 2, "offset": 2},
    )

    assert page.status_code == 200
    assert page.headers["x-total-count"] == "5"
    assert [issue["title"] for issue in page.json()] == ["Story 2", "Story 3"]


def test_search_stays_inside_the_project() -> None:
    client = TestClient(app)
    ada, project = workspace(client)
    other = client.post("/projects", headers=ada, json={"name": "B", "key": "BEE"}).json()
    client.post(f"/projects/{other['id']}/issues", headers=ada, json={"title": "Secret plan"})

    found = client.get(f"/projects/{project['id']}/issues", headers=ada, params={"q": "secret"})

    assert found.json() == []


def test_a_closed_sprint_counts_what_it_left_unfinished_once() -> None:
    """History, the dashboard and the brief all read this one figure."""
    client = TestClient(app)
    project, ada, _, _ = team(client)
    base = f"/projects/{project['id']}"
    sprint = make_sprint(client, ada, project, "Sprint 1", "2026-08-31", "2026-09-11", points=40)
    make_issue(client, ada, project, sprint, "Shipped", 5, status="done")
    make_issue(client, ada, project, sprint, "Slipped", 3)
    client.post(f"{base}/sprints/{sprint['id']}/close", headers=ada, json={})

    def row() -> dict:
        history = client.get(f"{base}/history", headers=ada).json()
        return next(r for r in history["sprints"] if r["sprint_id"] == sprint["id"])

    assert row() == {
        "sprint_id": sprint["id"],
        "stories": 2,
        "done_stories": 1,
        "delivered_points": 5,
        "carried_stories": 1,
        "carried_points": 3,
    }
    narrative = client.get(f"{base}/sprints/{sprint['id']}/narrative", headers=ada).json()
    assert "1 unfinished story moved on." in narrative["narrative"]

    # A sprint closed before it kept its carried list still has its close event.
    saved = store.get_sprint(UUID(sprint["id"]))
    saved.carried_issue_ids = []
    store.save_sprint(saved)
    assert (row()["stories"], row()["carried_stories"], row()["carried_points"]) == (2, 1, 3)
