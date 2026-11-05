"""Organization calendar permissions, recovery, privacy and planning consistency."""

from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, date, datetime, timedelta
from uuid import UUID, uuid4

import pytest

from app.calculations import member_capacity
from app.models import Holiday, Project, Sprint
from app.planning_review import planning_revision
from app.store import store
from tests.test_organization import event_payload
from tests.test_organization import organization as organization


def time_off_payload(**overrides):
    day = (datetime.now(UTC) + timedelta(days=12)).date()
    return {
        "id": str(uuid4()),
        "label": "Organization holiday",
        "start_date": str(day),
        "end_date": str(day),
        **overrides,
    }


def shift(event, days=1, **overrides):
    return {
        "operation_id": str(uuid4()),
        "expected_revision": event["revision"],
        "starts_at": (
            datetime.fromisoformat(event["starts_at"]) + timedelta(days=days)
        ).isoformat(),
        "ends_at": (datetime.fromisoformat(event["ends_at"]) + timedelta(days=days)).isoformat(),
        **overrides,
    }


def test_organization_event_booking_rechecks_live_token_before_write(organization, monkeypatch):
    client, org, _, _, ids, headers = organization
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
    response = client.post(
        f"/organizations/{org.id}/events",
        json=event_payload(),
        headers=headers["admin"],
    )

    assert response.status_code == 401
    assert store.get_organization_events(org.id) == []


def test_time_off_role_scope_private_audience_and_export(organization):
    client, org, project, other, ids, headers = organization
    base = f"/organizations/{org.id}/time-off"
    payload = time_off_payload(
        member_ids=[str(ids["member"]), str(ids["admin"])], label="Private assigned leave"
    )
    assert client.post(base, json=payload, headers=headers["member"]).status_code == 403
    assert client.post(base, json=payload, headers=headers["outsider"]).status_code == 404
    assert client.post(base, json=payload, headers=headers["admin"]).status_code == 201
    assert client.get(base, headers=headers["lead"]).json() == []
    own = client.get(base, headers=headers["member"]).json()
    assert own[0]["member_ids"] == [str(ids["member"])]
    assert own[0]["label"] == "Private assigned leave"
    assert (
        client.get(f"/organizations/{org.id}/feed", headers=headers["lead"]).json()["time_off"]
        == []
    )
    exported = client.get("/auth/me/export", headers=headers["member"]).json()
    assert exported["organization_time_off"] == own
    projected = store.get_project_holidays(project)
    assert projected[0].reason == "Assigned time off"
    assert projected[0].source == "organization" and str(projected[0].id) != payload["id"]
    assert client.delete(f"{base}/{payload['id']}", headers=headers["member"]).status_code == 403
    assert (
        client.delete(
            f"/organizations/{other.id}/time-off/{payload['id']}", headers=headers["outsider"]
        ).status_code
        == 404
    )


def test_time_off_listing_supports_bounded_pages_and_total_count(organization):
    client, org, _, _, ids, headers = organization
    base = f"/organizations/{org.id}/time-off"
    for index in range(5):
        response = client.post(
            base,
            json=time_off_payload(
                label=f"Company day {index}",
                member_ids=[str(ids["member"])],
                start_date=str((datetime.now(UTC) + timedelta(days=20 + index)).date()),
                end_date=str((datetime.now(UTC) + timedelta(days=20 + index)).date()),
            ),
            headers=headers["admin"],
        )
        assert response.status_code == 201

    page = client.get(base, headers=headers["member"], params={"limit": 2, "offset": 2})

    assert page.status_code == 200
    assert page.headers["x-total-count"] == "5"
    assert [row["label"] for row in page.json()] == ["Company day 2", "Company day 3"]


def test_time_off_create_rechecks_live_admin_token_inside_transaction(organization, monkeypatch):
    client, org, _, _, ids, headers = organization
    base = f"/organizations/{org.id}/time-off"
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
    response = client.post(base, json=time_off_payload(), headers=headers["admin"])

    assert response.status_code == 401
    assert store.workspace_records("organization_time_off", organization_id=org.id) == []


def test_time_off_delete_rechecks_live_admin_role_inside_transaction(organization, monkeypatch):
    client, org, _, _, ids, headers = organization
    base = f"/organizations/{org.id}/time-off"
    payload = time_off_payload()
    assert client.post(base, json=payload, headers=headers["admin"]).status_code == 201
    original_atomic = store.atomic
    revoked = False

    def revoke_then_run(callback):
        nonlocal revoked
        if not revoked:
            revoked = True
            current = store.get_organization(org.id)
            current.admin_ids.remove(ids["admin"])
            store.save_organization(current)
        return original_atomic(callback)

    monkeypatch.setattr(store, "atomic", revoke_then_run)
    response = client.delete(f"{base}/{payload['id']}", headers=headers["admin"])

    assert response.status_code == 403
    assert store.workspace_records(
        "organization_time_off", id=UUID(payload["id"]), organization_id=org.id
    )


def test_time_off_idempotency_cancel_and_future_members(organization):
    client, org, project, _, ids, headers = organization
    base = f"/organizations/{org.id}/time-off"
    payload = time_off_payload()
    with ThreadPoolExecutor(max_workers=2) as executor:
        results = list(
            executor.map(
                lambda _: client.post(base, json=payload, headers=headers["admin"]), range(2)
            )
        )
    assert [r.status_code for r in results] == [201, 201]
    assert len(store.workspace_records("organization_time_off")) == 1
    assert (
        client.post(
            base, json={**payload, "label": "Different"}, headers=headers["admin"]
        ).status_code
        == 409
    )
    org.member_ids.append(ids["outsider"])
    store.save_organization(org)
    assert len(client.get(base, headers=headers["outsider"]).json()) == 1
    assert store.get_project_holidays(project)[0].member_id is None
    for _ in range(2):
        assert client.delete(f"{base}/{payload['id']}", headers=headers["admin"]).status_code == 204
    assert store.get_project_holidays(project) == []
    # An exact retry confirms the original record, without resurrecting cancelled time off.
    assert (
        client.post(base, json=payload, headers=headers["admin"]).json()["cancelled_at"] is not None
    )


@pytest.mark.parametrize(
    "changes",
    [
        {"member_ids": []},
        {"half_day": True, "end_date": "2040-01-01"},
        {"timezone": "Not/AZone"},
        {"label": "   "},
        {"start_date": "2020-01-01", "end_date": "2020-01-01"},
    ],
)
def test_time_off_validation(organization, changes):
    client, org, _, _, _, headers = organization
    payload = {**time_off_payload(), **changes}
    assert (
        client.post(
            f"/organizations/{org.id}/time-off", json=payload, headers=headers["admin"]
        ).status_code
        == 422
    )
    assert store.workspace_records("organization_time_off") == []


def test_time_off_blocks_no_project_members_and_half_days(organization):
    client, org, _, _, ids, headers = organization
    payload = event_payload(attendee_ids=[str(ids["admin"])], audience="selected")
    day = payload["starts_at"][:10]
    time_off = {
        **time_off_payload(member_ids=[str(ids["admin"])]),
        "start_date": day,
        "end_date": day,
        "half_day": True,
    }
    assert (
        client.post(
            f"/organizations/{org.id}/time-off", json=time_off, headers=headers["admin"]
        ).status_code
        == 201
    )
    assert (
        client.post(
            f"/organizations/{org.id}/events", json=payload, headers=headers["admin"]
        ).status_code
        == 409
    )


def test_shared_time_off_and_inherited_leave_deduplicate_capacity_and_revision(organization):
    client, org, project, other, ids, headers = organization
    target = store.add_project(
        Project(
            name="Other workspace",
            key="OTH",
            organization_id=org.id,
            owner_id=ids["lead"],
            member_ids=[ids["member"], ids["lead"]],
            access_policy=2,
        )
    )
    monday = date(2030, 2, 4)
    sprint = Sprint(
        project_id=target.id,
        name="Week",
        start_date=monday,
        end_date=monday + timedelta(days=4),
        committed_story_points=1,
    )
    member = store.get_member(ids["member"])
    initial = planning_revision(target, sprint, [member], [], [], [], monday)
    original = store.add_holiday(
        Holiday(
            project_id=project.id,
            member_id=member.id,
            start_date=monday,
            end_date=monday,
            reason="Private medical reason",
        )
    )
    inherited = store.get_project_holidays(target)
    assert len(inherited) == 1 and inherited[0].reason == "Unavailable"
    assert inherited[0].id != original.id and inherited[0].source == "availability"
    assert (
        client.delete(
            f"/projects/{target.id}/holidays/{original.id}", headers=headers["lead"]
        ).status_code
        == 404
    )
    payload = {**time_off_payload(), "start_date": str(monday), "end_date": str(monday)}
    assert (
        client.post(
            f"/organizations/{org.id}/time-off", json=payload, headers=headers["admin"]
        ).status_code
        == 201
    )
    holidays = store.get_project_holidays(target)
    assert member_capacity(sprint, member, holidays) == (5, 1, 32)
    assert initial != planning_revision(target, sprint, [member], holidays, [], [], monday)
    # Other organizations do not receive even anonymous calendar records.
    target.organization_id = other.id
    store.save_project(target)
    assert store.get_project_holidays(target) == []


def test_reschedule_revision_rsvp_calendar_and_inbox(organization):
    client, org, _, _, ids, headers = organization
    base = f"/organizations/{org.id}/events"
    event = client.post(base, json=event_payload(), headers=headers["admin"]).json()
    path = f"{base}/{event['id']}"
    key = f"invite:{event['id']}"
    assert (
        client.post(
            "/auth/me/actions/read", json={"keys": [key]}, headers=headers["member"]
        ).status_code
        == 200
    )
    assert (
        client.put(
            path + "/response",
            json={"response": "accepted", "expected_revision": 0},
            headers=headers["member"],
        ).status_code
        == 200
    )
    payload = shift(event)
    assert (
        client.post(path + "/reschedule", json=payload, headers=headers["member"]).status_code
        == 403
    )
    result = client.post(path + "/reschedule", json=payload, headers=headers["admin"])
    assert result.status_code == 200, result.text
    changed = result.json()
    assert changed["revision"] == 1 and changed["responses"] == {}
    assert changed["invited_ids"] == event["invited_ids"]
    assert (
        client.put(
            path + "/response",
            json={"response": "accepted", "expected_revision": 0},
            headers=headers["member"],
        ).status_code
        == 409
    )
    inbox = client.get("/auth/me/actions", headers=headers["member"]).json()["items"]
    assert any(row["key"] == key + ":1" and not row["read"] for row in inbox)
    ics = client.get(path + "/calendar", headers=headers["member"]).text
    assert f"UID:{event['id']}@arc" in ics and "SEQUENCE:1" in ics
    assert client.delete(path, headers=headers["admin"]).status_code == 204
    assert "SEQUENCE:2" in client.get(path + "/calendar", headers=headers["member"]).text
    # Stored response is a snapshot, not the now-cancelled in-memory event.
    assert (
        client.post(path + "/reschedule", json=payload, headers=headers["admin"]).json() == changed
    )


def test_reschedule_cas_exact_retry_and_revoked_admin(organization):
    client, org, _, _, ids, headers = organization
    base = f"/organizations/{org.id}/events"
    event = client.post(base, json=event_payload(), headers=headers["admin"]).json()
    path = f"{base}/{event['id']}/reschedule"
    payloads = [shift(event), shift(event, days=2)]
    with ThreadPoolExecutor(max_workers=2) as executor:
        replies = list(
            executor.map(lambda p: client.post(path, json=p, headers=headers["admin"]), payloads)
        )
    assert sorted(r.status_code for r in replies) == [200, 409]
    index = next(i for i, r in enumerate(replies) if r.status_code == 200)
    payload, result = payloads[index], replies[index].json()
    assert client.post(path, json=payload, headers=headers["admin"]).json() == result
    assert (
        client.post(
            path, json={**payload, "timezone": "Asia/Kolkata"}, headers=headers["admin"]
        ).status_code
        == 409
    )
    fresh = store.get_organization(org.id)
    fresh.admin_ids = []
    store.save_organization(fresh)
    assert client.post(path, json=payload, headers=headers["admin"]).status_code == 403


def test_reschedule_rollback_and_conflicts(organization, monkeypatch):
    client, org, _, _, _, headers = organization
    base = f"/organizations/{org.id}/events"
    event = client.post(base, json=event_payload(), headers=headers["admin"]).json()
    path = f"{base}/{event['id']}/reschedule"
    payload = shift(event)
    original = store.save_workspace_record

    def fail(collection, record):
        if collection == "organization_operations":
            raise RuntimeError("Receipt write failed")
        return original(collection, record)

    monkeypatch.setattr(store, "save_workspace_record", fail)
    failed = client.post(path, json=payload, headers=headers["admin"])
    assert failed.status_code == 500
    assert failed.json() == {"detail": "Internal server error", "outcome": "unknown"}
    assert failed.headers.get("x-request-id")
    assert store.get_organization_event(UUID(event["id"])).model_dump(mode="json") == event
    assert store.workspace_records("organization_operations") == []
    monkeypatch.setattr(store, "save_workspace_record", original)
    holiday = {
        **time_off_payload(),
        "start_date": payload["starts_at"][:10],
        "end_date": payload["starts_at"][:10],
    }
    assert (
        client.post(
            f"/organizations/{org.id}/time-off", json=holiday, headers=headers["admin"]
        ).status_code
        == 201
    )
    assert client.post(path, json=payload, headers=headers["admin"]).status_code == 409
    assert store.get_organization_event(UUID(event["id"])).revision == 0


def test_account_deletion_removes_private_assignments_and_retry_snapshots(organization):
    from app.auth import hash_password

    client, org, _, _, ids, headers = organization
    user = store.get_user(ids["member"])
    user["password_hash"] = hash_password("PrivatePass123!")
    store.add_user(user)
    base = f"/organizations/{org.id}"
    payload = time_off_payload(member_ids=[str(ids["member"])], label="Private assigned leave")
    assert (
        client.post(base + "/time-off", json=payload, headers=headers["admin"]).status_code == 201
    )
    event = client.post(base + "/events", json=event_payload(), headers=headers["admin"]).json()
    assert (
        client.post(
            base + f"/events/{event['id']}/reschedule", json=shift(event), headers=headers["admin"]
        ).status_code
        == 200
    )
    assert (
        client.request(
            "DELETE", "/auth/me", headers=headers["member"], json={"password": "PrivatePass123!"}
        ).status_code
        == 204
    )
    row = store.workspace_records("organization_time_off")[0]
    assert row.cancelled_at and row.label == "Removed time off"
    assert store.workspace_records("organization_operations") == []
    assert ids["member"] not in store.get_organization_event(UUID(event["id"])).invited_ids


def test_booking_uses_original_time_off_zone_not_projection_zone(organization):
    client, org, project, _, ids, headers = organization
    project.timezone = "Pacific/Honolulu"
    store.save_project(project)
    payload = {
        **time_off_payload(),
        "start_date": "2030-02-04",
        "end_date": "2030-02-04",
        "timezone": "UTC",
    }
    assert (
        client.post(
            f"/organizations/{org.id}/time-off", json=payload, headers=headers["admin"]
        ).status_code
        == 201
    )
    # The UTC holiday is over. The workspace-local projection still says Feb 4,
    # but must not block a second timezone's extra ten hours of bookings.
    meeting = event_payload(
        audience="selected",
        attendee_ids=[str(ids["member"])],
        starts_at="2030-02-05T06:00:00Z",
        ends_at="2030-02-05T06:30:00Z",
    )
    assert (
        client.post(
            f"/organizations/{org.id}/events", json=meeting, headers=headers["admin"]
        ).status_code
        == 201
    )
