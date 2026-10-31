"""Leave booked after a sprint was planned, and what rebalancing does about it."""

from fastapi.testclient import TestClient

from app.main import app
from tests.test_sprint_lifecycle import PASSWORD, make_issue, make_sprint, workspace


def team_of_two(client):
    headers, project = workspace(client)
    invitation = client.post(
        f"/projects/{project['id']}/invitations",
        headers=headers,
        json={"email": "grace@example.com"},
    ).json()
    grace = client.post(
        "/auth/signup",
        json={"name": "Grace", "email": "grace@example.com", "password": PASSWORD},
    ).json()
    client.post(
        f"/invitations/{invitation['id']}/accept",
        headers={"Authorization": f"Bearer {grace['access_token']}"},
    )
    return headers, project


def test_accepting_a_rebalance_leaves_nobody_holding_work_they_have_no_time_for() -> None:
    client = TestClient(app)
    headers, project = team_of_two(client)
    base = f"/projects/{project['id']}"
    for member in client.get(f"{base}/members", headers=headers).json():
        client.patch(f"{base}/members/{member['id']}", headers=headers, json={"skills": "Billing"})
    # This is a capacity/rebalance test, not the default five-card WIP limit.
    unlimited = client.patch(
        f"{base}",
        headers=headers,
        json={"columns": [{**column, "limit": None} for column in project["columns"]]},
    )
    assert unlimited.status_code == 200
    sprint = make_sprint(client, headers, project, "Sprint 5", "2026-09-14", "2026-09-25", 21)
    path = f"{base}/sprints/{sprint['id']}"
    for title, points in [("a", 5), ("b", 5), ("c", 3), ("d", 3), ("e", 2), ("f", 3)]:
        created = make_issue(client, headers, project, sprint, title, points)
        client.patch(
            f"{base}/issues/{created['id']}",
            headers=headers,
            json={"description": "Billing maintenance"},
        )

    def accept(plan):
        rows = [
            {
                "issue_id": a["issue_id"],
                "assignee_id": a["assignee_id"],
                "story_points": a["story_points"],
            }
            for a in plan["assignments"]
        ] + [{"issue_id": u["issue_id"], "assignee_id": None} for u in plan["unplanned"]]
        assert client.post(f"{path}/plan/apply", headers=headers, json=rows).status_code == 200

    def over_assigned():
        signals = client.get(f"{path}/summary", headers=headers).json()["signals"]
        return [s["message"] for s in signals if s["code"] == "over_assigned"]

    accept(client.post(f"{path}/plan", headers=headers).json())
    assert over_assigned() == []

    # Most of the sprint goes to leave booked after the plan was accepted.
    busiest = max(
        client.post(f"{path}/plan?rebalance=true", headers=headers).json()["workload"],
        key=lambda row: row["assigned_hours"],
    )
    client.post(
        f"{base}/holidays",
        headers=headers,
        json={
            "member_id": busiest["member_id"],
            "start_date": "2026-09-17",
            "end_date": "2026-09-25",
        },
    )
    assert len(over_assigned()) == 1

    rebalanced = client.post(f"{path}/plan?rebalance=true", headers=headers).json()
    assert rebalanced["unplanned"], "the team lost more time than it had spare"
    accept(rebalanced)

    assert over_assigned() == []
    issues = client.get(f"{path}/issues", headers=headers).json()
    # What did not fit is still on the board, visibly without an owner.
    unowned = {i["id"] for i in issues if i["assignee_id"] is None}
    assert unowned == {u["issue_id"] for u in rebalanced["unplanned"]}


def test_a_cleared_owner_does_not_drag_a_backlog_story_into_the_sprint() -> None:
    client = TestClient(app)
    headers, project = workspace(client)
    sprint = make_sprint(client, headers, project, "Sprint 5", "2026-09-14", "2026-09-25")
    story = client.post(
        f"/projects/{project['id']}/issues", headers=headers, json={"title": "Later"}
    ).json()

    client.post(
        f"/projects/{project['id']}/sprints/{sprint['id']}/plan/apply",
        headers=headers,
        json=[{"issue_id": story["id"], "assignee_id": None}],
    )

    backlog = client.get(f"/projects/{project['id']}/backlog", headers=headers).json()
    assert [issue["title"] for issue in backlog] == ["Later"]
