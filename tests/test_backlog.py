"""Work collected before it is scheduled.

A story used to require a sprint, so there was nowhere to put work you had not
committed to yet, and a sprint that closed with unfinished stories left them
inside itself where nobody would look again.
"""

from fastapi.testclient import TestClient

from app.main import app

PASSWORD = "correct horse battery staple"


def workspace(client: TestClient) -> tuple[dict, dict, str]:
    signup = client.post(
        "/auth/signup",
        json={"name": "Ada", "email": "ada@example.com", "password": PASSWORD},
    ).json()
    headers = {"Authorization": f"Bearer {signup['access_token']}"}
    project = client.post("/projects", headers=headers, json={"name": "A", "key": "ATL"}).json()
    return headers, project, signup["user"]["id"]


def sprint_for(client, headers, project, name="Sprint 1") -> dict:
    return client.post(
        f"/projects/{project['id']}/sprints",
        headers=headers,
        json={
            "name": name,
            "start_date": "2026-09-07",
            "end_date": "2026-09-18",
            "committed_story_points": 20,
        },
    ).json()


def add(client, headers, project, title, sprint=None, points=3, description="") -> dict:
    body = {"title": title, "story_points": points, "description": description}
    if sprint:
        body["sprint_id"] = sprint["id"]
    return client.post(f"/projects/{project['id']}/issues", headers=headers, json=body).json()


def titles(response) -> list[str]:
    return sorted(issue["title"] for issue in response.json())


def test_a_story_can_be_collected_without_a_sprint() -> None:
    client = TestClient(app)
    headers, project, _ = workspace(client)
    sprint = sprint_for(client, headers, project)
    add(client, headers, project, "Someday", points=5)
    add(client, headers, project, "Committed", sprint=sprint)

    assert titles(client.get(f"/projects/{project['id']}/backlog", headers=headers)) == ["Someday"]
    assert titles(
        client.get(f"/projects/{project['id']}/sprints/{sprint['id']}/issues", headers=headers)
    ) == ["Committed"]
    # Both belong to the project regardless of where they sit.
    assert titles(client.get(f"/projects/{project['id']}/issues", headers=headers)) == [
        "Committed",
        "Someday",
    ]


def test_backlog_filters_before_pagination() -> None:
    client = TestClient(app)
    headers, project, _ = workspace(client)
    epic = client.post(
        f"/projects/{project['id']}/epics", headers=headers, json={"name": "Payments"}
    ).json()
    for number in range(5):
        issue = client.post(
            f"/projects/{project['id']}/issues",
            headers=headers,
            json={
                "title": f"Story {number}",
                "story_points": 1,
                "epic_id": epic["id"] if number >= 3 else None,
                "labels": ["launch"] if number in {2, 4} else [],
            },
        )
        assert issue.status_code == 201
    base = f"/projects/{project['id']}/backlog?limit=1"
    by_epic = client.get(base + f"&epic_id={epic['id']}", headers=headers)
    assert by_epic.headers["x-total-count"] == "2"
    assert [row["title"] for row in by_epic.json()] == ["Story 3"]
    by_label = client.get(base + "&label=LAUNCH", headers=headers)
    assert by_label.headers["x-total-count"] == "2"
    assert [row["title"] for row in by_label.json()] == ["Story 2"]
    no_epic = client.get(base + "&without_epic=true", headers=headers)
    assert no_epic.headers["x-total-count"] == "3"


def test_a_backlog_story_can_be_edited_and_deleted_without_a_sprint() -> None:
    client = TestClient(app)
    headers, project, _ = workspace(client)
    issue = add(client, headers, project, "Rough idea")

    updated = client.patch(
        f"/projects/{project['id']}/issues/{issue['id']}",
        headers=headers,
        json={"title": "Sharper idea", "description": "Now with detail."},
    )
    assert updated.status_code == 200
    assert updated.json()["title"] == "Sharper idea"
    assert updated.json()["sprint_id"] is None

    assert (
        client.delete(
            f"/projects/{project['id']}/issues/{issue['id']}", headers=headers
        ).status_code
        == 204
    )
    assert client.get(f"/projects/{project['id']}/backlog", headers=headers).json() == []


def test_planning_can_pull_the_backlog_into_the_sprint() -> None:
    client = TestClient(app)
    headers, project, me = workspace(client)
    client.patch(
        f"/projects/{project['id']}/members/{me}", headers=headers, json={"skills": "Billing"}
    )
    sprint = sprint_for(client, headers, project)
    add(client, headers, project, "Waiting A", points=2, description="Billing maintenance")
    add(client, headers, project, "Waiting B", points=2, description="Billing maintenance")

    ignored = client.post(
        f"/projects/{project['id']}/sprints/{sprint['id']}/plan", headers=headers, json={}
    ).json()
    assert ignored["assignments"] == [], "the backlog is opt-in"

    plan = client.post(
        f"/projects/{project['id']}/sprints/{sprint['id']}/plan?include_backlog=true",
        headers=headers,
        json={},
    ).json()
    assert sorted(a["title"] for a in plan["assignments"]) == ["Waiting A", "Waiting B"]

    # Still only a proposal until it is applied.
    assert len(client.get(f"/projects/{project['id']}/backlog", headers=headers).json()) == 2
    client.post(
        f"/projects/{project['id']}/sprints/{sprint['id']}/plan/apply",
        headers=headers,
        json=[
            {
                "issue_id": a["issue_id"],
                "assignee_id": a["assignee_id"],
                "story_points": a["story_points"],
            }
            for a in plan["assignments"]
        ],
    )

    assert client.get(f"/projects/{project['id']}/backlog", headers=headers).json() == []
    assert titles(
        client.get(f"/projects/{project['id']}/sprints/{sprint['id']}/issues", headers=headers)
    ) == ["Waiting A", "Waiting B"]


def test_the_backlog_is_private_to_its_project() -> None:
    client = TestClient(app)
    headers, project, _ = workspace(client)
    add(client, headers, project, "Ours")
    outsider = client.post(
        "/auth/signup",
        json={"name": "Eve", "email": "eve@example.com", "password": PASSWORD},
    ).json()

    assert client.get(f"/projects/{project['id']}/backlog").status_code == 401
    assert (
        client.get(
            f"/projects/{project['id']}/backlog",
            headers={"Authorization": f"Bearer {outsider['access_token']}"},
        ).status_code
        == 404
    )


def test_a_story_cannot_be_smuggled_into_another_projects_sprint() -> None:
    client = TestClient(app)
    headers, mine, _ = workspace(client)
    other = client.post("/projects", headers=headers, json={"name": "B", "key": "BBB"}).json()
    their_sprint = sprint_for(client, headers, other, "Theirs")

    refused = client.post(
        f"/projects/{mine['id']}/issues",
        headers=headers,
        json={"title": "Smuggled", "sprint_id": their_sprint["id"]},
    )
    assert refused.status_code == 404


def test_a_blocking_loop_is_refused_at_the_api() -> None:
    """Two stories waiting on each other could never start, so it must not store."""
    client = TestClient(app)
    headers, project, _ = workspace(client)
    first = add(client, headers, project, "First")
    second = client.post(
        f"/projects/{project['id']}/issues",
        headers=headers,
        json={"title": "Second", "blocked_by": [first["id"]]},
    ).json()

    closing = client.patch(
        f"/projects/{project['id']}/issues/{first['id']}",
        headers=headers,
        json={"blocked_by": [second["id"]]},
    )
    assert closing.status_code == 400
    assert "wait on each other" in closing.json()["detail"]

    itself = client.patch(
        f"/projects/{project['id']}/issues/{first['id']}",
        headers=headers,
        json={"blocked_by": [first["id"]]},
    )
    assert itself.status_code == 400


def test_a_blocker_must_be_a_story_in_the_same_project() -> None:
    client = TestClient(app)
    headers, project, _ = workspace(client)
    other = client.post("/projects", headers=headers, json={"name": "B", "key": "BBB"}).json()
    elsewhere = add(client, headers, other, "Theirs")
    mine = add(client, headers, project, "Mine")

    refused = client.patch(
        f"/projects/{project['id']}/issues/{mine['id']}",
        headers=headers,
        json={"blocked_by": [elsewhere["id"]]},
    )
    assert refused.status_code == 400
    assert "not in this project" in refused.json()["detail"]


def test_blocked_work_is_raised_as_a_signal() -> None:
    client = TestClient(app)
    headers, project, _ = workspace(client)
    sprint = sprint_for(client, headers, project)
    blocker = add(client, headers, project, "Do first", sprint=sprint, points=3)
    client.post(
        f"/projects/{project['id']}/issues",
        headers=headers,
        json={
            "title": "Waits",
            "sprint_id": sprint["id"],
            "story_points": 5,
            "blocked_by": [blocker["id"]],
        },
    )

    summary = client.get(
        f"/projects/{project['id']}/sprints/{sprint['id']}/summary", headers=headers
    ).json()
    blocked = [s for s in summary["signals"] if s["code"] == "blocked_work"]
    assert blocked, "blocked work should be flagged"
    assert "1 story worth 5 points cannot start yet" in blocked[0]["message"]

    # Finishing the blocker clears it.
    client.patch(
        f"/projects/{project['id']}/issues/{blocker['id']}",
        headers=headers,
        json={"status": "done"},
    )
    cleared = client.get(
        f"/projects/{project['id']}/sprints/{sprint['id']}/summary", headers=headers
    ).json()
    assert not [s for s in cleared["signals"] if s["code"] == "blocked_work"]


def test_a_backlog_story_moves_into_a_sprint_and_back() -> None:
    # "To sprint" answered 200 and moved nothing: the update model had no
    # sprint_id, so the field was dropped on the way in.
    client = TestClient(app)
    headers, project, _ = workspace(client)
    sprint = sprint_for(client, headers, project)
    story = add(client, headers, project, "Dispute handling")
    base = f"/projects/{project['id']}"

    moved = client.patch(
        f"{base}/issues/{story['id']}", headers=headers, json={"sprint_id": sprint["id"]}
    )

    assert moved.status_code == 200
    assert moved.json()["sprint_id"] == sprint["id"]
    assert titles(client.get(f"{base}/backlog", headers=headers)) == []
    assert titles(client.get(f"{base}/sprints/{sprint['id']}/issues", headers=headers)) == [
        "Dispute handling"
    ]
    feed = client.get(f"{base}/activity", headers=headers).json()
    assert feed[0]["message"] == "Ada moved Dispute handling into Sprint 1"

    client.patch(f"{base}/issues/{story['id']}", headers=headers, json={"sprint_id": None})
    assert titles(client.get(f"{base}/backlog", headers=headers)) == ["Dispute handling"]


def test_a_move_only_goes_between_open_sprints_of_the_same_project() -> None:
    client = TestClient(app)
    headers, project, _ = workspace(client)
    base = f"/projects/{project['id']}"
    open_sprint = sprint_for(client, headers, project, "Open")
    closed = sprint_for(client, headers, project, "Closed")
    finished = add(client, headers, project, "Shipped", sprint=closed)
    # Done, so closing keeps it in the sprint; unfinished work would return
    # to the backlog and there would be nothing to move out of a closed sprint.
    client.patch(f"{base}/issues/{finished['id']}", headers=headers, json={"status": "done"})
    client.post(f"{base}/sprints/{closed['id']}/close", headers=headers, json={})
    waiting = add(client, headers, project, "Waiting")
    other = client.post("/projects", headers=headers, json={"name": "B", "key": "BEE"}).json()
    elsewhere = sprint_for(client, headers, other, "Theirs")

    into_closed = client.patch(
        f"{base}/issues/{waiting['id']}", headers=headers, json={"sprint_id": closed["id"]}
    )
    out_of_closed = client.patch(
        f"{base}/issues/{finished['id']}", headers=headers, json={"sprint_id": open_sprint["id"]}
    )
    into_theirs = client.patch(
        f"{base}/issues/{waiting['id']}", headers=headers, json={"sprint_id": elsewhere["id"]}
    )

    assert into_closed.status_code == 409
    assert out_of_closed.status_code == 409
    assert into_theirs.status_code == 404
    assert titles(client.get(f"{base}/backlog", headers=headers)) == ["Waiting"]


def test_an_update_with_a_field_it_does_not_know_is_refused_not_ignored() -> None:
    client = TestClient(app)
    headers, project, _ = workspace(client)
    story = add(client, headers, project, "Story")

    typo = client.patch(
        f"/projects/{project['id']}/issues/{story['id']}",
        headers=headers,
        json={"titel": "Renamed"},
    )

    assert typo.status_code == 422
    assert (
        client.patch(
            f"/projects/{project['id']}",
            headers=headers,
            json={"timezone": "UTC", "colour": "blue"},
        ).status_code
        == 422
    )


def test_a_ranked_story_moves_up_the_backlog_and_into_the_plan_first() -> None:
    from unittest.mock import patch

    client = TestClient(app)
    headers, project, _ = workspace(client)
    client.patch(
        f"/projects/{project['id']}/members/{project['owner_id']}",
        headers=headers,
        json={"skills": "Billing"},
    )
    base = f"/projects/{project['id']}"
    sprint = sprint_for(client, headers, project)
    first, second, urgent = (
        add(client, headers, project, title, points=points, description="Billing maintenance")
        for title, points in (("First", 5), ("Second", 5), ("Urgent", 8))
    )

    def plan():
        with patch("app.model.ask", return_value=None):
            return client.post(
                f"{base}/sprints/{sprint['id']}/plan?include_backlog=true", headers=headers
            ).json()

    # 80 hours, 68 of them plannable, at 6 hours a point: in arrival order the
    # two fives fit and the eight does not.
    assert [row["title"] for row in plan()["assignments"]] == ["First", "Second"]

    client.patch(f"{base}/issues/{urgent['id']}", headers=headers, json={"rank": 0.5})

    backlog = client.get(f"{base}/backlog", headers=headers).json()
    assert [issue["title"] for issue in backlog] == ["Urgent", "First", "Second"]
    assert [row["title"] for row in plan()["assignments"]] == ["Urgent"]
    assert {first["id"], second["id"]} <= {row["issue_id"] for row in plan()["unplanned"]}
