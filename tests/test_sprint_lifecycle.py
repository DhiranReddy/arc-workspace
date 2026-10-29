"""Closing a sprint, and what happens to work that did not finish."""

from fastapi.testclient import TestClient

from app.main import app

PASSWORD = "correct horse battery staple"


def workspace(client: TestClient) -> tuple[dict, dict]:
    signup = client.post(
        "/auth/signup",
        json={"name": "Ada", "email": "ada@example.com", "password": PASSWORD},
    ).json()
    headers = {"Authorization": f"Bearer {signup['access_token']}"}
    project = client.post("/projects", headers=headers, json={"name": "A", "key": "ATL"}).json()
    return headers, project


def make_sprint(client, headers, project, name, start, end, points=20) -> dict:
    return client.post(
        f"/projects/{project['id']}/sprints",
        headers=headers,
        json={
            "name": name,
            "start_date": start,
            "end_date": end,
            "committed_story_points": points,
        },
    ).json()


def make_issue(client, headers, project, sprint, title, points, status="todo") -> dict:
    issue = client.post(
        f"/projects/{project['id']}/issues",
        headers=headers,
        json={"sprint_id": sprint["id"], "title": title, "story_points": points},
    ).json()
    if status != "todo":
        client.patch(
            f"/projects/{project['id']}/issues/{issue['id']}",
            headers=headers,
            json={"status": status},
        )
    return issue


def test_closing_carries_unfinished_work_into_the_next_sprint() -> None:
    client = TestClient(app)
    headers, project = workspace(client)
    first = make_sprint(client, headers, project, "Sprint 1", "2026-09-07", "2026-09-18")
    second = make_sprint(client, headers, project, "Sprint 2", "2026-09-21", "2026-10-02")
    make_issue(client, headers, project, first, "Shipped", 8, "done")
    make_issue(client, headers, project, first, "Half done", 5, "in_progress")
    make_issue(client, headers, project, first, "Not started", 3)

    report = client.post(
        f"/projects/{project['id']}/sprints/{first['id']}/close",
        headers=headers,
        json={"carry_over_to": second["id"]},
    )

    assert report.status_code == 200
    body = report.json()
    assert body["delivered_story_points"] == 8
    assert body["carried_story_points"] == 8
    assert sorted(body["carried_titles"]) == ["Half done", "Not started"]
    assert body["carried_to"] == "Sprint 2"
    assert body["sprint"]["closed_at"] is not None

    # The finished story stays put; the rest moved.
    remaining = client.get(
        f"/projects/{project['id']}/sprints/{first['id']}/issues", headers=headers
    ).json()
    moved = client.get(
        f"/projects/{project['id']}/sprints/{second['id']}/issues", headers=headers
    ).json()
    assert [issue["title"] for issue in remaining] == ["Shipped"]
    assert sorted(issue["title"] for issue in moved) == ["Half done", "Not started"]


def test_closing_without_a_target_returns_the_work_to_the_backlog() -> None:
    """Unfinished work must not be left inside a closed sprint, where nobody looks."""
    client = TestClient(app)
    headers, project = workspace(client)
    sprint = make_sprint(client, headers, project, "Sprint 1", "2026-09-07", "2026-09-18")
    make_issue(client, headers, project, sprint, "Finished", 3, "done")
    make_issue(client, headers, project, sprint, "Unfinished", 5)

    body = client.post(
        f"/projects/{project['id']}/sprints/{sprint['id']}/close", headers=headers, json={}
    ).json()

    assert body["carried_story_points"] == 5
    assert body["carried_to"] == "the backlog"
    # The finished story stays as the record of what the sprint delivered.
    assert [
        i["title"]
        for i in client.get(
            f"/projects/{project['id']}/sprints/{sprint['id']}/issues", headers=headers
        ).json()
    ] == ["Finished"]
    # And the rest is waiting to be scheduled again.
    assert [
        i["title"] for i in client.get(f"/projects/{project['id']}/backlog", headers=headers).json()
    ] == ["Unfinished"]


def test_a_sprint_closes_once_and_then_stops_changing() -> None:
    client = TestClient(app)
    headers, project = workspace(client)
    sprint = make_sprint(client, headers, project, "Sprint 1", "2026-09-07", "2026-09-18")
    client.post(f"/projects/{project['id']}/sprints/{sprint['id']}/close", headers=headers, json={})

    assert (
        client.post(
            f"/projects/{project['id']}/sprints/{sprint['id']}/close", headers=headers, json={}
        ).status_code
        == 409
    )
    assert (
        client.patch(
            f"/projects/{project['id']}/sprints/{sprint['id']}",
            headers=headers,
            json={"name": "Renamed"},
        ).status_code
        == 409
    )


def test_closed_sprint_capacity_is_frozen_when_member_settings_change() -> None:
    client = TestClient(app)
    headers, project = workspace(client)
    sprint = make_sprint(client, headers, project, "Sprint 1", "2026-09-07", "2026-09-18")
    member_id = project["member_ids"][0]
    base = f"/projects/{project['id']}/sprints/{sprint['id']}"

    report = client.post(base + "/close", headers=headers, json={})
    assert report.status_code == 200
    before = client.get(base + "/summary", headers=headers).json()["members"][0]
    assert report.json()["sprint"]["closed_capacity"][0]["available_hours"] == 80

    changed = client.patch(
        f"/projects/{project['id']}/members/{member_id}",
        headers=headers,
        json={"capacity_hours_per_day": 1},
    )
    assert changed.status_code == 200
    after = client.get(base + "/summary", headers=headers).json()["members"][0]
    assert after["available_hours"] == before["available_hours"] == 80
    assert after["working_days"] == before["working_days"] == 10


def test_work_cannot_be_carried_into_itself_or_a_closed_sprint() -> None:
    client = TestClient(app)
    headers, project = workspace(client)
    first = make_sprint(client, headers, project, "Sprint 1", "2026-09-07", "2026-09-18")
    old = make_sprint(client, headers, project, "Sprint 0", "2026-08-24", "2026-09-04")
    client.post(f"/projects/{project['id']}/sprints/{old['id']}/close", headers=headers, json={})

    assert (
        client.post(
            f"/projects/{project['id']}/sprints/{first['id']}/close",
            headers=headers,
            json={"carry_over_to": first["id"]},
        ).status_code
        == 400
    )
    assert (
        client.post(
            f"/projects/{project['id']}/sprints/{first['id']}/close",
            headers=headers,
            json={"carry_over_to": old["id"]},
        ).status_code
        == 400
    )


def test_a_sprint_can_be_corrected_while_it_is_open() -> None:
    client = TestClient(app)
    headers, project = workspace(client)
    sprint = make_sprint(client, headers, project, "Sprint 1", "2026-09-07", "2026-09-18")

    updated = client.patch(
        f"/projects/{project['id']}/sprints/{sprint['id']}",
        headers=headers,
        json={"goal": "Ship the beta", "committed_story_points": 26, "end_date": "2026-09-25"},
    )

    assert updated.status_code == 200
    assert updated.json()["goal"] == "Ship the beta"
    assert updated.json()["committed_story_points"] == 26
    assert updated.json()["end_date"] == "2026-09-25"


def test_an_edit_that_breaks_the_dates_is_refused() -> None:
    client = TestClient(app)
    headers, project = workspace(client)
    sprint = make_sprint(client, headers, project, "Sprint 1", "2026-09-07", "2026-09-18")

    # Moving only the end date, so the clash is with the stored start date.
    assert (
        client.patch(
            f"/projects/{project['id']}/sprints/{sprint['id']}",
            headers=headers,
            json={"end_date": "2026-09-01"},
        ).status_code
        == 422
    )
    assert (
        client.patch(
            f"/projects/{project['id']}/sprints/{sprint['id']}",
            headers=headers,
            json={"end_date": "2030-01-01"},
        ).status_code
        == 422
    )
