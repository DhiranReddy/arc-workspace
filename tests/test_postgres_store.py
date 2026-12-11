"""Real PostgreSQL tests. Only run against an explicitly selected disposable DB."""

import os
import sys
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from pymongo.errors import DuplicateKeyError

from app.models import Issue, Organization, OrganizationAnnouncement, OrganizationEvent, Project
from app.postgres_store import MIGRATION_LOCK, PostgresStore, migrate_schema, migration_files


def test_migration_chain_is_contiguous_and_applied_under_a_database_lock():
    class RecordingConnection:
        def __init__(self):
            self.calls = []

        def execute(self, statement, parameters=None):
            self.calls.append((statement, parameters))

    migrations = migration_files()
    assert [version for version, _ in migrations] == list(range(1, 12))

    connection = RecordingConnection()
    assert migrate_schema(connection) == 11
    assert connection.calls[0] == ("SELECT pg_advisory_xact_lock(%s)", [MIGRATION_LOCK])
    assert [statement for statement, _ in connection.calls[1:]] == [
        path.read_text() for _, path in migrations
    ]


@pytest.fixture
def pg_client(pg, monkeypatch):
    from fastapi.testclient import TestClient

    from app.main import app
    from app.store import store

    # Swap every imported singleton reference. New imports also see pg via
    # app.store.store; the autouse fixture still only clears its memory store.
    for name, module in list(sys.modules.items()):
        if name.startswith("app.") and getattr(module, "store", None) is store:
            monkeypatch.setattr(module, "store", pg)
    return TestClient(app)


@pytest.fixture
def pg():
    url = os.environ.get("ARC_TEST_POSTGRES_URL")
    if not url:
        pytest.skip("Set ARC_TEST_POSTGRES_URL to a disposable arc_test database")
    import psycopg

    with psycopg.connect(url) as connection:
        if connection.execute("SELECT current_database()").fetchone()[0] != "arc_test":
            pytest.fail("Refusing to clear a database not named arc_test")
    database = PostgresStore(url)
    with database.connection(write=True) as connection:
        connection.execute("TRUNCATE arc_records, arc_audit_log")
    return database


def test_persists_users_organizations_and_relationships_after_reopening(pg):
    actor, report = uuid4(), uuid4()
    pg.add_user({"id": str(actor), "email": "ada@example.com", "password_hash": "hashed"})
    org = pg.save_organization(
        Organization(name="Arc", owner_id=actor, member_ids=[actor], admin_ids=[actor])
    )
    project = pg.add_project(
        Project(
            name="Atlas",
            key="ATL",
            owner_id=actor,
            organization_id=org.id,
            member_ids=[actor, report],
            access_policy=2,
            manager_ids=[actor],
            reporting_lines={str(report): actor},
        )
    )
    reopened = PostgresStore(pg._url)
    assert reopened.get_user(actor)["password_hash"] == "hashed"
    assert reopened.get_organization(org.id) == org
    assert reopened.get_project(project.id).reporting_lines == {str(report): actor}
    assert reopened.get_user_projects(report)[0].id == project.id
    assert reopened.projects == {}  # SQL reads, not an in-memory mirror.


def test_company_policy_finance_lifecycle_and_retry_are_durable(pg, pg_client):
    from app.auth import create_access_token
    from app.company_models import CompanyInvitation, Delegation, Employee
    from app.workspace import identity
    from tests.test_business import command

    admin, member = uuid4(), uuid4()
    for actor in (admin, member):
        pg.add_user({"id": str(actor), "name": "Member", "email": f"{actor}@example.com"})
    org = pg.save_organization(
        Organization(
            name="Company",
            owner_id=admin,
            admin_ids=[admin],
            member_ids=[admin, member],
            finance_ids=[member],
        )
    )
    headers = {"Authorization": f"Bearer {create_access_token(admin)}"}
    body = command(
        timesheet_enabled=True,
        leave_requests_enabled=True,
        leave_enabled=True,
        annual_leave_days="24",
        cost_centres=["Engineering"],
    )
    path = f"/organizations/{org.id}/company-policy"
    saved = pg_client.put(path, headers=headers, json=body)
    assert saved.status_code == 200, saved.text
    pg.save_workspace_record(
        "company_employees",
        Employee(
            id=identity(member, f"employee:{org.id}"),
            organization_id=org.id,
            user_id=member,
            department="Engineering",
            completed_tasks=["security"],
            start_date=datetime.now(UTC).date(),
        ),
    )
    pg.save_workspace_record(
        "company_delegations",
        Delegation(
            organization_id=org.id,
            user_id=admin,
            delegate_id=member,
            start_date=datetime.now(UTC).date(),
            end_date=datetime.now(UTC).date(),
            kinds=["expense"],
        ),
    )
    pg.save_workspace_record(
        "company_invitations",
        CompanyInvitation(
            organization_id=org.id,
            invited_by=admin,
            email="candidate@example.com",
            expires_at=datetime.now(UTC) + timedelta(days=7),
        ),
    )
    reopened = PostgresStore(pg._url, migrate=False)
    assert reopened.get_organization(org.id).finance_ids == [member]
    assert reopened.workspace_records("company_policies")[0].annual_leave_days == 24
    assert reopened.workspace_records("company_employees")[0].start_date == datetime.now(UTC).date()
    assert reopened.workspace_records("company_delegations")[0].kinds == ["expense"]
    assert len(reopened.workspace_records("company_invitations")) == 1
    assert pg_client.put(path, headers=headers, json=body).json() == saved.json()
    with pg.connection() as connection:
        assert (
            connection.execute(
                "SELECT count(*) FROM arc_audit_log WHERE collection='company_operations'"
            ).fetchone()[0]
            == 0
        )
        fields = connection.execute(
            "SELECT changed_fields FROM arc_audit_log WHERE collection='company_policies'"
        ).fetchone()[0]
        assert {
            "timesheet_enabled",
            "leave_requests_enabled",
            "annual_leave_days",
            "cost_centres",
        } <= set(fields)


def test_company_time_expenses_receipts_and_approval_history_are_durable(pg, pg_client):
    from app.auth import create_access_token
    from app.models import Member
    from tests.test_business import command, expense, sheet, submit, week

    admin, employee = uuid4(), uuid4()
    for actor in (admin, employee):
        pg.add_user({"id": str(actor), "name": "Member", "email": f"{actor}@example.com"})
        pg.add_member(Member(id=actor, name="Member", email=f"{actor}@example.com"))
    org = pg.save_organization(
        Organization(
            name="Company", owner_id=admin, admin_ids=[admin], member_ids=[admin, employee]
        )
    )
    headers = {"Authorization": f"Bearer {create_access_token(employee)}"}
    approver = {"Authorization": f"Bearer {create_access_token(admin)}"}
    saved = sheet(pg_client, org, headers)
    assert saved.status_code == 200, saved.text
    overview = pg_client.get(f"/organizations/{org.id}/operations?week={week()}", headers=approver)
    assert overview.status_code == 200, overview.text
    assert overview.json()["sheets"][0]["entries"][0]["minutes"] == 480
    claim = expense(pg_client, org, headers)
    path = f"/organizations/{org.id}/expenses/{claim['id']}"
    upload = pg_client.post(
        path + "/receipt?expected_version=1", headers=headers, content=b"%PDF-Synthetic-receipt"
    )
    assert upload.status_code == 200, upload.text
    sent = submit(pg_client, f"/organizations/{org.id}/expenses", upload.json(), admin, headers)
    assert sent.status_code == 200, sent.text
    approve_body = command(sent.json()["version"], action="approve")
    approved = pg_client.post(path + "/decision", headers=approver, json=approve_body)
    assert approved.status_code == 200, approved.text
    reopened = PostgresStore(pg._url)
    assert reopened.workspace_records("time_sheets", week=week())[0].entries[0].minutes == 480
    assert reopened.workspace_records("expense_claims")[0].status == "approved"
    assert len(reopened.workspace_records("expense_receipts")) == 1
    assert len(reopened.workspace_records("business_decisions")) == 2
    assert (
        pg_client.post(path + "/decision", headers=approver, json=approve_body).json()
        == approved.json()
    )
    history = pg_client.get("/auth/me/activity", headers=headers).json()["items"]
    assert any(row["collection"] == "expense_claims" for row in history)
    assert not any(row["collection"] == "business_operations" for row in history)
    assert "Train to client" not in str(history) and "Synthetic-receipt" not in str(history)
    shared = pg_client.get(f"/organizations/{org.id}/activity", headers=approver).json()["items"]
    assert not any(
        row["collection"] in ("expense_claims", "expense_receipts", "time_sheets") for row in shared
    )


def test_company_approval_rollback_preserves_both_record_and_history(pg, pg_client, monkeypatch):
    from app.auth import create_access_token
    from tests.test_business import command, sheet, submit

    admin, employee = uuid4(), uuid4()
    for actor in (admin, employee):
        pg.add_user({"id": str(actor), "name": "Member", "email": f"{actor}@example.com"})
    org = pg.save_organization(
        Organization(
            name="Company", owner_id=admin, admin_ids=[admin], member_ids=[admin, employee]
        )
    )
    headers = {"Authorization": f"Bearer {create_access_token(employee)}"}
    approver = {"Authorization": f"Bearer {create_access_token(admin)}"}
    saved = sheet(pg_client, org, headers).json()
    sent = submit(pg_client, f"/organizations/{org.id}/timesheets", saved, admin, headers).json()
    history = pg.audit_page(actor=employee)
    original = pg.save_workspace_record

    def fail(collection, record):
        if collection == "business_operations":
            raise RuntimeError("Snapshot write failure")
        return original(collection, record)

    monkeypatch.setattr(pg, "save_workspace_record", fail)
    # The app answers an unexpected failure with a safe 500; nothing is kept.
    failed = pg_client.post(
        f"/organizations/{org.id}/timesheets/{sent['id']}/decision",
        headers=approver,
        json=command(sent["version"], action="approve"),
    )
    assert failed.status_code == 500
    reopened = PostgresStore(pg._url)
    assert reopened.workspace_records("time_sheets")[0].status == "submitted"
    assert [row.action for row in reopened.workspace_records("business_decisions")] == ["submitted"]
    assert reopened.audit_page(actor=employee) == history


def test_organization_calendar_persists_revisions_receipts_and_metadata_audit(pg, pg_client):
    from app.auth import create_access_token
    from app.calculations import member_capacity
    from app.models import Member, Sprint

    actor, employee = uuid4(), uuid4()
    for person in (actor, employee):
        pg.add_user({"id": str(person), "email": f"{person}@example.com", "name": "Member"})
        pg.add_member(Member(id=person, name="Member", email=f"{person}@example.com"))
    org = pg.save_organization(
        Organization(name="Team", owner_id=actor, member_ids=[actor, employee], admin_ids=[actor])
    )
    project = pg.add_project(
        Project(
            name="Team",
            key="CAL",
            owner_id=actor,
            member_ids=[actor, employee],
            organization_id=org.id,
            access_policy=2,
        )
    )
    headers = {"Authorization": f"Bearer {create_access_token(actor)}"}
    base = f"/organizations/{org.id}"
    payload = {
        "id": str(uuid4()),
        "label": "Private leave label",
        "member_ids": [str(employee)],
        "start_date": "2030-02-04",
        "end_date": "2030-02-04",
        "half_day": True,
    }
    assert pg_client.post(base + "/time-off", json=payload, headers=headers).status_code == 201
    event = pg_client.post(
        base + "/events",
        headers=headers,
        json={
            "title": "Meet",
            "starts_at": "2030-02-05T10:00:00Z",
            "ends_at": "2030-02-05T11:00:00Z",
        },
    ).json()
    change = {
        "operation_id": str(uuid4()),
        "expected_revision": 0,
        "starts_at": "2030-02-06T10:00:00Z",
        "ends_at": "2030-02-06T11:00:00Z",
    }
    path = base + f"/events/{event['id']}/reschedule"
    result = pg_client.post(path, headers=headers, json=change)
    assert result.status_code == 200, result.text
    reopened = PostgresStore(pg._url)
    assert reopened.get_organization_event(UUID(event["id"])).revision == 1
    assert (
        reopened.workspace_records("organization_operations")[0].result.model_dump(mode="json")
        == result.json()
    )
    assert reopened.workspace_records("organization_time_off")[0].label == payload["label"]
    holidays = reopened.get_project_holidays(project)
    sprint = Sprint(
        project_id=project.id,
        name="Day",
        committed_story_points=1,
        start_date="2030-02-04",
        end_date="2030-02-04",
    )
    assert member_capacity(sprint, pg.get_member(employee), holidays) == (1, 0.5, 4)
    history = pg_client.get(base + "/activity", headers=headers).json()["items"]
    assert any(row["collection"] == "organization_time_off" for row in history)
    assert any(
        "revision" in row["changed_fields"]
        for row in history
        if row["collection"] == "organization_events"
    )
    assert not any(row["collection"] == "organization_operations" for row in history)
    assert payload["label"] not in str(history)
    assert pg_client.delete(base + f"/events/{event['id']}", headers=headers).status_code == 204
    assert pg_client.post(path, headers=headers, json=change).json() == result.json()


def test_organization_calendar_rollback_is_durable(pg, pg_client, monkeypatch):
    from app.auth import create_access_token

    actor = uuid4()
    pg.add_user({"id": str(actor), "email": "calendar@example.com", "name": "Member"})
    org = pg.save_organization(
        Organization(name="Team", owner_id=actor, member_ids=[actor], admin_ids=[actor])
    )
    event = pg.save_organization_event(
        OrganizationEvent(
            organization_id=org.id,
            booked_by=actor,
            title="Meet",
            invited_ids=[actor],
            starts_at="2030-02-05T10:00:00Z",
            ends_at="2030-02-05T11:00:00Z",
        )
    )
    before = pg.audit_page(organization=org.id)
    original = pg.save_workspace_record

    def fail(collection, record):
        if collection == "organization_operations":
            raise RuntimeError("Receipt unavailable")
        return original(collection, record)

    monkeypatch.setattr(pg, "save_workspace_record", fail)
    # The app answers an unexpected failure with a safe 500; nothing is kept.
    failed = pg_client.post(
        f"/organizations/{org.id}/events/{event.id}/reschedule",
        headers={"Authorization": f"Bearer {create_access_token(actor)}"},
        json={
            "operation_id": str(uuid4()),
            "expected_revision": 0,
            "starts_at": "2030-02-06T10:00:00Z",
            "ends_at": "2030-02-06T11:00:00Z",
        },
    )
    assert failed.status_code == 500
    reopened = PostgresStore(pg._url)
    assert reopened.get_organization_event(event.id) == event
    assert reopened.workspace_records("organization_operations") == []
    assert reopened.audit_page(organization=org.id) == before


def test_private_workspace_records_survive_reopening_without_memory_mirror(pg):
    from app.workspace_models import FocusBlock, ImpactDraft, InboxReceipt, WorkPreferences

    actor = uuid4()
    prefs = WorkPreferences(id=actor, user_id=actor, timezone="Asia/Kolkata", reminders=True)
    block = FocusBlock(
        user_id=actor, starts_at=datetime.now(UTC), ends_at=datetime.now(UTC) + timedelta(hours=1)
    )
    draft = ImpactDraft(id=uuid4(), user_id=actor, month="2026-10", text="My work", version=3)
    receipt = InboxReceipt(id=uuid4(), user_id=actor, key="announcement:test")
    for name, row in (
        ("work_preferences", prefs),
        ("focus_blocks", block),
        ("impact_drafts", draft),
        ("inbox_receipts", receipt),
    ):
        pg.save_workspace_record(name, row)
    reopened = PostgresStore(pg._url, migrate=False)
    assert reopened.workspace_records("work_preferences", user_id=actor) == [prefs]
    assert reopened.workspace_records("focus_blocks", user_id=actor) == [block]
    assert reopened.workspace_records("impact_drafts", user_id=actor, month="2026-10") == [draft]
    assert reopened.workspace_records("inbox_receipts", user_id=actor) == [receipt]
    assert reopened.focus_blocks == {}


def test_runtime_credentials_need_no_ddl_or_superuser(pg):
    import psycopg
    from psycopg import sql
    from psycopg.conninfo import make_conninfo

    role = f"arc_runtime_test_{uuid4().hex}"
    secret = uuid4().hex
    identifier = sql.Identifier(role)
    with psycopg.connect(pg._url, autocommit=True) as owner:
        owner.execute(
            # A password too, so this works where CI's server requires one.
            sql.SQL("CREATE ROLE {} LOGIN PASSWORD {} NOSUPERUSER NOCREATEDB NOCREATEROLE").format(
                identifier, sql.Literal(secret)
            )
        )
        try:
            owner.execute(sql.SQL("GRANT CONNECT ON DATABASE arc_test TO {}").format(identifier))
            owner.execute(sql.SQL("GRANT USAGE ON SCHEMA public TO {}").format(identifier))
            owner.execute(sql.SQL("GRANT SELECT ON arc_schema_versions TO {}").format(identifier))
            owner.execute(sql.SQL("GRANT SELECT ON arc_audit_log TO {}").format(identifier))
            owner.execute(
                sql.SQL("GRANT SELECT, INSERT, UPDATE, DELETE ON arc_records TO {}").format(
                    identifier
                )
            )
            url = make_conninfo(pg._url, user=role, password=secret)
            runtime = PostgresStore(url, migrate=False)
            actor = uuid4()
            runtime.add_user({"id": str(actor), "email": "runtime@example.com"})
            assert runtime.get_user(actor)["email"] == "runtime@example.com"
            assert runtime.audit_page(actor=actor)[0]["operation"] == "created"
            for command in (
                "DELETE FROM arc_audit_log",
                "UPDATE arc_audit_log SET actor_id = NULL",
                "TRUNCATE arc_audit_log",
                "INSERT INTO arc_audit_log(collection, operation, visibility) "
                "VALUES ('users', 'created', 'personal')",
                "ALTER TABLE arc_records DISABLE TRIGGER arc_records_audit",
            ):
                with psycopg.connect(url) as connection:
                    with pytest.raises(psycopg.errors.InsufficientPrivilege):
                        connection.execute(command)
            with psycopg.connect(url) as connection:
                with pytest.raises(psycopg.errors.InsufficientPrivilege):
                    connection.execute("CREATE TABLE arc_forbidden_ddl (id integer)")
        finally:
            owner.execute(
                sql.SQL(
                    "REVOKE ALL ON arc_records, arc_schema_versions, arc_audit_log FROM {}"
                ).format(identifier)
            )
            owner.execute(sql.SQL("REVOKE ALL ON SCHEMA public FROM {}").format(identifier))
            owner.execute(sql.SQL("REVOKE ALL ON DATABASE arc_test FROM {}").format(identifier))
            owner.execute(sql.SQL("DROP ROLE {}").format(identifier))


def test_organization_directory_announcements_and_invites_survive_reopening(pg):
    owner, member = uuid4(), uuid4()
    org = pg.save_organization(
        Organization(
            name="Northstar", owner_id=owner, member_ids=[owner, member], admin_ids=[owner]
        )
    )
    project = pg.add_project(
        Project(
            name="People",
            key="PEO",
            owner_id=owner,
            organization_id=org.id,
            member_ids=[owner, member],
        )
    )
    pg.add_project(Project(name="Other", key="OTH", owner_id=owner, organization_id=uuid4()))
    announcement = pg.save_organization_announcement(
        OrganizationAnnouncement(
            organization_id=org.id, author_id=owner, title="Release day", message="Thank you"
        )
    )
    at = datetime.now(UTC) + timedelta(days=10)
    event = pg.save_organization_event(
        OrganizationEvent(
            organization_id=org.id,
            booked_by=owner,
            title="Town hall",
            starts_at=at,
            ends_at=at + timedelta(hours=1),
            invited_ids=[owner, member],
            responses={str(member): "accepted"},
        )
    )
    reopened = PostgresStore(pg._url)
    assert reopened.get_organization_projects(org.id) == [project]
    assert reopened.get_organization_announcements(org.id) == [announcement]
    assert reopened.get_organization_announcement(announcement.id) == announcement
    assert reopened.get_organization_events(org.id) == [event]
    assert reopened.get_organization_event(event.id).responses[str(member)] == "accepted"
    assert reopened.organization_events == {}


def test_atomic_rollback_and_nested_claim_savepoints(pg):
    owner = uuid4()

    def fail():
        pg.add_project(Project(name="Rollback", key="ROLL", owner_id=owner))
        raise ValueError("rollback")

    with pytest.raises(ValueError):
        pg.atomic(fail)
    assert not pg.all_projects()
    assert pg.claim("once")

    def nested():
        assert not pg.claim("once")
        return pg.add_project(Project(name="Saved", key="SAVE", owner_id=owner))

    project = pg.atomic(nested)
    assert pg.get_project(project.id)


def test_concurrent_numbers_and_compare_and_save_are_durable(pg):
    project = pg.add_project(Project(name="Atlas", key="ATL", owner_id=uuid4()))
    with ThreadPoolExecutor(max_workers=4) as pool:
        issues = list(
            pool.map(
                lambda number: pg.add_issue(Issue(project_id=project.id, title=f"Story {number}")),
                range(12),
            )
        )
    assert sorted(issue.number for issue in issues) == list(range(1, 13))
    original = issues[0]
    first, second = original.model_copy(deep=True), original.model_copy(deep=True)
    first.title, second.title = "First", "Second"
    assert pg.compare_and_save_issue(first, original.version)
    assert pg.compare_and_save_issue(second, original.version) is None
    assert pg.get_issue(original.id).title == "First"


def test_reads_scopes_nulls_ordering_and_deletion(pg):
    mine = pg.add_project(Project(name="Mine", key="MINE", owner_id=uuid4()))
    other = pg.add_project(Project(name="Other", key="OTH", owner_id=uuid4()))
    issue = pg.add_issue(Issue(project_id=mine.id, title="Mine"))
    pg.add_issue(Issue(project_id=other.id, title="Other"))
    assert pg.get_backlog(mine.id) == [issue]
    assert pg.get_issue_timers(mine.id, []) == []
    pg.record(mine.id, None, "first")
    pg.record(mine.id, None, "second")
    assert pg.get_project_activity(mine.id, limit=1)[0].message == "second"
    pg.delete_where("issues", project_id=mine.id)
    assert not pg.get_project_issues(mine)
    assert len(pg.get_project_issues(other)) == 1


def test_database_constraints_and_repeated_claims(pg):
    user = {"id": str(uuid4()), "email": "ada@example.com"}
    pg.add_user(user)
    with pytest.raises(DuplicateKeyError):
        pg.add_user({"id": str(uuid4()), "email": user["email"]})
    assert pg.claim("message")
    assert not pg.claim("message")


def test_sql_writers_do_not_take_the_legacy_ram_lock_in_reverse_order(pg):
    from threading import Event

    project = pg.add_project(Project(name="Atlas", key="ATL", owner_id=uuid4()))
    issue = pg.add_issue(Issue(project_id=project.id, title="Start"))
    sql_locked, ram_locked = Event(), Event()

    def transactional():
        def write():
            sql_locked.set()
            assert ram_locked.wait(2)
            return pg.save_issue(issue.model_copy(update={"title": "Transaction"}))

        return pg.atomic(write)

    def ordinary():
        assert sql_locked.wait(2)
        with pg._issue_lock:
            ram_locked.set()
            return pg.save_issue(issue.model_copy(update={"title": "Ordinary"}))

    with ThreadPoolExecutor(max_workers=2) as pool:
        first, second = pool.submit(transactional), pool.submit(ordinary)
        assert first.result(timeout=4).title == "Transaction"
        assert second.result(timeout=4).title == "Ordinary"
    assert pg.get_issue(issue.id).title == "Ordinary"


def test_database_audit_is_transactional_redacted_and_ignores_noop_saves(pg):
    from app.audit_context import context, identify

    actor, forged = uuid4(), uuid4()
    token = context.set({"actor": "", "request": "trusted-server-request"})
    user = {
        "id": str(actor),
        "email": "private@example.com",
        "name": "Private display name",
        "password_hash": "DO-NOT-LOG-HASH",
        "totp_secret": "DO-NOT-LOG-TOTP",
        "forged_field_DO_NOT_LOG": "DO-NOT-LOG-VALUE",
    }
    try:
        # Identity can become known after opening the signup transaction.
        pg.atomic(lambda: (identify(user), pg.add_user(user)))
        assert len(pg.audit_page(actor=actor)) == 1
        pg.add_user(user)
        assert len(pg.audit_page(actor=actor)) == 1
        before = pg.audit_page(actor=actor)

        def fail():
            pg.add_user({**user, "name": "Uncommitted name"})
            raise RuntimeError("fail after domain write")

        with pytest.raises(RuntimeError):
            pg.atomic(fail)
        assert pg.get_user(actor)["name"] == user["name"]
        assert pg.audit_page(actor=actor) == before
        pg.add_user({**user, "password_hash": "ANOTHER-PRIVATE-HASH"})
        reopened = PostgresStore(pg._url, migrate=False)
        rows = reopened.audit_page(actor=actor)
        assert len(rows) == 2
        assert rows[0]["actor_id"] == str(actor)
        assert rows[0]["request_id"] == "trusted-server-request"
        assert rows[0]["changed_fields"] == ["password_hash"]
        assert reopened.audit_page(actor=forged) == []
        for private in (
            user["email"],
            user["name"],
            user["password_hash"],
            user["totp_secret"],
            "ANOTHER-PRIVATE-HASH",
            "forged_field_DO_NOT_LOG",
        ):
            assert private not in str(rows)
    finally:
        context.reset(token)


def test_audit_scopes_private_records_and_resolves_sprint_parent(pg):
    from datetime import date

    from app.audit_context import context
    from app.models import Sprint, WorkLog
    from app.workspace_models import ImpactDraft

    owner, employee = uuid4(), uuid4()
    org = pg.save_organization(
        Organization(name="Team", owner_id=owner, member_ids=[owner, employee], admin_ids=[owner])
    )
    project = pg.add_project(
        Project(
            name="Craft",
            key="CFT",
            owner_id=owner,
            organization_id=org.id,
            member_ids=[owner, employee],
        )
    )
    sprint = pg.add_sprint(
        Sprint(
            project_id=project.id,
            name="Week",
            start_date=date(2026, 10, 12),
            end_date=date(2026, 10, 16),
            committed_story_points=10,
        )
    )
    token = context.set({"actor": str(employee), "request": "private-request"})
    try:
        pg.add_work_log(
            WorkLog(
                sprint_id=sprint.id, member_id=employee, title="Private work title", hours_worked=2
            )
        )
        pg.save_workspace_record(
            "impact_drafts",
            ImpactDraft(id=uuid4(), user_id=employee, month="2026-10", text="PRIVATE-IMPACT-TEXT"),
        )
    finally:
        context.reset(token)
    shared = pg.audit_page(organization=org.id)
    log = next(r for r in shared if r["collection"] == "work_logs")
    assert log["project_id"] == str(project.id)
    assert all(r["collection"] != "impact_drafts" for r in shared)
    assert "PRIVATE-IMPACT-TEXT" not in str(pg.audit_page(actor=employee))
    assert {r["collection"] for r in pg.audit_page(actor=employee)} == {
        "work_logs",
        "impact_drafts",
    }
    assert all(r["collection"] != "impact_drafts" for r in pg.audit_page(actor=owner))


def test_activity_api_attribution_permissions_filters_and_stable_pagination(pg, pg_client):
    from app.auth import create_access_token

    actors = [uuid4(), uuid4(), uuid4()]
    headers = {}
    for index, actor in enumerate(actors):
        pg.add_user({"id": str(actor), "email": f"person{index}@example.com", "name": "Member"})
        headers[actor] = {"Authorization": f"Bearer {create_access_token(actor)}"}
    admin, member, outsider = actors
    org = pg.save_organization(
        Organization(name="Team", owner_id=admin, member_ids=[admin, member], admin_ids=[admin])
    )
    other = pg.save_organization(
        Organization(name="Other", owner_id=outsider, member_ids=[outsider], admin_ids=[outsider])
    )
    for theme in ("light", "dark", "light", "dark"):
        response = pg_client.put(
            "/auth/me/appearance",
            headers={**headers[member], "X-Actor-Id": str(admin), "X-Request-Id": "FORGED-REQUEST"},
            json={"theme": theme},
        )
        assert response.status_code == 200
        assert response.headers["x-request-id"] != "FORGED-REQUEST"
    path = "/auth/me/activity?collection=ui_preferences&limit=2"
    first = pg_client.get(path, headers=headers[member])
    assert first.headers["cache-control"] == "no-store"
    page = first.json()
    assert len(page["items"]) == 2 and page["next_cursor"]
    assert all(r["actor_id"] == str(member) for r in page["items"])
    assert all(r["request_id"] != "FORGED-REQUEST" for r in page["items"])
    # A new event arriving between pages cannot duplicate or shift the cursor.
    pg_client.put("/auth/me/appearance", headers=headers[member], json={"theme": "light"})
    second = pg_client.get(path + "&cursor=" + page["next_cursor"], headers=headers[member]).json()
    assert len(second["items"]) == 2 and second["next_cursor"] is None
    assert not ({r["id"] for r in page["items"]} & {r["id"] for r in second["items"]})
    assert (
        pg_client.get("/auth/me/activity?collection=ui_preferences", headers=headers[admin]).json()[
            "items"
        ]
        == []
    )
    for bad in ("not-json", "W10", "!"):
        assert (
            pg_client.get("/auth/me/activity?cursor=" + bad, headers=headers[member]).status_code
            == 400
        )
    assert pg_client.get("/auth/me/activity?limit=101", headers=headers[member]).status_code == 422
    assert (
        pg_client.get("/auth/me/activity?collection=users%27", headers=headers[member]).status_code
        == 422
    )
    assert (
        pg_client.get(f"/organizations/{org.id}/activity", headers=headers[member]).status_code
        == 403
    )
    assert pg_client.get(
        f"/organizations/{other.id}/activity", headers=headers[admin]
    ).status_code in (403, 404)
    assert (
        pg_client.get(f"/organizations/{org.id}/activity", headers=headers[admin]).status_code
        == 200
    )
    assert pg_client.get("/auth/me/activity").status_code == 401
    assert (
        PostgresStore(pg._url, migrate=False)
        .workspace_records("ui_preferences", user_id=member)[0]
        .theme
        == "light"
    )


def test_signup_and_logout_audits_do_not_store_access_tokens_or_session_secrets(pg, pg_client):
    response = pg_client.post(
        "/auth/signup",
        json={"name": "Ada", "email": "ada@example.com", "password": "PrivatePass123!"},
    )
    assert response.status_code == 201
    body = response.json()
    actor = UUID(body["user"]["id"])
    access = body["access_token"]
    sessions = pg.get_user_sessions(actor)
    headers = {"Authorization": f"Bearer {access}"}
    before = pg_client.get("/auth/me/activity", headers=headers).json()["items"]
    assert {r["collection"] for r in before} == {"users", "sessions"}
    assert all(r["actor_id"] == str(actor) for r in before)
    assert all(r["request_id"] == response.headers["x-request-id"] for r in before)
    assert "PrivatePass123!" not in str(before) and access not in str(before)
    assert sessions[0].sid not in str(before)
    assert pg_client.post("/auth/logout", headers=headers).status_code == 204
    assert pg_client.get("/auth/me/activity", headers=headers).status_code == 401
    rows = pg.audit_page(actor=actor)
    assert any(r["collection"] == "sessions" and r["operation"] == "deleted" for r in rows)
    assert not any(r["collection"] == "sent" for r in rows)


def test_account_deletion_is_atomic_and_applies_audit_privacy_lifecycle(pg, pg_client, monkeypatch):
    from app.audit_context import context
    from app.auth import create_access_token, hash_password
    from app.workspace_models import FocusBlock

    owner, employee = uuid4(), uuid4()
    for actor in (owner, employee):
        pg.add_user(
            {
                "id": str(actor),
                "email": f"{actor}@example.com",
                "name": "Member",
                "password_hash": hash_password("PrivatePass123!"),
            }
        )
    org = pg.save_organization(
        Organization(name="Team", owner_id=owner, member_ids=[owner, employee], admin_ids=[owner])
    )
    token = context.set({"actor": str(employee), "request": "shared-event"})
    try:
        pg.save_organization_event(
            OrganizationEvent(
                organization_id=org.id,
                booked_by=employee,
                title="Shared meeting",
                starts_at=datetime.now(UTC) + timedelta(days=1),
                ends_at=datetime.now(UTC) + timedelta(days=1, hours=1),
                invited_ids=[owner, employee],
            )
        )
        pg.save_workspace_record(
            "focus_blocks",
            FocusBlock(
                user_id=employee,
                starts_at=datetime.now(UTC),
                ends_at=datetime.now(UTC) + timedelta(hours=1),
            ),
        )
    finally:
        context.reset(token)
    history = pg.audit_page(actor=employee)
    headers = {"Authorization": f"Bearer {create_access_token(employee)}"}
    original = pg.delete_user

    def fail(_):
        raise RuntimeError("Simulated database failure")

    monkeypatch.setattr(pg, "delete_user", fail)
    # The app answers an unexpected failure with a safe 500; nothing is kept.
    failed = pg_client.request(
        "DELETE", "/auth/me", headers=headers, json={"password": "PrivatePass123!"}
    )
    assert failed.status_code == 500
    assert pg.get_user(employee) is not None
    assert pg.get_organization(org.id).member_ids == [owner, employee]
    assert len(pg.workspace_records("focus_blocks", user_id=employee)) == 1
    assert pg.audit_page(actor=employee) == history
    monkeypatch.setattr(pg, "delete_user", original)
    assert (
        pg_client.request(
            "DELETE", "/auth/me", headers=headers, json={"password": "PrivatePass123!"}
        ).status_code
        == 204
    )
    assert pg.get_user(employee) is None
    assert pg.audit_page(actor=employee) == []
    shared = pg.audit_page(organization=org.id)
    assert any(r["collection"] == "organization_events" and r["actor_id"] is None for r in shared)
    assert str(employee) not in str(shared)


def test_workspace_creation_preserves_profile_and_rolls_back_partial_creation(
    pg, pg_client, monkeypatch
):
    from app.auth import create_access_token
    from app.models import Member

    actor = uuid4()
    pg.add_user({"id": str(actor), "email": "ada@example.com", "name": "Ada"})
    original = pg.add_member(
        Member(
            id=actor,
            name="Ada Lovelace",
            email="ada@example.com",
            title="Engineering lead",
            skills="Python",
        )
    )
    headers = {"Authorization": f"Bearer {create_access_token(actor)}"}
    assert (
        pg_client.post("/projects", headers=headers, json={"name": "New", "key": "NEW"}).status_code
        == 201
    )
    assert pg.get_member(actor) == original
    count = len(pg.get_user_organizations(actor))
    history = pg.audit_page(actor=actor)

    def fail(_):
        raise RuntimeError("Simulated project failure")

    monkeypatch.setattr(pg, "add_project", fail)
    # The app answers an unexpected failure with a safe 500; nothing is kept.
    failed = pg_client.post("/projects", headers=headers, json={"name": "Unsaved", "key": "BAD"})
    assert failed.status_code == 500
    assert len(pg.get_user_organizations(actor)) == count
    assert pg.audit_page(actor=actor) == history


def test_concurrent_requests_keep_audit_actor_and_correlation_isolated(pg, pg_client):
    from app.auth import create_access_token

    actors = [uuid4(), uuid4()]
    for actor in actors:
        pg.add_user({"id": str(actor), "email": f"{actor}@example.com", "name": "Member"})

    def change(actor):
        return pg_client.put(
            "/auth/me/appearance",
            headers={"Authorization": f"Bearer {create_access_token(actor)}"},
            json={"theme": "dark"},
        )

    with ThreadPoolExecutor(max_workers=2) as pool:
        responses = list(pool.map(change, actors))
    for actor, response in zip(actors, responses, strict=True):
        assert response.status_code == 200
        [row] = pg.audit_page(actor=actor, collection="ui_preferences")
        assert row["actor_id"] == str(actor)
        assert row["subject_id"] == str(actor)
        assert row["request_id"] == response.headers["x-request-id"]
    assert responses[0].headers["x-request-id"] != responses[1].headers["x-request-id"]


def test_direct_database_writes_are_audited_and_private_review_metadata_stays_private(pg):
    from psycopg.types.json import Jsonb

    manager, employee, org = uuid4(), uuid4(), uuid4()
    review_id = uuid4()
    with pg.connection(write=True) as connection:
        connection.execute("SELECT set_config('arc.actor_id', %s, true)", [str(manager)])
        connection.execute(
            "INSERT INTO arc_records(collection, id, data) VALUES ('saved_reviews', %s, %s)",
            [
                str(review_id),
                Jsonb(
                    {
                        "id": str(review_id),
                        "member_id": str(employee),
                        "organization_id": str(org),
                        "manager_draft": "PRIVATE-DRAFT",
                    }
                ),
            ],
        )
    [row] = pg.audit_page(actor=manager)
    assert row["collection"] == "saved_reviews"
    assert row["request_id"] is None
    assert "PRIVATE-DRAFT" not in str(row)
    assert pg.audit_page(actor=employee) == []
    assert pg.audit_page(organization=org) == []


def test_runtime_boot_refuses_disabled_audit_trigger(pg):
    with pg.connection(write=True) as connection:
        connection.execute("ALTER TABLE arc_records DISABLE TRIGGER arc_records_audit")
    try:
        with pytest.raises(RuntimeError, match="auditing is disabled"):
            PostgresStore(pg._url, migrate=False)
    finally:
        with pg.connection(write=True) as connection:
            connection.execute("ALTER TABLE arc_records ENABLE TRIGGER arc_records_audit")
