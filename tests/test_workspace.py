from datetime import UTC, date, datetime, timedelta
from uuid import uuid4

import pytest
from cryptography.fernet import Fernet
from fastapi.testclient import TestClient

from app.auth import create_access_token
from app.calculations import build_member_summary, member_capacity
from app.config import settings
from app.main import app
from app.models import (
    Holiday,
    Issue,
    LeaveRequest,
    Member,
    Organization,
    OrganizationAnnouncement,
    OrganizationEvent,
    Project,
    Recognition,
    SavedReview,
    Sprint,
    WorkReview,
    WorkStatus,
)
from app.planning_review import planning_revision
from app.routers import calendar_connect
from app.store import store
from app.workspace import blocked_hours, identity
from app.workspace_models import CalendarConnection, FocusBlock, WorkPreferences


@pytest.fixture
def workspace():
    manager, employee, stranger = uuid4(), uuid4(), uuid4()
    for actor in (manager, employee, stranger):
        store.add_user(
            {
                "id": str(actor),
                "email": f"{actor}@example.com",
                "name": "Member",
                "password_hash": "hashed",
                "email_verified": "1",
            }
        )
        store.add_member(Member(id=actor, name="Member", email=f"{actor}@example.com"))
    org = store.save_organization(
        Organization(
            name="Arc team", owner_id=manager, member_ids=[manager, employee], admin_ids=[manager]
        )
    )
    project = store.add_project(
        Project(
            name="Craft",
            key="CRT",
            owner_id=manager,
            organization_id=org.id,
            member_ids=[manager, employee],
            manager_ids=[manager],
            reporting_lines={str(employee): manager},
            access_policy=2,
        )
    )
    tokens = {actor: create_access_token(actor) for actor in (manager, employee, stranger)}
    headers = {actor: {"Authorization": f"Bearer {token}"} for actor, token in tokens.items()}
    return TestClient(app), manager, employee, stranger, org, project, headers, tokens


def sprint(project):
    return store.add_sprint(
        Sprint(
            project_id=project.id,
            name="Week",
            start_date=date(2026, 10, 12),
            end_date=date(2026, 10, 16),
            committed_story_points=10,
        )
    )


def test_inbox_approvals_announcements_privacy_ack_and_revocation(workspace):
    client, manager, employee, stranger, org, project, headers, _ = workspace
    leave = store.save_leave_request(
        LeaveRequest(
            project_id=project.id,
            member_id=employee,
            start_date=date(2026, 10, 19),
            end_date=date(2026, 10, 19),
            reason="Private reason",
        )
    )
    note = store.save_organization_announcement(
        OrganizationAnnouncement(
            organization_id=org.id, author_id=manager, title="Launch", message="Team update"
        )
    )
    mine = client.get("/auth/me/actions", headers=headers[manager]).json()
    assert {i["kind"] for i in mine["items"]} == {"approval", "announcement"}
    assert "Private reason" not in str(mine)
    personal = client.get("/auth/me/actions", headers=headers[employee]).json()
    assert [i["kind"] for i in personal["items"]] == ["announcement"]
    key = f"announcement:{note.id}"
    assert (
        client.post(
            "/auth/me/actions/read", headers=headers[employee], json={"keys": [key]}
        ).json()["unread"]
        == 0
    )
    assert client.get("/auth/me/actions", headers=headers[manager]).json()["unread"] == 2
    assert (
        client.post(
            "/auth/me/actions/read", headers=headers[stranger], json={"keys": [key]}
        ).status_code
        == 404
    )
    project.reporting_lines = {}
    store.save_project(project)
    assert all(
        i["kind"] != "approval"
        for i in client.get("/auth/me/actions", headers=headers[manager]).json()["items"]
    )
    assert (
        client.post(
            "/auth/me/actions/read", headers=headers[manager], json={"keys": [f"leave:{leave.id}"]}
        ).status_code
        == 404
    )
    org.member_ids.remove(employee)
    store.save_organization(org)
    assert client.get("/auth/me/actions", headers=headers[employee]).json()["items"] == []


def test_action_inbox_supports_bounded_pages_and_preserves_unread_total(workspace):
    client, manager, _, _, org, _, headers, _ = workspace
    for index in range(3):
        store.save_organization_announcement(
            OrganizationAnnouncement(
                organization_id=org.id,
                author_id=manager,
                title=f"Update {index}",
                message="Team update",
            )
        )

    page = client.get("/auth/me/actions?limit=1", headers=headers[manager])

    assert page.status_code == 200
    assert page.headers["x-action-total-count"] == "3"
    assert page.headers["x-action-unread-count"] == "3"
    assert page.headers["cache-control"] == "no-store"
    assert page.json()["unread"] == 3
    assert len(page.json()["items"]) == 1


def test_focus_write_rechecks_token_revocation_inside_atomic_write(workspace, monkeypatch):
    client, manager, _, _, _, _, headers, _ = workspace
    original_atomic = store.atomic
    revoked = False

    def revoke_then_run(callback):
        nonlocal revoked
        if not revoked:
            revoked = True
            account = store.get_user(manager)
            account["token_version"] = str(int(account.get("token_version", "1")) + 1)
            store.add_user(account)
        return original_atomic(callback)

    monkeypatch.setattr(store, "atomic", revoke_then_run)
    response = client.post(
        "/auth/me/focus",
        headers=headers[manager],
        json={"starts_at": "2026-11-10T10:00:00Z", "ends_at": "2026-11-10T11:00:00Z"},
    )

    assert response.status_code == 401
    assert store.workspace_records("focus_blocks", user_id=manager) == []


def test_capacity_union_leave_focus_and_plan_revision(workspace):
    _, manager, employee, _, org, project, _, _ = workspace
    current = sprint(project)
    at = datetime(2026, 10, 12, 10, tzinfo=UTC)
    event = store.save_organization_event(
        OrganizationEvent(
            organization_id=org.id,
            booked_by=manager,
            title="Town hall",
            starts_at=at,
            ends_at=at + timedelta(hours=2),
            invited_ids=[employee],
        )
    )
    store.save_workspace_record(
        "focus_blocks",
        FocusBlock(
            user_id=employee, starts_at=at + timedelta(hours=1), ends_at=at + timedelta(hours=3)
        ),
    )
    member = store.get_member(employee)
    assert blocked_hours(current, member, []) == (2, 1)
    assert member_capacity(current, member, [])[2] == 37
    row = build_member_summary(current, member, [], [], [])
    assert (row.meeting_hours, row.focus_hours, row.available_hours) == (2, 1, 37)
    before = planning_revision(project, current, [member], [], [], [], date(2026, 10, 12))
    event.responses[str(employee)] = "declined"
    store.save_organization_event(event)
    assert blocked_hours(current, member, []) == (0, 2)
    assert before != planning_revision(project, current, [member], [], [], [], date(2026, 10, 12))
    leave = Holiday(member_id=employee, start_date=current.start_date, end_date=current.start_date)
    assert member_capacity(current, member, [leave])[2] == 32
    assert blocked_hours(current, member, [leave]) == (0, 0)


def test_focus_private_idempotent_preferences_validate_and_cannot_impersonate(workspace):
    client, manager, employee, stranger, _, _, headers, _ = workspace
    body = dict(id=str(uuid4()), starts_at="2026-10-12T09:00:00Z", ends_at="2026-10-12T11:00:00Z")
    assert client.post("/auth/me/focus", json=body, headers=headers[employee]).status_code == 201
    assert client.post("/auth/me/focus", json=body, headers=headers[employee]).status_code == 201
    assert client.post("/auth/me/focus", json=body, headers=headers[stranger]).status_code == 409
    assert client.get("/auth/me/workspace", headers=headers[manager]).json()["focus"] == []
    assert (
        client.delete("/auth/me/focus/" + body["id"], headers=headers[manager]).status_code == 204
    )
    assert len(client.get("/auth/me/workspace", headers=headers[employee]).json()["focus"]) == 1
    prefs = client.get("/auth/me/workspace", headers=headers[employee]).json()["preferences"]
    prefs.update(id=str(manager), user_id=str(manager), timezone="Asia/Kolkata")
    saved = client.put(
        "/auth/me/workspace/preferences", json=prefs, headers=headers[employee]
    ).json()
    assert saved["id"] == str(employee) and saved["user_id"] == str(employee)
    prefs["timezone"] = "Made/up"
    assert (
        client.put(
            "/auth/me/workspace/preferences", json=prefs, headers=headers[employee]
        ).status_code
        == 422
    )
    assert client.get("/auth/me/export", headers=headers[employee]).json()["workspace"][
        "focus_blocks"
    ]
    assert "encrypted_refresh" not in client.get("/auth/me/export", headers=headers[employee]).text


def test_workspace_focus_supports_bounded_pages_and_private_totals(workspace):
    client, _, employee, stranger, _, _, headers, _ = workspace
    for hour in (9, 10, 11):
        body = dict(
            id=str(uuid4()),
            starts_at=f"2026-10-12T{hour:02d}:00:00Z",
            ends_at=f"2026-10-12T{hour + 1:02d}:00:00Z",
        )
        assert (
            client.post("/auth/me/focus", json=body, headers=headers[employee]).status_code == 201
        )
    page = client.get(
        "/auth/me/workspace?offset=1&limit=1",
        headers=headers[employee],
    )
    outsider = client.get("/auth/me/workspace?limit=1", headers=headers[stranger])

    assert page.status_code == 200
    assert page.headers["x-focus-total-count"] == "3"
    assert len(page.json()["focus"]) == 1
    assert outsider.headers["x-focus-total-count"] == "0"
    assert outsider.json()["focus"] == []


def test_impact_dated_evidence_own_only_no_manager_draft_and_cas(workspace):
    client, manager, employee, _, _, project, headers, _ = workspace
    store.add_issue(
        Issue(
            project_id=project.id,
            assignee_id=employee,
            title="Shipped billing",
            status=WorkStatus.DONE,
            completed_on=date(2026, 10, 12),
        )
    )
    store.add_issue(
        Issue(
            project_id=project.id,
            assignee_id=manager,
            title="Other person's work",
            status=WorkStatus.DONE,
            completed_on=date(2026, 10, 12),
        )
    )
    store.save_recognition(
        Recognition(
            project_id=project.id,
            author_id=manager,
            member_id=employee,
            message="Beautiful craft",
            created_at=datetime(2026, 10, 13, tzinfo=UTC),
        )
    )
    review = WorkReview(
        member_id=employee,
        member_name="Member",
        period="2026",
        start=date(2026, 1, 1),
        end=date(2026, 12, 31),
        entries_logged=0,
        days_logged=0,
        working_days=0,
        leave_days=0,
        stories_completed=1,
        points_completed=1,
        hours_logged=0,
        completed_titles=[],
        summary="",
        generated_by="rules",
        entries=[],
    )
    store.save_review(
        SavedReview(
            project_id=project.id,
            member_id=employee,
            period="2026",
            review=review,
            saved_by=manager,
            manager_draft="SECRET DRAFT",
            lead_comment="Published encouragement",
            published_at=datetime(2026, 10, 14, tzinfo=UTC),
        )
    )
    result = client.get("/auth/me/impact?month=2026-10", headers=headers[employee])
    assert len(result.json()["evidence"]) == 3
    assert "SECRET" not in result.text and "Other person's work" not in result.text
    path = "/auth/me/impact/2026-10"
    assert (
        client.put(
            path, json={"text": "My achievements", "version": 0}, headers=headers[employee]
        ).status_code
        == 200
    )
    assert (
        client.put(
            path, json={"text": "Lost update", "version": 0}, headers=headers[employee]
        ).status_code
        == 409
    )
    assert (
        client.get("/auth/me/impact?month=2026-10", headers=headers[manager]).json()["draft"] == ""
    )
    exported = client.get(path + "/export", headers=headers[employee])
    assert "My achievements" in exported.text and "Shipped billing" in exported.text
    assert client.get("/auth/me/impact?month=2026-13", headers=headers[employee]).status_code == 422
    assert (
        client.get("/auth/me/impact/0000-01/export", headers=headers[employee]).status_code == 422
    )


def test_pulse_audit_admin_only_and_busy_suggestions_recheck(workspace):
    client, manager, employee, stranger, org, project, headers, _ = workspace
    sprint(project)
    made = client.post(
        f"/organizations/{org.id}/announcements",
        headers=headers[manager],
        json={"title": "Launch", "message": "Team update"},
    )
    assert made.status_code == 201
    log = client.get(f"/organizations/{org.id}/audit", headers=headers[manager]).json()
    assert len(log) == 1 and log[0]["action"] == "announcement.published"
    assert "message" not in log[0]
    assert (
        client.get(f"/organizations/{org.id}/pulse", headers=headers[employee]).status_code == 403
    )
    pulse = client.get(f"/organizations/{org.id}/pulse", headers=headers[manager]).json()
    assert pulse["projects"][0]["name"] == "Craft"
    assert "journal" not in str(pulse["projects"])
    future = datetime.now(UTC).date() + timedelta(days=2)
    body = dict(day=future.isoformat(), timezone="UTC", attendee_ids=[str(employee)])
    result = client.post(
        f"/organizations/{org.id}/available-times", json=body, headers=headers[manager]
    )
    assert result.status_code == 200 and len(result.json()["slots"]) == 5
    body["attendee_ids"] = [str(stranger)]
    assert (
        client.post(
            f"/organizations/{org.id}/available-times", json=body, headers=headers[manager]
        ).status_code
        == 400
    )


def test_pulse_and_audit_support_bounded_pages_and_totals(workspace):
    client, manager, _, _, org, _, headers, _ = workspace
    for index in range(2):
        created = client.post(
            f"/organizations/{org.id}/announcements",
            headers=headers[manager],
            json={"title": f"Launch {index}", "message": "Team update"},
        )
        assert created.status_code == 201

    pulse = client.get(
        f"/organizations/{org.id}/pulse?offset=0&limit=1",
        headers=headers[manager],
    )
    audit = client.get(
        f"/organizations/{org.id}/audit?offset=0&limit=1",
        headers=headers[manager],
    )

    assert pulse.headers["x-project-total-count"] == "1"
    assert len(pulse.json()["projects"]) == 1
    assert audit.headers["x-audit-total-count"] == "2"
    assert len(audit.json()) == 1


def test_calendar_unconfigured_no_credentials_in_dto_and_denied_consent(workspace, monkeypatch):
    client, _, employee, _, _, _, headers, tokens = workspace
    monkeypatch.setattr(settings, "calendar_encryption_key", "")
    assert all(
        not c["configured"]
        for c in client.get("/auth/me/calendars", headers=headers[employee]).json()
    )
    assert (
        client.post("/auth/me/calendars/google/connect", headers=headers[employee]).status_code
        == 503
    )
    monkeypatch.setattr(settings, "calendar_encryption_key", Fernet.generate_key().decode())
    monkeypatch.setattr(settings, "google_client_id", "client")
    monkeypatch.setattr(settings, "google_client_secret", "secret")
    monkeypatch.setattr(settings, "public_url", "http://testserver")
    start = client.post("/auth/me/calendars/google/connect", headers=headers[employee])
    from urllib.parse import parse_qs, urlparse

    query = parse_qs(urlparse(start.json()["url"]).query)
    assert query["code_challenge_method"] == ["S256"]
    assert "secret" not in start.text and tokens[employee] not in start.text
    response = client.get(
        "/auth/me/calendars/google/callback",
        params={"state": query["state"][0], "error": "access_denied"},
        follow_redirects=False,
    )
    assert response.status_code == 303
    assert response.headers["location"].startswith("/app#connect-error=")
    assert response.headers["cache-control"] == "no-store"
    assert not store.workspace_records("calendar_connections", user_id=employee)


def test_calendar_tokens_encrypted_sync_strips_content_disconnect(workspace, monkeypatch):
    client, _, employee, _, _, _, headers, _ = workspace
    key = Fernet.generate_key().decode()
    monkeypatch.setattr(settings, "calendar_encryption_key", key)
    monkeypatch.setattr(settings, "google_client_id", "client")
    monkeypatch.setattr(settings, "google_client_secret", "secret")
    monkeypatch.setattr(settings, "public_url", "http://testserver")
    from urllib.parse import parse_qs, urlparse

    result = client.post("/auth/me/calendars/google/connect", headers=headers[employee])
    nonce = parse_qs(urlparse(result.json()["url"]).query)["state"][0]
    monkeypatch.setattr(
        calendar_connect,
        "call",
        lambda *a, **k: {"refresh_token": "VERY SECRET", "access_token": "ACCESS"},
    )
    back = client.get(
        "/auth/me/calendars/google/callback",
        params={"state": nonce, "code": "code"},
        follow_redirects=False,
    )
    assert back.status_code == 303 and "VERY SECRET" not in back.headers["location"]
    sealed = parse_qs(back.headers["location"].split("#", 1)[1])["calendar-connect"][0]
    assert not store.workspace_records("calendar_connections", user_id=employee)
    finished = client.post(
        "/auth/me/calendars/complete", headers=headers[employee], json={"sealed": sealed}
    )
    assert finished.status_code == 200
    stored = store.workspace_records("calendar_connections", user_id=employee)[0]
    assert "VERY SECRET" not in stored.encrypted_refresh
    assert "VERY SECRET" not in client.get("/auth/me/calendars", headers=headers[employee]).text
    at = datetime.now(UTC) + timedelta(days=1)

    def provider(url, **kwargs):
        if "token" in url:
            return {"access_token": "ACCESS"}
        return {
            "calendars": {
                "primary": {
                    "busy": [
                        {
                            "start": at.isoformat(),
                            "end": (at + timedelta(days=1)).isoformat(),
                            "subject": "PRIVATE",
                        }
                    ]
                }
            }
        }

    monkeypatch.setattr(calendar_connect, "call", provider)
    assert (
        client.post("/auth/me/calendars/google/sync", headers=headers[employee]).status_code == 200
    )
    assert "PRIVATE" not in str(store.workspace_records("calendar_connections", user_id=employee))
    assert client.delete("/auth/me/calendars/google", headers=headers[employee]).status_code == 204
    assert not store.workspace_records("calendar_connections", user_id=employee)


def test_calendar_provider_errors_do_not_replace_busy_and_stale_ignored(workspace, monkeypatch):
    _, _, employee, _, _, project, _, _ = workspace
    current = sprint(project)
    at = datetime(2026, 10, 12, 10, tzinfo=UTC)
    connection = CalendarConnection(
        id=identity(employee, "calendar:google"),
        user_id=employee,
        provider="google",
        encrypted_refresh="opaque",
        synced_at=datetime.now(UTC) - timedelta(days=2),
        busy=[dict(starts_at=at, ends_at=at + timedelta(hours=1))],
    )
    store.save_workspace_record("calendar_connections", connection)
    assert blocked_hours(current, store.get_member(employee), []) == (0, 0)
    monkeypatch.setattr(
        calendar_connect,
        "call",
        lambda *a, **k: {"calendars": {"primary": {"errors": [{"reason": "forbidden"}]}}},
    )
    with pytest.raises(Exception) as raised:
        calendar_connect.read_busy("google", "token", at, at + timedelta(days=1))
    assert raised.value.status_code == 502


def test_microsoft_availability_keeps_intervals_not_subjects(monkeypatch):
    calls = []

    def provider(url, **kwargs):
        calls.append((url, kwargs))
        if "/me?" in url:
            return {"mail": "ada@company.com"}
        return {
            "value": [
                {
                    "scheduleItems": [
                        {
                            "status": "busy",
                            "subject": "PRIVATE",
                            "start": {"dateTime": "2026-10-12T10:00:00"},
                            "end": {"dateTime": "2026-10-12T11:00:00"},
                        },
                        {
                            "status": "free",
                            "start": {"dateTime": "2026-10-12T12:00:00"},
                            "end": {"dateTime": "2026-10-12T13:00:00"},
                        },
                    ]
                }
            ]
        }

    monkeypatch.setattr(calendar_connect, "call", provider)
    start = datetime(2026, 10, 12, tzinfo=UTC)
    result = calendar_connect.read_busy("microsoft", "token", start, start + timedelta(days=1))
    assert len(result) == 1 and "PRIVATE" not in str(result)
    assert calls[-1][1]["body"]["schedules"] == ["ada@company.com"]


def test_scoped_one_on_one_rechecks_focus_before_booking(workspace):
    client, manager, employee, _, _, project, headers, _ = workspace
    at = datetime.now(UTC) + timedelta(days=3)
    store.save_workspace_record(
        "focus_blocks", FocusBlock(user_id=employee, starts_at=at, ends_at=at + timedelta(hours=1))
    )
    result = client.post(
        f"/projects/{project.id}/members/{employee}/one-on-ones",
        headers=headers[manager],
        json={"at": at.isoformat(), "where": "Private link"},
    )
    assert result.status_code == 409
    assert not store.get_project_one_on_ones(project.id)


def test_reminders_opt_in_quiet_hours_durable_retry_no_private_email(workspace, monkeypatch):
    _, manager, employee, _, org, _, _, _ = workspace
    from app import action_delivery, emailer

    now = datetime(2026, 10, 12, 10, tzinfo=UTC)
    store.save_organization_announcement(
        OrganizationAnnouncement(
            organization_id=org.id, author_id=manager, title="PRIVATE TITLE", message="PRIVATE BODY"
        )
    )
    prefs = WorkPreferences(id=employee, user_id=employee, reminders=True)
    store.save_workspace_record("work_preferences", prefs)
    monkeypatch.setattr(emailer, "delivers", lambda: True)
    deliveries = []

    def fail(*args):
        deliveries.append(args)
        raise RuntimeError("SMTP unavailable")

    monkeypatch.setattr(emailer, "_deliver", fail)
    assert action_delivery.run_action_reminders(now) == []
    assert len(deliveries) == 1
    assert action_delivery.run_action_reminders(now + timedelta(minutes=1)) == []
    assert len(deliveries) == 1
    monkeypatch.setattr(emailer, "_deliver", lambda *a: deliveries.append(a))
    assert action_delivery.run_action_reminders(now + timedelta(minutes=3))
    assert not action_delivery.run_action_reminders(now + timedelta(minutes=4))
    assert "PRIVATE" not in str(deliveries)
    assert not action_delivery.run_action_reminders(now + timedelta(hours=10))
