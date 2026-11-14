from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient

from app.auth import create_access_token
from app.main import app
from app.models import Holiday, Member, OneOnOne, Organization, Project
from app.store import store


@pytest.fixture
def organization():
    ids = {role: uuid4() for role in ("admin", "member", "lead", "outsider")}
    for role, person in ids.items():
        store.add_user(
            {
                "id": str(person),
                "name": role,
                "email": f"{role}@example.com",
                "password_hash": "private-secret",
            }
        )
        store.add_member(
            Member(
                id=person,
                name=role.title(),
                email=f"{role}@example.com",
                title="Engineer",
                skills="Python",
            )
        )
    org = store.save_organization(
        Organization(
            name="Northstar",
            owner_id=ids["admin"],
            admin_ids=[ids["admin"]],
            member_ids=[ids["admin"], ids["member"], ids["lead"]],
        )
    )
    project = store.add_project(
        Project(
            name="Delivery",
            key="DEL",
            owner_id=ids["lead"],
            member_ids=[ids["lead"], ids["member"]],
            organization_id=org.id,
            access_policy=2,
        )
    )
    other = store.save_organization(
        Organization(
            name="Other",
            owner_id=ids["outsider"],
            member_ids=[ids["outsider"]],
            admin_ids=[ids["outsider"]],
        )
    )
    headers = {
        role: {"Authorization": f"Bearer {create_access_token(person)}"}
        for role, person in ids.items()
    }
    return TestClient(app), org, project, other, ids, headers


def event_payload(**overrides):
    start = (datetime.now(UTC) + timedelta(days=10)).replace(
        hour=10, minute=0, second=0, microsecond=0
    )
    return {
        "id": str(uuid4()),
        "title": "Town hall",
        "starts_at": start.isoformat(),
        "ends_at": (start + timedelta(hours=1)).isoformat(),
        **overrides,
    }


def test_directory_is_admin_only_org_scoped_and_independent_of_project_membership(organization):
    client, org, project, other, ids, headers = organization
    assert ids["admin"] not in project.member_ids
    listing = client.get("/organizations", headers=headers["admin"]).json()
    assert listing == [
        {
            "id": str(org.id),
            "name": "Northstar",
            "admin": True,
            "timesheet_enabled": False,
            "expense_enabled": False,
            "leave_requests_enabled": False,
        }
    ]
    result = client.get(f"/organizations/{org.id}/dashboard", headers=headers["admin"])
    assert result.status_code == 200
    data = result.json()
    assert data["projects"][0]["id"] == str(project.id)
    assert len(data["people"]) == 3
    assert "private-secret" not in result.text and "outsider@example.com" not in result.text
    assert set(data["people"][0]) == {
        "id",
        "name",
        "email",
        "title",
        "skills",
        "avatar",
        "capacity_hours_per_day",
        "admin",
        "finance",
        "projects",
    }
    assert (
        client.get(f"/organizations/{org.id}/dashboard", headers=headers["member"]).status_code
        == 403
    )
    assert (
        client.get(f"/organizations/{org.id}/dashboard", headers=headers["lead"]).status_code == 403
    )
    assert (
        client.get(f"/organizations/{other.id}/dashboard", headers=headers["admin"]).status_code
        == 404
    )
    assert (
        client.get(f"/organizations/{org.id}/feed", headers=headers["outsider"]).status_code == 404
    )


def test_ai_usage_is_organization_admin_only_and_content_free(organization):
    client, org, _project, _other, _ids, headers = organization
    store.reserve_ai_usage(org.id, "organization", input_chars=20, max_output_tokens=30)
    store.settle_ai_usage(org.id, "organization", success=True, elapsed=0.25)

    denied = client.get(f"/organizations/{org.id}/ai-usage", headers=headers["member"])
    assert denied.status_code == 403

    response = client.get(f"/organizations/{org.id}/ai-usage", headers=headers["admin"])
    assert response.status_code == 200
    assert response.headers["X-Total-Count"] == "1"
    assert response.json() == [
        {
            "day": response.json()[0]["day"],
            "requests": 1,
            "reserved_tokens": 35,
            "input_chars": 20,
            "successes": 1,
            "fallbacks": 0,
            "total_latency_ms": 250,
        }
    ]
    assert "prompt" not in response.text and "answer" not in response.text


def test_organization_dashboard_supports_bounded_pages_and_collection_totals(organization):
    client, org, _, _, _, headers = organization
    announcement = client.post(
        f"/organizations/{org.id}/announcements",
        headers=headers["admin"],
        json={"title": "Launch", "message": "Team update"},
    )
    assert announcement.status_code == 201

    page = client.get(
        f"/organizations/{org.id}/dashboard?offset=1&limit=1",
        headers=headers["admin"],
    )

    assert page.status_code == 200
    assert page.headers["x-people-total-count"] == "3"
    assert page.headers["x-projects-total-count"] == "1"
    assert page.headers["x-announcements-total-count"] == "1"
    assert len(page.json()["people"]) == 1
    assert len(page.json()["projects"]) == 0
    assert len(page.json()["announcements"]) == 0


def test_organization_directory_supports_bounded_pages_and_total_count(organization):
    client, org, _, _, ids, headers = organization
    for index in range(5):
        store.save_organization(
            Organization(
                name=f"Northstar {index}",
                owner_id=ids["admin"],
                admin_ids=[ids["admin"]],
                member_ids=[ids["admin"]],
            )
        )

    page = client.get("/organizations", headers=headers["admin"], params={"limit": 2, "offset": 1})

    assert page.status_code == 200
    assert page.headers["x-total-count"] == "6"
    assert [row["name"] for row in page.json()] == ["Northstar 0", "Northstar 1"]


def test_organization_feed_supports_bounded_pages_and_collection_totals(organization):
    client, org, _, _, _, headers = organization
    path = f"/organizations/{org.id}/feed"
    for index in range(5):
        response = client.post(
            f"/organizations/{org.id}/announcements",
            headers=headers["admin"],
            json={"title": f"Announcement {index}", "message": "Details"},
        )
        assert response.status_code == 201

    page = client.get(path, headers=headers["admin"], params={"limit": 2, "offset": 2})

    assert page.status_code == 200
    assert page.headers["x-announcements-total-count"] == "5"
    assert page.headers["x-events-total-count"] == "0"
    assert page.headers["x-time-off-total-count"] == "0"
    assert [item["title"] for item in page.json()["announcements"]] == [
        "Announcement 2",
        "Announcement 1",
    ]


def test_directory_does_not_hide_registered_members_without_work_profiles(organization):
    client, org, _, _, ids, headers = organization
    store.delete_where("members", id=ids["member"])
    response = client.get(f"/organizations/{org.id}/dashboard", headers=headers["admin"])
    assert response.status_code == 200
    person = next(row for row in response.json()["people"] if row["id"] == str(ids["member"]))
    assert person["name"] == "member"
    assert person["capacity_hours_per_day"] is None
    assert "private-secret" not in response.text


def test_announcements_reach_whole_org_and_unconfirmed_send_is_idempotent(organization):
    client, org, _, other, ids, headers = organization
    path = f"/organizations/{org.id}/announcements"
    payload = {"id": str(uuid4()), "title": "Release day", "message": "Thank you, every team."}
    for role in ("member", "lead"):
        assert client.post(path, json=payload, headers=headers[role]).status_code == 403
    first = client.post(path, json=payload, headers=headers["admin"])
    assert first.status_code == 201
    assert client.post(path, json=payload, headers=headers["admin"]).json() == first.json()
    assert (
        client.post(
            path, json={**payload, "message": "Changed"}, headers=headers["admin"]
        ).status_code
        == 409
    )
    assert (
        client.post(
            f"/organizations/{other.id}/announcements", json=payload, headers=headers["outsider"]
        ).status_code
        == 409
    )
    for role in ("member", "lead"):
        feed = client.get(f"/organizations/{org.id}/feed", headers=headers[role]).json()
        assert len(feed["announcements"]) == 1
        assert feed["announcements"][0]["message"] == payload["message"]
    assert (
        client.post(path, json={"title": " ", "message": " "}, headers=headers["admin"]).status_code
        == 422
    )
    assert store.get_organization(org.id).member_ids == [ids["admin"], ids["member"], ids["lead"]]


def test_selected_invites_private_rsvp_authorized_and_calendar_escaped(organization):
    client, org, _, other, ids, headers = organization
    path = f"/organizations/{org.id}/events"
    payload = event_payload(
        audience="selected",
        attendee_ids=[str(ids["member"])],
        title="Workshop, Q&A",
        description="One\nTwo;three",
        location="Room 1",
    )
    assert client.post(path, json=payload, headers=headers["lead"]).status_code == 403
    assert (
        client.post(
            path, json={**payload, "attendee_ids": [str(ids["outsider"])]}, headers=headers["admin"]
        ).status_code
        == 400
    )
    first = client.post(path, json=payload, headers=headers["admin"])
    assert first.status_code == 201
    assert client.post(path, json=payload, headers=headers["admin"]).json() == first.json()
    event = first.json()
    assert event["invited_ids"] == [str(ids["member"])]
    assert (
        client.get(f"/organizations/{org.id}/feed", headers=headers["lead"]).json()["events"] == []
    )
    assert (
        len(
            client.get(f"/organizations/{org.id}/dashboard", headers=headers["admin"]).json()[
                "events"
            ]
        )
        == 1
    )
    response_path = path + f"/{event['id']}/response"
    assert (
        client.put(
            response_path, json={"response": "accepted"}, headers=headers["lead"]
        ).status_code
        == 404
    )
    assert (
        client.put(
            response_path,
            json={"response": "accepted", "member_id": str(ids["lead"])},
            headers=headers["member"],
        ).status_code
        == 422
    )
    saved = client.put(
        response_path, json={"response": "accepted"}, headers=headers["member"]
    ).json()
    assert saved["responses"] == {str(ids["member"]): "accepted"}
    calendar = client.get(path + f"/{event['id']}/calendar", headers=headers["member"])
    assert calendar.status_code == 200
    assert "Workshop\\, Q&A" in calendar.text and "One\\nTwo\\;three" in calendar.text
    assert "member@example.com" not in calendar.text
    assert client.get(path + f"/{event['id']}/calendar", headers=headers["lead"]).status_code == 404
    assert (
        client.get(
            f"/organizations/{other.id}/events/{event['id']}/calendar", headers=headers["outsider"]
        ).status_code
        == 404
    )


def test_conflicts_decline_cancel_and_rereacceptance(organization):
    client, org, _, _, ids, headers = organization
    path = f"/organizations/{org.id}/events"
    payload = event_payload(audience="selected", attendee_ids=[str(ids["member"])])
    first = client.post(path, json=payload, headers=headers["admin"]).json()
    collision = {**payload, "id": str(uuid4()), "title": "Another workshop"}
    blocked = client.post(path, json=collision, headers=headers["admin"])
    assert blocked.status_code == 409 and "Member" in blocked.text
    response = path + f"/{first['id']}/response"
    assert (
        client.put(response, json={"response": "declined"}, headers=headers["member"]).status_code
        == 200
    )
    second = client.post(path, json=collision, headers=headers["admin"])
    assert second.status_code == 201
    assert (
        client.put(response, json={"response": "accepted"}, headers=headers["member"]).status_code
        == 409
    )
    assert (
        client.delete(path + f"/{second.json()['id']}", headers=headers["member"]).status_code
        == 403
    )
    assert (
        client.delete(path + f"/{second.json()['id']}", headers=headers["admin"]).status_code == 204
    )
    assert (
        client.delete(path + f"/{second.json()['id']}", headers=headers["admin"]).status_code == 204
    )
    assert (
        client.put(response, json={"response": "accepted"}, headers=headers["member"]).status_code
        == 200
    )
    cancelled = client.get(path + f"/{second.json()['id']}/calendar", headers=headers["member"])
    assert "STATUS:CANCELLED" in cancelled.text and "SEQUENCE:1" in cancelled.text
    assert (
        client.put(
            path + f"/{second.json()['id']}/response",
            json={"response": "accepted"},
            headers=headers["member"],
        ).status_code
        == 409
    )


def test_leave_and_one_on_one_conflicts_are_private(organization):
    client, org, project, _, ids, headers = organization
    payload = event_payload(audience="selected", attendee_ids=[str(ids["member"])])
    at = datetime.fromisoformat(payload["starts_at"])
    leave = store.add_holiday(
        Holiday(
            project_id=project.id,
            member_id=ids["member"],
            start_date=at.date(),
            end_date=at.date(),
            reason="Private medical reason",
        )
    )
    path = f"/organizations/{org.id}/events"
    blocked = client.post(path, json=payload, headers=headers["admin"])
    assert blocked.status_code == 409 and "medical" not in blocked.text
    store.delete_holiday(leave.id)
    store.save_one_on_one(
        OneOnOne(
            project_id=project.id,
            member_id=ids["member"],
            booked_by=ids["lead"],
            at=at,
            where="Private coaching",
        )
    )
    blocked = client.post(path, json=payload, headers=headers["admin"])
    assert blocked.status_code == 409 and "coaching" not in blocked.text


def test_org_invite_snapshot_validation_and_revocation(organization):
    client, org, _, _, ids, headers = organization
    path = f"/organizations/{org.id}/events"
    payload = event_payload()
    event = client.post(path, json=payload, headers=headers["admin"]).json()
    assert set(event["invited_ids"]) == {str(person) for person in org.member_ids}
    for changes in (
        {"ends_at": payload["starts_at"]},
        {"starts_at": "2030-01-01T10:00:00"},
        {"timezone": "Bad/Zone"},
        {"audience": "selected", "attendee_ids": []},
        {"attendee_ids": [str(ids["member"])]},
    ):
        assert (
            client.post(path, json={**payload, **changes}, headers=headers["admin"]).status_code
            == 422
        )
    org.admin_ids = []
    store.save_organization(org)
    assert (
        client.get(f"/organizations/{org.id}/dashboard", headers=headers["admin"]).status_code
        == 403
    )
    assert client.post(path, json=payload, headers=headers["admin"]).status_code == 403
    org.member_ids.remove(ids["member"])
    store.save_organization(org)
    assert client.get(f"/organizations/{org.id}/feed", headers=headers["member"]).status_code == 404
    assert (
        client.get(path + f"/{event['id']}/calendar", headers=headers["member"]).status_code == 404
    )


def test_account_export_and_erasure_remove_personal_invitation_data(organization):
    from app.auth import hash_password

    client, org, _, _, ids, headers = organization
    stored = store.get_user(ids["member"])
    stored["password_hash"] = hash_password("correct horse battery")
    store.add_user(stored)
    path = f"/organizations/{org.id}/events"
    event = client.post(
        path,
        json=event_payload(audience="selected", attendee_ids=[str(ids["member"])]),
        headers=headers["admin"],
    ).json()
    client.put(
        path + f"/{event['id']}/response", json={"response": "accepted"}, headers=headers["member"]
    )
    exported = client.get("/auth/me/export", headers=headers["member"]).json()
    assert exported["organization_events"][0]["id"] == event["id"]
    erased = client.request(
        "DELETE", "/auth/me", headers=headers["member"], json={"password": "correct horse battery"}
    )
    assert erased.status_code == 204
    remaining = store.get_organization_event(UUID(event["id"]))
    assert remaining.invited_ids == [] and remaining.attendee_ids == []
    assert remaining.responses == {} and remaining.cancelled_at is not None
    assert (
        client.get(f"/organizations/{org.id}/dashboard", headers=headers["admin"]).status_code
        == 200
    )


def test_concurrent_overlapping_invites_cannot_double_book(organization):
    client, org, _, _, ids, headers = organization
    path = f"/organizations/{org.id}/events"
    first = event_payload(audience="selected", attendee_ids=[str(ids["member"])])
    second = {**first, "id": str(uuid4()), "title": "Concurrent event"}
    with ThreadPoolExecutor(max_workers=2) as workers:
        results = list(
            workers.map(
                lambda payload: (
                    client.post(path, json=payload, headers=headers["admin"]).status_code
                ),
                [first, second],
            )
        )
    assert sorted(results) == [201, 409]
    assert len(store.get_organization_events(org.id)) == 1
