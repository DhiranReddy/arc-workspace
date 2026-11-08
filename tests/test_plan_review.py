"""Reviewed plans must still match the work and availability being approved."""

import json
from unittest.mock import patch
from uuid import UUID

import pytest
from fastapi.testclient import TestClient

from app.dependencies import project_today
from app.main import app
from app.models import Memory, MemoryKind, WorkEntry
from app.store import store
from tests.test_sprint_lifecycle import make_issue, make_sprint, workspace


def setup_plan(client):
    headers, project = workspace(client)
    client.patch(
        f"/projects/{project['id']}/members/{project['owner_id']}",
        headers=headers,
        json={"skills": "Payments"},
    )
    sprint = make_sprint(
        client, headers, project, "A deliberate sprint", "2026-10-12", "2026-10-23"
    )
    story = make_issue(client, headers, project, sprint, "Payment recovery", 3)
    base = f"/projects/{project['id']}"
    path = f"{base}/sprints/{sprint['id']}"
    proposal = client.post(f"{path}/plan", headers=headers).json()
    body = {"revision": proposal["revision"], "assignments": proposal["assignments"]}
    return headers, project, sprint, story, base, path, proposal, body


def test_a_fresh_reviewed_plan_assigns_the_expected_versions():
    client = TestClient(app)
    headers, project, sprint, story, base, path, proposal, body = setup_plan(client)
    assert len(proposal["revision"]) == 64
    assert proposal["assignments"][0]["expected_version"] == story["version"]
    body["suggestions"] = [
        {
            "issue_id": story["id"],
            "assignee_id": project["owner_id"],
            "story_points": proposal["assignments"][0]["story_points"],
            "confidence": "medium",
        }
    ]
    accepted = client.post(f"{path}/plan/apply", headers=headers, json=body)
    assert accepted.status_code == 200
    assert accepted.json()[0]["version"] == story["version"] + 1
    memories = client.get(f"{base}/memories", headers=headers).json()
    feedback = next(memory for memory in memories if memory["plan_feedback"])
    assert "1 accepted unchanged" in feedback["summary"]
    assert feedback["plan_feedback"] == {
        "sprint_name": "A deliberate sprint",
        "sprint_id": sprint["id"],
        "accepted_unchanged": 1,
        "owner_changes": 0,
        "estimate_changes": 0,
        "rejected": 0,
        "items": [
            {
                "issue_id": story["id"],
                "suggested_owner_id": project["owner_id"],
                "suggested_points": proposal["assignments"][0]["story_points"],
                "confidence": "medium",
                "applied_owner_id": project["owner_id"],
                "applied_points": proposal["assignments"][0]["story_points"],
            }
        ],
    }


def test_model_abstention_is_returned_for_review_without_mutating_ownership():
    client = TestClient(app)
    headers, _, _, story, base, path, _, _ = setup_plan(client)
    response = {
        "assignments": [
            {
                "issue_id": story["id"],
                "points": 3,
                "assignee_id": None,
                "reason": "No matching skills",
            }
        ]
    }
    with patch("app.planner._ask", return_value=json.dumps(response)):
        preview = client.post(f"{path}/plan", headers=headers)
    assert preview.status_code == 200
    body = preview.json()
    assert body["assignments"] == []
    assert body["unplanned"][0]["issue_id"] == story["id"]
    assert body["unplanned"][0]["expected_version"] == story["version"]
    current = client.get(f"{base}/issues", headers=headers).json()
    assert next(row for row in current if row["id"] == story["id"])["assignee_id"] is None


def test_planner_prompt_contains_only_project_scoped_shared_context():
    client = TestClient(app)
    headers, project, sprint, _, _, path, _, _ = setup_plan(client)
    member_id = UUID(project["owner_id"])
    other_project = client.post(
        "/projects", headers=headers, json={"name": "Private project", "key": "PRV"}
    ).json()
    store.add_memories(
        [
            Memory(
                project_id=UUID(project["id"]),
                member_id=member_id,
                author_id=member_id,
                summary="Shared skill note: payment services",
                kind=MemoryKind.FACT,
            ),
            Memory(
                project_id=UUID(project["id"]),
                member_id=member_id,
                author_id=None,
                summary="Private internal event marker",
                kind=MemoryKind.EVENT,
            ),
            Memory(
                project_id=UUID(other_project["id"]),
                member_id=member_id,
                summary="Foreign project secret marker",
                kind=MemoryKind.FACT,
            ),
        ]
    )
    store.add_work_entries(
        [
            WorkEntry(
                project_id=UUID(project["id"]),
                member_id=member_id,
                day=project_today(store.get_project(UUID(project["id"]))),
                text="Shared recent payment work marker",
                shared=True,
            ),
            WorkEntry(
                project_id=UUID(project["id"]),
                member_id=member_id,
                day=project_today(store.get_project(UUID(project["id"]))),
                text="Private journal secret marker",
                shared=False,
            ),
            WorkEntry(
                project_id=UUID(other_project["id"]),
                member_id=member_id,
                day=project_today(store.get_project(UUID(other_project["id"]))),
                text="Foreign project journal marker",
                shared=True,
            ),
        ]
    )
    captured = {}

    def capture(facts):
        captured.update(json.loads(facts))
        return None

    with patch("app.planner._ask", side_effect=capture):
        response = client.post(f"{path}/plan", headers=headers)

    assert response.status_code == 200
    person = captured["team"][0]
    assert person["notes"] == ["Shared skill note: payment services"]
    assert person["recent_work"] == ["Shared recent payment work marker"]
    prompt = json.dumps(captured)
    for private_marker in (
        "Private internal event marker",
        "Foreign project secret marker",
        "Private journal secret marker",
        "Foreign project journal marker",
    ):
        assert private_marker not in prompt


def test_planner_does_not_return_a_preview_after_project_access_is_removed():
    client = TestClient(app)
    headers, project, _, _, _, path, _, _ = setup_plan(client)

    def revoke_access(_facts):
        current = store.get_project(UUID(project["id"]))
        current.member_ids.remove(current.owner_id)
        store.save_project(current)
        return None

    with patch("app.planner._ask", side_effect=revoke_access):
        response = client.post(f"{path}/plan", headers=headers)

    assert response.status_code == 404


def test_closing_a_sprint_records_outcomes_for_reviewed_suggestions():
    client = TestClient(app)
    headers, project, sprint, story, base, path, proposal, body = setup_plan(client)
    body["suggestions"] = [
        {
            "issue_id": story["id"],
            "assignee_id": project["owner_id"],
            "story_points": proposal["assignments"][0]["story_points"],
            "confidence": "medium",
        }
    ]
    assert client.post(f"{path}/plan/apply", headers=headers, json=body).status_code == 200
    assert client.post(f"{path}/close", headers=headers, json={}).status_code == 200

    memories = client.get(f"{base}/memories", headers=headers).json()
    outcome = next(memory["plan_outcome"] for memory in memories if memory["plan_outcome"])
    assert outcome == {
        "sprint_name": "A deliberate sprint",
        "sprint_id": sprint["id"],
        "reviewed_suggestions": 1,
        "completed": 0,
        "carried_over": 1,
        "reassigned_after_review": 0,
        "estimate_changed_after_review": 0,
    }


@pytest.mark.parametrize(
    "change", ["story", "leave", "capacity", "skills", "sprint", "new_story", "timezone"]
)
def test_changed_planning_facts_reject_the_entire_review_before_writes(change):
    client = TestClient(app)
    headers, project, sprint, story, base, path, _, body = setup_plan(client)
    if change == "story":
        client.patch(
            f"{base}/issues/{story['id']}", headers=headers, json={"title": "Teammate edit"}
        )
    elif change == "leave":
        client.post(
            f"{base}/holidays",
            headers=headers,
            json={
                "member_id": project["owner_id"],
                "start_date": "2026-10-12",
                "end_date": "2026-10-23",
            },
        )
    elif change == "capacity":
        client.patch(
            f"{base}/members/{project['owner_id']}",
            headers=headers,
            json={"capacity_hours_per_day": 2},
        )
    elif change == "skills":
        client.patch(
            f"{base}/members/{project['owner_id']}", headers=headers, json={"skills": "React"}
        )
    elif change == "sprint":
        client.patch(path, headers=headers, json={"end_date": "2026-10-16"})
    elif change == "new_story":
        make_issue(client, headers, project, sprint, "New commitment", 8)
    elif change == "timezone":
        client.patch(base, headers=headers, json={"timezone": "America/Los_Angeles"})
    before = client.get(f"{base}/issues", headers=headers).json()
    activities = client.get(f"{base}/activity", headers=headers).json()
    rejected = client.post(f"{path}/plan/apply", headers=headers, json=body)
    assert rejected.status_code == 409
    assert "out of date" in rejected.json()["detail"]
    assert client.get(f"{base}/issues", headers=headers).json() == before
    assert client.get(f"{base}/activity", headers=headers).json() == activities


def test_edited_overload_requires_an_explicit_override():
    client = TestClient(app)
    headers, project, _, story, base, path, proposal, _ = setup_plan(client)
    body = {
        "revision": proposal["revision"],
        "assignments": [
            {
                "issue_id": story["id"],
                "assignee_id": project["owner_id"],
                "story_points": 20,
                "expected_version": story["version"],
            }
        ],
    }
    rejected = client.post(f"{path}/plan/apply", headers=headers, json=body)
    assert rejected.status_code == 409
    assert "exceeds available time" in rejected.json()["detail"]
    assert client.get(f"{base}/issues", headers=headers).json()[0]["assignee_id"] is None
    body["allow_over_capacity"] = True
    accepted = client.post(f"{path}/plan/apply", headers=headers, json=body)
    assert accepted.status_code == 200
    assert accepted.json()[0]["story_points"] == 20


def test_duplicate_and_finished_stories_cannot_be_applied():
    client = TestClient(app)
    headers, _, _, story, base, path, _, body = setup_plan(client)
    body["assignments"] *= 2
    assert client.post(f"{path}/plan/apply", headers=headers, json=body).status_code == 400
    client.patch(f"{base}/issues/{story['id']}", headers=headers, json={"status": "done"})
    current = client.post(f"{path}/plan", headers=headers).json()
    assert current["assignments"] == []
    assert current["unplanned"] == []
    body["revision"] = current["revision"]
    body["assignments"] = body["assignments"][:1]
    body["assignments"][0].pop("expected_version")
    assert client.post(f"{path}/plan/apply", headers=headers, json=body).status_code == 409


def test_owned_backlog_stories_are_candidates_and_completed_backlog_stories_stay_out():
    client = TestClient(app)
    headers, project, _, _, base, path, _, _ = setup_plan(client)
    waiting = client.post(
        f"{base}/issues",
        headers=headers,
        json={
            "title": "Owned but unscheduled",
            "assignee_id": project["owner_id"],
            "story_points": 2,
        },
    ).json()
    done = client.post(
        f"{base}/issues",
        headers=headers,
        json={
            "title": "Already delivered",
            "status": "done",
            "story_points": 1,
        },
    ).json()
    plan = client.post(f"{path}/plan?include_backlog=true", headers=headers).json()
    candidates = {row["issue_id"] for row in plan["assignments"] + plan["unplanned"]}
    assert waiting["id"] in candidates
    assert done["id"] not in candidates
