from datetime import UTC, datetime, timedelta
from unittest.mock import patch
from uuid import UUID, uuid4

from fastapi.testclient import TestClient

from app import ratelimit
from app.config import settings
from app.main import app
from app.models import Invitation, Member, Project, Sprint
from app.store import store


def auth(client: TestClient, name: str, email: str) -> tuple[dict, str]:
    response = client.post(
        "/auth/signup",
        json={"name": name, "email": email, "password": "correct horse battery staple"},
    )
    body = response.json()
    return body["user"], body["access_token"]


def test_organization_project_limit_is_enforced(monkeypatch) -> None:
    client = TestClient(app)
    _owner, token = auth(client, "Capacity Owner", "capacity@example.com")
    headers = {"Authorization": f"Bearer {token}"}
    monkeypatch.setattr(settings, "max_projects_per_organization", 1)

    first = client.post("/projects", headers=headers, json={"name": "One", "key": "one"})
    assert first.status_code == 201
    organization_id = first.json()["organization_id"]
    blocked = client.post(
        "/projects",
        headers=headers,
        json={"name": "Two", "key": "two", "organization_id": organization_id},
    )
    assert blocked.status_code == 422
    assert "project limit" in blocked.json()["detail"]


def test_project_story_limit_is_enforced(monkeypatch) -> None:
    client = TestClient(app)
    _owner, token = auth(client, "Story Capacity", "stories@example.com")
    headers = {"Authorization": f"Bearer {token}"}
    monkeypatch.setattr(settings, "max_stories_per_project", 1)
    project = client.post(
        "/projects", headers=headers, json={"name": "Stories", "key": "STR"}
    ).json()

    assert client.post(
        f"/projects/{project['id']}/issues", headers=headers, json={"title": "One"}
    ).status_code == 201
    blocked = client.post(
        f"/projects/{project['id']}/issues", headers=headers, json={"title": "Two"}
    )
    assert blocked.status_code == 422
    assert "story limit" in blocked.json()["detail"]


def test_project_creator_owns_project_and_can_invite() -> None:
    client = TestClient(app)
    owner, owner_token = auth(client, "Owner One", "owner@example.com")
    other, other_token = auth(client, "Other Two", "other@example.com")
    owner_headers = {"Authorization": f"Bearer {owner_token}"}
    other_headers = {"Authorization": f"Bearer {other_token}"}

    created = client.post("/projects", headers=owner_headers, json={"name": "Atlas", "key": "atl"})
    assert created.status_code == 201
    project = created.json()
    assert project["owner_id"] == owner["id"]
    assert project["member_ids"] == [owner["id"]]
    assert client.get("/projects", headers=owner_headers).json()[0]["id"] == project["id"]
    members = client.get(f"/projects/{project['id']}/members", headers=owner_headers)
    assert members.status_code == 200
    assert members.json()[0]["email"] == owner["email"]

    invitation = client.post(
        f"/projects/{project['id']}/invitations",
        headers=owner_headers,
        json={"email": "other@example.com"},
    )
    assert invitation.status_code == 201
    assert invitation.json()["status"] == "pending"
    assert invitation.json()["acceptance_path"].startswith("/invitations/")
    invitation_id = invitation.json()["id"]
    accepted = client.post(f"/invitations/{invitation_id}/accept", headers=other_headers)
    assert accepted.status_code == 200
    assert other["id"] in accepted.json()["member_ids"]
    project_members = client.get(f"/projects/{project['id']}/members", headers=other_headers).json()
    assert {member["email"] for member in project_members} == {
        "owner@example.com",
        "other@example.com",
    }
    assert (
        client.post(f"/invitations/{invitation_id}/accept", headers=other_headers).status_code
        == 200
    )
    assert (
        client.post(
            f"/projects/{project['id']}/invitations",
            headers=other_headers,
            json={"email": "intruder@example.com"},
        ).status_code
        == 403
    )


def test_ai_status_exposes_mode_and_allowance_not_provider_identity() -> None:
    client = TestClient(app)
    owner, token = auth(client, "AI status owner", "ai-status@example.com")
    headers = {"Authorization": f"Bearer {token}"}
    project = client.post(
        "/projects", headers=headers, json={"name": "Private AI", "key": "PAI"}
    ).json()

    response = client.get(f"/projects/{project['id']}/ai", headers=headers)

    assert response.status_code == 200
    assert "model" not in response.json()
    assert {"configured", "use_model", "used", "limit", "window_seconds"} <= set(
        response.json()
    )


def test_project_collections_support_bounded_pages_and_totals() -> None:
    client = TestClient(app)
    _, token = auth(client, "Pager", "pager@example.com")
    headers = {"Authorization": f"Bearer {token}"}
    for index in range(3):
        created = client.post(
            "/projects",
            headers=headers,
            json={"name": f"Workspace {index}", "key": f"WS{index}"},
        )
        assert created.status_code == 201

    page = client.get("/projects", headers=headers, params={"limit": 2, "offset": 1})

    assert page.status_code == 200
    assert page.headers["x-total-count"] == "3"
    assert [project["name"] for project in page.json()] == ["Workspace 1", "Workspace 2"]


def test_project_and_member_lists_default_to_bounded_database_pages() -> None:
    client = TestClient(app)
    user, token = auth(client, "Many Workspaces", "many-workspaces@example.com")
    user_id = UUID(user["id"])
    headers = {"Authorization": f"Bearer {token}"}
    project = client.post("/projects", headers=headers, json={"name": "Team", "key": "TEAM"}).json()
    project_id = UUID(project["id"])
    sprint_start = datetime(2026, 11, 9).date()
    for index in range(101):
        store.add_sprint(
            Sprint(
                project_id=project_id,
                name=f"Sprint {index:03}",
                start_date=sprint_start,
                end_date=sprint_start + timedelta(days=6),
                committed_story_points=20,
            )
        )
        store.add_invitation(
            Invitation(
                project_id=project_id,
                invited_by=user_id,
                email=f"invite{index}@example.com",
            )
        )
    for index in range(100):
        store.add_project(
            Project(
                name=f"Workspace {index:03}",
                key=f"W{index:03}",
                owner_id=user_id,
                member_ids=[user_id],
                organization_id=uuid4(),
            )
        )
        member_id = uuid4()
        store.add_member(
            Member(id=member_id, name=f"Person {index:03}", email=f"p{index}@example.com")
        )
        project["member_ids"].append(str(member_id))
    store.save_project(
        store.get_project(project_id).model_copy(
            update={"member_ids": [UUID(member_id) for member_id in project["member_ids"]]}
        )
    )

    first_projects = client.get("/projects", headers=headers)
    more_projects = client.get("/projects", headers=headers, params={"offset": 100})
    first_members = client.get(f"/projects/{project['id']}/members", headers=headers)
    more_members = client.get(
        f"/projects/{project['id']}/members", headers=headers, params={"offset": 100}
    )
    first_sprints = client.get(f"/projects/{project['id']}/sprints", headers=headers)
    more_sprints = client.get(
        f"/projects/{project['id']}/sprints", headers=headers, params={"offset": 100}
    )
    first_invites = client.get(f"/projects/{project['id']}/invitations", headers=headers)
    more_invites = client.get(
        f"/projects/{project['id']}/invitations", headers=headers, params={"offset": 100}
    )

    assert first_projects.status_code == first_members.status_code == 200
    assert len(first_projects.json()) == len(first_members.json()) == 100
    assert first_projects.headers["x-total-count"] == "101"
    assert first_members.headers["x-total-count"] == "101"
    assert len(first_sprints.json()) == len(first_invites.json()) == 100
    assert first_sprints.headers["x-total-count"] == "101"
    assert first_invites.headers["x-total-count"] == "101"
    assert len(more_projects.json()) == len(more_members.json()) == 1
    assert len(more_sprints.json()) == len(more_invites.json()) == 1
    assert all(
        response.headers["x-has-more"] == "true"
        for response in (first_projects, first_members, first_sprints, first_invites)
    )
    assert all(
        response.headers["x-has-more"] == "false"
        for response in (more_projects, more_members, more_sprints, more_invites)
    )


def test_project_names_are_trimmed_and_blank_names_cannot_be_created_or_saved() -> None:
    client = TestClient(app)
    _, token = auth(client, "Owner", "names@example.com")
    headers = {"Authorization": f"Bearer {token}"}
    blank = client.post("/projects", headers=headers, json={"name": "   ", "key": "BAD"})
    assert blank.status_code == 422
    assert client.get("/projects", headers=headers).json() == []
    saved = client.post("/projects", headers=headers, json={"name": " Atlas ", "key": "ATL"})
    assert saved.status_code == 201
    project = saved.json()
    assert project["name"] == "Atlas"
    path = f"/projects/{project['id']}"
    assert client.patch(path, headers=headers, json={"name": "   "}).status_code == 422
    assert client.get("/projects", headers=headers).json()[0]["name"] == "Atlas"
    renamed = client.patch(path, headers=headers, json={"name": "  Launch  "})
    assert renamed.status_code == 200
    assert renamed.json()["name"] == "Launch"


def test_owner_can_list_and_cancel_invitation() -> None:
    client = TestClient(app)
    _, token = auth(client, "Owner", "cancel-owner@example.com")
    headers = {"Authorization": f"Bearer {token}"}
    project = client.post(
        "/projects", headers=headers, json={"name": "Cancel", "key": "CAN"}
    ).json()
    invitation = client.post(
        f"/projects/{project['id']}/invitations",
        headers=headers,
        json={"email": "cancel@example.com"},
    ).json()

    listed = client.get(f"/projects/{project['id']}/invitations", headers=headers)
    assert listed.status_code == 200
    assert listed.json()[0]["id"] == invitation["id"]
    assert (
        client.delete(
            f"/projects/{project['id']}/invitations/{invitation['id']}", headers=headers
        ).status_code
        == 204
    )
    assert client.get(f"/projects/{project['id']}/invitations", headers=headers).json() == []


def test_duplicate_project_invites_do_not_resend_and_new_invites_are_bounded(monkeypatch) -> None:
    client = TestClient(app)
    _, token = auth(client, "Owner", "bounded-owner@example.com")
    headers = {"Authorization": f"Bearer {token}"}
    project = client.post(
        "/projects", headers=headers, json={"name": "Bounded", "key": "BND"}
    ).json()
    path = f"/projects/{project['id']}/invitations"
    monkeypatch.setattr(ratelimit, "PROJECT_INVITE_LIMIT", 2)

    with patch("app.routers.projects.send_invitation") as send:
        first = client.post(path, headers=headers, json={"email": "one@example.com"})
        duplicate = client.post(path, headers=headers, json={"email": "ONE@example.com"})
        second = client.post(path, headers=headers, json={"email": "two@example.com"})
        blocked = client.post(path, headers=headers, json={"email": "three@example.com"})

    assert first.json()["id"] == duplicate.json()["id"]
    assert second.status_code == 201
    assert send.call_count == 2
    assert blocked.status_code == 429 and blocked.headers["Retry-After"].isdigit()


def test_expired_invitation_cannot_be_accepted() -> None:
    client = TestClient(app)
    _, owner_token = auth(client, "Owner", "expiry-owner@example.com")
    _, member_token = auth(client, "Member", "expiry-member@example.com")
    owner_headers = {"Authorization": f"Bearer {owner_token}"}
    member_headers = {"Authorization": f"Bearer {member_token}"}
    project = client.post(
        "/projects", headers=owner_headers, json={"name": "Expiry", "key": "EXP"}
    ).json()
    invitation = client.post(
        f"/projects/{project['id']}/invitations",
        headers=owner_headers,
        json={"email": "expiry-member@example.com"},
    ).json()
    store.invitations[next(iter(store.invitations))].expires_at = datetime.now(UTC) - timedelta(
        minutes=1
    )
    response = client.post(f"/invitations/{invitation['id']}/accept", headers=member_headers)
    assert response.status_code == 410


def test_project_member_can_create_and_list_project_sprints() -> None:
    client = TestClient(app)
    _, token = auth(client, "Sprint Owner", "sprint-owner@example.com")
    headers = {"Authorization": f"Bearer {token}"}
    project = client.post("/projects", headers=headers, json={"name": "Orbit", "key": "ORB"}).json()

    created = client.post(
        f"/projects/{project['id']}/sprints",
        headers=headers,
        json={
            "name": "Sprint 01",
            "start_date": "2026-09-07",
            "end_date": "2026-09-18",
            "committed_story_points": 20,
        },
    )

    assert created.status_code == 201
    assert created.json()["project_id"] == project["id"]
    listed = client.get(f"/projects/{project['id']}/sprints", headers=headers)
    assert listed.json()[0]["name"] == "Sprint 01"

    sprint_id = created.json()["id"]
    owner_id = project["owner_id"]
    holiday = client.post(
        f"/projects/{project['id']}/holidays",
        headers=headers,
        json={
            "member_id": owner_id,
            "start_date": "2026-09-10",
            "end_date": "2026-09-11",
        },
    )
    assert holiday.status_code == 201
    work_log = client.post(
        f"/projects/{project['id']}/work-logs",
        headers=headers,
        json={
            "sprint_id": sprint_id,
            "member_id": owner_id,
            "title": "Project API",
            "story_points": 5,
            "hours_worked": 12,
        },
    )
    assert work_log.status_code == 201
    summary = client.get(
        f"/projects/{project['id']}/sprints/{sprint_id}/summary",
        headers=headers,
    )
    assert summary.status_code == 200
    # Nothing on the board is done yet, so no points are complete.
    assert summary.json()["completed_story_points"] == 0

    issue = client.post(
        f"/projects/{project['id']}/issues",
        headers=headers,
        json={
            "sprint_id": sprint_id,
            "title": "Project issue",
            "story_points": 3,
            "assignee_id": owner_id,
        },
    )
    assert issue.status_code == 201
    updated_issue = client.patch(
        f"/projects/{project['id']}/issues/{issue.json()['id']}",
        headers=headers,
        json={"status": "done"},
    )
    assert updated_issue.status_code == 200
    assert updated_issue.json()["status"] == "done"
    assert updated_issue.json()["completed_on"] is not None
    # Completing the story is what moves the sprint total.
    done_summary = client.get(
        f"/projects/{project['id']}/sprints/{sprint_id}/summary", headers=headers
    ).json()
    assert done_summary["completed_story_points"] == 3


def test_member_invited_after_a_sprint_started_can_work_in_it() -> None:
    client = TestClient(app)
    _, owner_token = auth(client, "Lead", "late-owner@example.com")
    joiner, joiner_token = auth(client, "Late Joiner", "late-joiner@example.com")
    owner_headers = {"Authorization": f"Bearer {owner_token}"}
    joiner_headers = {"Authorization": f"Bearer {joiner_token}"}
    project = client.post(
        "/projects", headers=owner_headers, json={"name": "Atlas", "key": "ATL"}
    ).json()
    sprint = client.post(
        f"/projects/{project['id']}/sprints",
        headers=owner_headers,
        json={
            "name": "Sprint 6",
            "start_date": "2026-09-07",
            "end_date": "2026-09-18",
            "committed_story_points": 20,
        },
    ).json()

    # The sprint already exists when the invitation is accepted.
    invitation = client.post(
        f"/projects/{project['id']}/invitations",
        headers=owner_headers,
        json={"email": "late-joiner@example.com"},
    ).json()
    client.post(f"/invitations/{invitation['id']}/accept", headers=joiner_headers)

    assert (
        client.post(
            f"/projects/{project['id']}/issues",
            headers=owner_headers,
            json={"sprint_id": sprint["id"], "title": "Onboard task", "assignee_id": joiner["id"]},
        ).status_code
        == 201
    )
    assert (
        client.post(
            f"/projects/{project['id']}/work-logs",
            headers=joiner_headers,
            json={
                "sprint_id": sprint["id"],
                "member_id": joiner["id"],
                "title": "First PR",
                "story_points": 3,
                "hours_worked": 6,
            },
        ).status_code
        == 201
    )

    summary = client.get(
        f"/projects/{project['id']}/sprints/{sprint['id']}/summary", headers=owner_headers
    ).json()
    assert {member["member_name"] for member in summary["members"]} == {"Lead", "Late Joiner"}
    assert summary["total_hours_worked"] == 6


def test_project_work_logs_are_listed_for_members_only() -> None:
    client = TestClient(app)
    owner, owner_token = auth(client, "Owner", "logs-owner@example.com")
    _, outsider_token = auth(client, "Outsider", "logs-outsider@example.com")
    headers = {"Authorization": f"Bearer {owner_token}"}
    project = client.post("/projects", headers=headers, json={"name": "Logs", "key": "LOG"}).json()
    sprint = client.post(
        f"/projects/{project['id']}/sprints",
        headers=headers,
        json={
            "name": "Sprint 1",
            "start_date": "2026-09-07",
            "end_date": "2026-09-18",
            "committed_story_points": 20,
        },
    ).json()
    client.post(
        f"/projects/{project['id']}/work-logs",
        headers=headers,
        json={
            "sprint_id": sprint["id"],
            "member_id": owner["id"],
            "title": "API foundations",
            "story_points": 5,
            "hours_worked": 30,
        },
    )

    listed = client.get(f"/projects/{project['id']}/work-logs", headers=headers)
    assert listed.status_code == 200
    assert [log["title"] for log in listed.json()] == ["API foundations"]
    assert listed.json()[0]["sprint_id"] == sprint["id"]

    assert client.get(f"/projects/{project['id']}/work-logs").status_code == 401
    assert (
        client.get(
            f"/projects/{project['id']}/work-logs",
            headers={"Authorization": f"Bearer {outsider_token}"},
        ).status_code
        == 404
    )


def test_project_work_logs_use_stable_database_pages() -> None:
    client = TestClient(app)
    owner, token = auth(client, "Log Pager", "log-pager@example.com")
    headers = {"Authorization": f"Bearer {token}"}
    project = client.post(
        "/projects", headers=headers, json={"name": "Log pages", "key": "LP"}
    ).json()
    sprint = client.post(
        f"/projects/{project['id']}/sprints",
        headers=headers,
        json={
            "name": "Sprint 1",
            "start_date": "2026-09-07",
            "end_date": "2026-09-18",
            "committed_story_points": 20,
        },
    ).json()
    for index in range(3):
        created = client.post(
            f"/projects/{project['id']}/work-logs",
            headers=headers,
            json={
                "sprint_id": sprint["id"],
                "member_id": owner["id"],
                "title": f"Log {index}",
                "hours_worked": 1,
                "logged_at": f"2026-09-0{index + 7}T12:00:00Z",
            },
        )
        assert created.status_code == 201

    page = client.get(
        f"/projects/{project['id']}/work-logs",
        headers=headers,
        params={"limit": 2, "offset": 1},
    )

    assert page.status_code == 200
    assert page.headers["x-total-count"] == "3"
    assert [row["title"] for row in page.json()] == ["Log 1", "Log 0"]


def test_project_work_logs_exclude_other_projects() -> None:
    client = TestClient(app)
    owner, token = auth(client, "Owner", "two-projects@example.com")
    headers = {"Authorization": f"Bearer {token}"}
    for key in ("ONE", "TWO"):
        created = client.post("/projects", headers=headers, json={"name": key, "key": key}).json()
        sprint = client.post(
            f"/projects/{created['id']}/sprints",
            headers=headers,
            json={
                "name": f"{key} sprint",
                "start_date": "2026-09-07",
                "end_date": "2026-09-18",
                "committed_story_points": 20,
            },
        ).json()
        client.post(
            f"/projects/{created['id']}/work-logs",
            headers=headers,
            json={
                "sprint_id": sprint["id"],
                "member_id": owner["id"],
                "title": f"{key} work",
                "story_points": 1,
                "hours_worked": 1,
            },
        )
        if key == "ONE":
            first = created

    assert [
        log["title"]
        for log in client.get(f"/projects/{first['id']}/work-logs", headers=headers).json()
    ] == ["ONE work"]


def test_project_issues_span_every_sprint_but_not_other_projects() -> None:
    client = TestClient(app)
    owner, token = auth(client, "Owner", "all-issues@example.com")
    headers = {"Authorization": f"Bearer {token}"}

    def sprint_with_story(project_id: str, name: str, start: str, title: str) -> None:
        sprint = client.post(
            f"/projects/{project_id}/sprints",
            headers=headers,
            json={
                "name": name,
                "start_date": start,
                "end_date": start[:-2] + str(int(start[-2:]) + 4).zfill(2),
                "committed_story_points": 20,
            },
        ).json()
        client.post(
            f"/projects/{project_id}/issues",
            headers=headers,
            json={"sprint_id": sprint["id"], "title": title, "story_points": 5},
        )

    first = client.post("/projects", headers=headers, json={"name": "A", "key": "AAA"}).json()
    second = client.post("/projects", headers=headers, json={"name": "B", "key": "BBB"}).json()
    sprint_with_story(first["id"], "Sprint 1", "2026-09-07", "One")
    sprint_with_story(first["id"], "Sprint 2", "2026-09-14", "Two")
    sprint_with_story(second["id"], "Other", "2026-09-07", "Elsewhere")

    listed = client.get(f"/projects/{first['id']}/issues", headers=headers)
    assert sorted(issue["title"] for issue in listed.json()) == ["One", "Two"]
    assert client.get(f"/projects/{first['id']}/issues").status_code == 401


def test_a_demo_workspace_has_something_on_every_screen() -> None:
    client = TestClient(app)
    signup = client.post(
        "/auth/signup",
        json={
            "name": "Ada",
            "email": "demo-user@example.com",
            "password": "correct horse battery staple",
        },
    ).json()
    headers = {"Authorization": f"Bearer {signup['access_token']}"}
    today = datetime.now(UTC).date()

    project = client.post("/projects/demo", headers=headers).json()
    base = f"/projects/{project['id']}"
    sprints = client.get(f"{base}/sprints", headers=headers).json()
    running = [s for s in sprints if not s["closed_at"]]

    assert len(client.get(f"{base}/members", headers=headers).json()) == 4
    # A sprint running today, and enough history behind it to forecast from.
    assert len(running) == 1
    assert running[0]["start_date"] <= today.isoformat() <= running[0]["end_date"]
    assert client.get(f"{base}/forecast", headers=headers).json()["confidence"] != "none"
    standup = client.get(f"{base}/sprints/{running[0]['id']}/standup", headers=headers).json()
    assert standup["people"]
    assert len(client.get(f"{base}/memories", headers=headers).json()) == 4
    assert client.get(f"{base}/work-entries", headers=headers).json()
    # The demo's journal covers the last few weeks, which in January is last year.
    reviews = [
        client.get(
            f"{base}/members/{signup['user']['id']}/review?period={year}", headers=headers
        ).json()
        for year in (today.year - 1, today.year)
    ]
    assert sum(review["entries_logged"] for review in reviews) == 12
    # A second demo does not collide with the first.
    assert client.post("/projects/demo", headers=headers).json()["key"] == "DEMO1"
