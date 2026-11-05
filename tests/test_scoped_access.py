from datetime import UTC, datetime
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient

from app.auth import create_access_token
from app.company_models import Policy
from app.main import app
from app.models import Member, Organization, Project
from app.store import store


@pytest.fixture
def workspace():
    ids = {role: uuid4() for role in ("admin", "manager", "lead", "member", "peer")}
    for role, person in ids.items():
        store.add_user({"id": str(person), "name": role.title(), "email": f"{role}@example.com"})
        store.add_member(Member(id=person, name=role.title(), email=f"{role}@example.com"))
    org = store.save_organization(
        Organization(
            name="Arc",
            owner_id=ids["admin"],
            member_ids=list(ids.values()),
            admin_ids=[ids["admin"]],
        )
    )
    project = store.add_project(
        Project(
            name="Atlas",
            key="ATL",
            owner_id=ids["admin"],
            member_ids=list(ids.values()),
            lead_ids=[ids["lead"]],
            manager_ids=[ids["manager"]],
            reporting_lines={str(ids["member"]): ids["manager"]},
            organization_id=org.id,
            access_policy=2,
        )
    )
    headers = {
        role: {"Authorization": f"Bearer {create_access_token(person)}"}
        for role, person in ids.items()
    }
    return TestClient(app), project, ids, headers


def test_planning_profile_changes_require_self_or_delivery_lead(workspace):
    client, project, ids, headers = workspace
    path = f"/projects/{project.id}/members/{ids['member']}"
    for role in ("manager", "peer"):
        assert (
            client.patch(path, headers=headers[role], json={"skills": "Override"}).status_code
            == 403
        )
    assert (
        client.patch(path, headers=headers["lead"], json={"skills": "Postgres"}).status_code == 200
    )
    assert client.patch(path, headers=headers["member"], json={"skills": ""}).status_code == 200


def test_people_access_is_relationship_based_not_a_role_hierarchy(workspace):
    client, project, ids, headers = workspace
    path = f"/projects/{project.id}/members/{ids['member']}/review?period={datetime.now(UTC).year}"
    assert client.get(path, headers=headers["member"]).status_code == 200
    assert client.get(path, headers=headers["manager"]).status_code == 200
    for role in ("admin", "lead", "peer"):
        assert client.get(path, headers=headers[role]).status_code == 403
    assert (
        client.get(
            f"/projects/{project.id}/review?period={datetime.now(UTC).year}",
            headers=headers["manager"],
        ).status_code
        == 200
    )
    assert (
        client.get(
            f"/projects/{project.id}/review?period={datetime.now(UTC).year}",
            headers=headers["admin"],
        ).status_code
        == 403
    )


def test_drafts_are_private_and_only_assigned_manager_can_publish(workspace):
    client, project, ids, headers = workspace
    path = f"/projects/{project.id}/members/{ids['member']}/reviews/{datetime.now(UTC).year}"
    assert client.post(path, headers=headers["manager"]).status_code == 200
    draft = client.patch(
        path, headers=headers["manager"], json={"lead_comment": "Excellent mentoring"}
    ).json()
    assert draft["manager_draft"] == "Excellent mentoring" and not draft["lead_comment"]
    member = client.get(path.rsplit("/", 1)[0], headers=headers["member"]).json()[0]
    assert member["manager_draft"] == "" and member["manager_draft_by"] is None
    exported = client.get("/auth/me/export", headers=headers["member"]).json()
    assert "Excellent mentoring" not in str(exported)
    for role in ("member", "lead", "admin", "peer"):
        assert client.post(path + "/publish", headers=headers[role]).status_code == 403
    published = client.post(path + "/publish", headers=headers["manager"]).json()
    assert published["lead_comment"] == "Excellent mentoring" and published["feedback_version"] == 1
    assert client.post(path + "/publish", headers=headers["manager"]).status_code == 409
    member = client.get(path.rsplit("/", 1)[0], headers=headers["member"]).json()[0]
    assert member["feedback_history"][0]["text"] == "Excellent mentoring"
    assert (
        client.patch(
            path,
            headers=headers["member"],
            json={"self_review": "Thanks", "lead_comment": "Forged"},
        ).status_code
        == 403
    )
    assert (
        client.get(path.rsplit("/", 1)[0], headers=headers["member"]).json()[0]["self_review"] == ""
    )


def test_admin_assigns_combined_roles_and_prevents_cycles_and_self_promotion(workspace):
    client, project, ids, headers = workspace
    path = f"/projects/{project.id}/members/{ids['lead']}/access"
    body = {"lead": True, "manager": True, "reports_to": ids["manager"].hex}
    assert client.put(path, headers=headers["lead"], json=body).status_code == 403
    assert client.put(path, headers=headers["admin"], json=body).status_code == 200
    roles = client.get(f"/projects/{project.id}/access", headers=headers["lead"]).json()["roles"]
    assert "lead" in roles and "manager" in roles
    cycle = f"/projects/{project.id}/members/{ids['manager']}/access"
    assert (
        client.put(
            cycle,
            headers=headers["admin"],
            json={"lead": False, "manager": True, "reports_to": str(ids["lead"])},
        ).status_code
        == 400
    )
    myself = f"/projects/{project.id}/members/{ids['admin']}/access"
    assert (
        client.put(
            myself, headers=headers["admin"], json={"lead": True, "manager": True}
        ).status_code
        == 403
    )
    assert store.get_project(project.id).reporting_lines.get(str(ids["manager"])) is None


def test_role_change_rechecks_token_revocation_inside_atomic_write(workspace, monkeypatch):
    client, project, ids, headers = workspace
    original_atomic = store.atomic
    revoked = False

    def revoke_then_run(callback):
        nonlocal revoked
        if not revoked:
            revoked = True
            account = store.get_user(ids["admin"])
            account["token_version"] = str(int(account.get("token_version", "1")) + 1)
            store.add_user(account)
        return original_atomic(callback)

    monkeypatch.setattr(store, "atomic", revoke_then_run)
    response = client.put(
        f"/projects/{project.id}/members/{ids['member']}/access",
        headers=headers["admin"],
        json={"lead": True, "manager": True},
    )

    assert response.status_code == 401
    current = store.get_project(project.id)
    assert ids["member"] not in current.lead_ids
    assert ids["member"] not in current.manager_ids


def test_project_settings_recheck_token_revocation_inside_atomic_write(workspace, monkeypatch):
    client, project, ids, headers = workspace
    original_atomic = store.atomic
    revoked = False

    def revoke_then_run(callback):
        nonlocal revoked
        if not revoked:
            revoked = True
            account = store.get_user(ids["lead"])
            account["token_version"] = str(int(account.get("token_version", "1")) + 1)
            store.add_user(account)
        return original_atomic(callback)

    monkeypatch.setattr(store, "atomic", revoke_then_run)
    response = client.patch(
        f"/projects/{project.id}", headers=headers["lead"], json={"name": "Changed"}
    )

    assert response.status_code == 401
    assert store.get_project(project.id).name == "Atlas"


def test_project_access_supports_bounded_direct_report_pages(workspace):
    client, project, ids, headers = workspace
    project.manager_ids = [ids["manager"]]
    project.reporting_lines = {
        str(ids["lead"]): ids["manager"],
        str(ids["member"]): ids["manager"],
    }
    store.save_project(project)

    page = client.get(
        f"/projects/{project.id}/access?offset=1&limit=1",
        headers=headers["manager"],
    )

    assert page.status_code == 200
    assert page.headers["x-direct-reports-total-count"] == "2"
    assert page.json()["direct_reports"] == [str(ids["member"])]


def test_reassignment_revokes_former_manager_and_does_not_share_their_draft(workspace):
    client, project, ids, headers = workspace
    base = f"/projects/{project.id}/members"
    review = f"{base}/{ids['member']}/reviews/{datetime.now(UTC).year}"
    client.post(review, headers=headers["manager"])
    client.patch(review, headers=headers["manager"], json={"lead_comment": "Old private draft"})
    client.put(
        f"{base}/{ids['lead']}/access",
        headers=headers["admin"],
        json={"lead": True, "manager": True},
    )
    client.put(
        f"{base}/{ids['member']}/access",
        headers=headers["admin"],
        json={"lead": False, "manager": False, "reports_to": str(ids["lead"])},
    )
    assert client.get(review.rsplit("/", 1)[0], headers=headers["manager"]).status_code == 403
    new = client.get(review.rsplit("/", 1)[0], headers=headers["lead"]).json()[0]
    assert new["manager_draft"] == ""
    assert client.post(review + "/publish", headers=headers["lead"]).status_code == 409


def test_personal_leave_requires_manager_approval_and_never_self_approval(workspace):
    client, project, ids, headers = workspace
    org = store.get_organization(project.organization_id)
    store.save_workspace_record(
        "company_policies",
        Policy(id=org.id, organization_id=org.id, leave_requests_enabled=True),
    )
    base = f"/projects/{project.id}"
    body = {
        "member_id": str(ids["member"]),
        "start_date": "2026-12-01",
        "end_date": "2026-12-02",
        "reason": "Personal appointment",
    }
    request = client.post(base + "/leave-requests", headers=headers["member"], json=body).json()
    assert not store.get_project_holidays(project)
    decision = f"{base}/leave-requests/{request['id']}/decision"
    for role in ("member", "admin", "lead"):
        assert (
            client.post(decision, headers=headers[role], json={"decision": "approve"}).status_code
            == 403
        )
    project.member_ids.remove(ids["peer"])
    store.save_project(project)
    assert (
        client.post(decision, headers=headers["peer"], json={"decision": "approve"}).status_code
        == 404
    )
    project.member_ids.append(ids["peer"])
    store.save_project(project)
    assert client.get(base + "/leave-requests", headers=headers["admin"]).json() == []
    assert (
        client.post(decision, headers=headers["manager"], json={"decision": "approve"}).status_code
        == 200
    )
    assert len(store.get_project_holidays(project)) == 1
    assert (
        client.post(decision, headers=headers["manager"], json={"decision": "approve"}).status_code
        == 409
    )
    public = client.get(base + "/holidays", headers=headers["peer"]).json()[0]
    assert public["reason"] == "Leave"


def test_only_org_admin_assigns_holidays_and_request_cancel_restores_capacity(workspace):
    client, project, ids, headers = workspace
    org = store.get_organization(project.organization_id)
    store.save_workspace_record(
        "company_policies",
        Policy(id=org.id, organization_id=org.id, leave_requests_enabled=True),
    )
    base = f"/projects/{project.id}"
    body = {
        "member_id": None,
        "start_date": "2026-12-25",
        "end_date": "2026-12-25",
        "reason": "Team holiday",
    }
    assert client.post(base + "/holidays", headers=headers["lead"], json=body).status_code == 403
    holiday = client.post(base + "/holidays", headers=headers["admin"], json=body).json()
    assert (
        client.delete(base + "/holidays/" + holiday["id"], headers=headers["member"]).status_code
        == 403
    )
    body["member_id"] = str(ids["member"])
    request = client.post(base + "/leave-requests", headers=headers["member"], json=body).json()
    client.post(
        f"{base}/leave-requests/{request['id']}/decision",
        headers=headers["manager"],
        json={"decision": "approve"},
    )
    assert len(store.get_project_holidays(project)) == 2
    assert (
        client.delete(
            f"{base}/leave-requests/{request['id']}", headers=headers["member"]
        ).status_code
        == 204
    )
    assert len(store.get_project_holidays(project)) == 1


def test_recognition_is_private_until_recipient_shares_it(workspace):
    client, project, ids, headers = workspace
    path = f"/projects/{project.id}/recognitions"
    body = {"member_id": str(ids["member"]), "message": "Made onboarding clear", "kind": "craft"}
    assert client.post(path, headers=headers["member"], json=body).status_code == 403
    recognition = client.post(path, headers=headers["lead"], json=body).json()
    assert client.get(path, headers=headers["member"]).json()[0]["message"] == body["message"]
    assert client.get(path, headers=headers["manager"]).json() == []
    share = f"{path}/{recognition['id']}/share"
    assert client.post(share, headers=headers["lead"]).status_code == 404
    assert client.post(share, headers=headers["member"]).status_code == 200
    assert len(client.get(path, headers=headers["peer"]).json()) == 1


def test_recognitions_support_bounded_pages_and_total_count(workspace):
    client, project, ids, headers = workspace
    path = f"/projects/{project.id}/recognitions"
    for index in range(5):
        response = client.post(
            path,
            headers=headers["lead"],
            json={
                "member_id": str(ids["member"]),
                "message": f"Great work {index}",
                "kind": "craft",
            },
        )
        assert response.status_code == 201

    page = client.get(path, headers=headers["member"], params={"limit": 2, "offset": 2})

    assert page.status_code == 200
    assert page.headers["x-total-count"] == "5"
    assert [row["message"] for row in page.json()] == ["Great work 2", "Great work 1"]


def test_leave_cancellation_rechecks_live_membership_inside_transaction(workspace, monkeypatch):
    client, project, ids, headers = workspace
    base = f"/projects/{project.id}"
    org = store.get_organization(project.organization_id)
    store.save_workspace_record(
        "company_policies",
        Policy(id=org.id, organization_id=org.id, leave_requests_enabled=True),
    )
    request = client.post(
        base + "/leave-requests",
        headers=headers["member"],
        json={
            "member_id": str(ids["member"]),
            "start_date": "2026-12-01",
            "end_date": "2026-12-01",
            "reason": "Appointment",
        },
    ).json()
    original_atomic = store.atomic
    revoked = False

    def revoke_then_run(callback):
        nonlocal revoked
        if not revoked:
            revoked = True
            current = store.get_project(project.id)
            current.member_ids.remove(ids["member"])
            store.save_project(current)
        return original_atomic(callback)

    monkeypatch.setattr(store, "atomic", revoke_then_run)
    response = client.delete(
        f"{base}/leave-requests/{request['id']}", headers=headers["member"]
    )

    assert response.status_code == 404
    assert store.get_leave_request(UUID(request["id"])).status == "pending"


def test_recognition_create_rechecks_live_lead_token_inside_transaction(workspace, monkeypatch):
    client, project, ids, headers = workspace
    original_atomic = store.atomic
    revoked = False

    def revoke_then_run(callback):
        nonlocal revoked
        if not revoked:
            revoked = True
            account = store.get_user(ids["lead"])
            account["token_version"] = str(int(account.get("token_version", "1")) + 1)
            store.add_user(account)
        return original_atomic(callback)

    monkeypatch.setattr(store, "atomic", revoke_then_run)
    response = client.post(
        f"/projects/{project.id}/recognitions",
        headers=headers["lead"],
        json={"member_id": str(ids["member"]), "message": "Good collaboration", "kind": "craft"},
    )

    assert response.status_code == 401
    assert store.get_project_recognitions(project.id) == []


def test_other_organizations_and_projects_cannot_grant_access(workspace):
    client, project, ids, headers = workspace
    outsider = uuid4()
    store.add_user({"id": str(outsider), "name": "Outsider", "email": "out@example.com"})
    authorization = {"Authorization": f"Bearer {create_access_token(outsider)}"}
    assert (
        client.get(f"/organizations/{project.organization_id}", headers=authorization).status_code
        == 404
    )
    assert (
        client.put(
            f"/projects/{project.id}/members/{ids['member']}/access",
            headers=authorization,
            json={"lead": True, "manager": True},
        ).status_code
        == 403
    )


def test_sprint_management_is_exclusive_to_delivery_leads(workspace):
    client, project, ids, headers = workspace
    path = f"/projects/{project.id}/sprints"
    body = {
        "name": "Sprint",
        "start_date": "2026-12-01",
        "end_date": "2026-12-14",
        "committed_story_points": 10,
    }
    for role in ("member", "manager", "peer"):
        assert client.post(path, headers=headers[role], json=body).status_code == 403
    assert client.post(path, headers=headers["lead"], json=body).status_code == 201


def test_private_leave_is_not_imported_from_another_project(workspace):
    from app.models import Holiday

    client, project, ids, headers = workspace
    store.add_holiday(
        Holiday(
            project_id=uuid4(),
            member_id=ids["member"],
            start_date="2026-12-01",
            end_date="2026-12-01",
            reason="Another organization's private leave",
        )
    )
    assert client.get(f"/projects/{project.id}/holidays", headers=headers["manager"]).json() == []
    assert (
        client.put(
            f"/organizations/{project.organization_id}/members/{ids['peer']}/role",
            headers=headers["peer"],
            json={"admin": True},
        ).status_code
        == 403
    )
