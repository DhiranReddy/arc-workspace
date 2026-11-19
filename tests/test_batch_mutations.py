"""Batch rollback and response-loss recovery, on memory and an isolated replica set.

ARC_TEST_MONGO=1 runs against a temporary local mongod. Alternatively,
ARC_TEST_MONGO_URL explicitly opts into a configured disposable Atlas/replica-set
cluster. Every test uses a unique ``arc_test_*`` database and drops only that
database; the application's configured database is never a test target.
"""

import os
import shutil
import socket
import subprocess
import sys
import time
from base64 import b64encode
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient
from pymongo import MongoClient
from pymongo.errors import PyMongoError

from app.audit_context import context as audit_context
from app.auth import create_access_token
from app.business_models import ExpenseReceipt
from app.config import settings
from app.main import app
from app.models import (
    Attachment,
    HolidayCreate,
    Issue,
    LeaveRequest,
    Memory,
    Organization,
    Project,
    ProjectCreate,
    Recognition,
    Sprint,
    SprintCreate,
    Timer,
    WorkLog,
)
from app.store import MongoStore
from app.store import store as memory_store
from app.workspace_models import OutboxDelivery
from tests.test_plan_review import setup_plan
from tests.test_sprint_lifecycle import PASSWORD, make_issue


def test_bounded_capacity_queries_match_durable_store_contract(batch_store):
    owner = uuid4()
    project = batch_store.save_project(Project(name="Capacity", key="CAP", owner_id=owner))
    batch_store.add_issue(Issue(project_id=project.id, title="First backlog story"))
    batch_store.add_issue(Issue(project_id=project.id, title="Second backlog story"))
    matches, match_total = batch_store.get_project_issues_page(
        project.id, project.key, 0, 1, query_text="story"
    )
    assert match_total == 2 and matches[0].title == "Second backlog story"
    page, total = batch_store.get_backlog_page(project.id, 1, 1)
    assert total == 2 and len(page) == 1 and page[0].title == "Second backlog story"
    if isinstance(batch_store, MongoStore):
        issue_indexes = {row["name"] for row in batch_store.database["issues"].list_indexes()}
        assert "project_id_1_sprint_id_1_split_into_1_rank_1_number_1_id_1" in issue_indexes

    attachment = Attachment(
        project_id=project.id,
        uploaded_by=owner,
        content_type="image/png",
        data=b64encode(b"img").decode(),
        size_bytes=3,
        digest="digest",
    )
    batch_store.add_attachment(attachment)
    assert batch_store.sum_project_attachment_bytes(project.id) == 3

    organization_id = uuid4()
    receipt = ExpenseReceipt(
        organization_id=organization_id,
        user_id=owner,
        record_id=uuid4(),
        content_type="application/pdf",
        digest="receipt",
        data=b64encode(b"pdf").decode(),
        size_bytes=3,
    )
    batch_store.save_workspace_record("expense_receipts", receipt)
    assert (
        batch_store.sum_workspace_payload_bytes("expense_receipts", organization_id=organization_id)
        == 3
    )

    delivery = OutboxDelivery(
        id=uuid4(),
        user_id=owner,
        project_id=project.id,
        kind="assignment",
        actor_id=owner,
        sprint="Sprint",
        issue_ids=[],
        next_attempt=datetime.now(UTC),
    )
    batch_store.save_workspace_record("outbox_deliveries", delivery)
    assert batch_store.due_outbox_page(datetime.now(UTC) + timedelta(seconds=1), 10) == [delivery]

    memories = [
        Memory(project_id=project.id, summary=f"Bounded memory {number}") for number in range(3)
    ]
    batch_store.add_memories(memories)
    memory_page, memory_total = batch_store.collection_page(
        "memories",
        1,
        1,
        order=(("created_at", -1), ("id", -1)),
        project_id=project.id,
    )
    assert memory_total == 3 and len(memory_page) == 1


class _MongoTestUrl(str):
    """Keep credentials out of pytest fixture-value tracebacks."""

    def __repr__(self) -> str:
        return "'mongodb://<redacted test connection>'"


@pytest.fixture(scope="session")
def temporary_mongo(tmp_path_factory):
    external_url = os.environ.get("ARC_TEST_MONGO_URL", "").strip()
    if external_url:
        client = MongoClient(external_url, serverSelectionTimeoutMS=5_000)
        try:
            client.admin.command("ping")
            if not client.admin.command("hello").get("isWritablePrimary"):
                pytest.fail("ARC_TEST_MONGO_URL must point to a writable replica-set primary")
            yield _MongoTestUrl(external_url)
        finally:
            client.close()
        return
    if os.environ.get("ARC_TEST_MONGO") != "1":
        pytest.skip("Set ARC_TEST_MONGO=1 or ARC_TEST_MONGO_URL for real MongoDB transactions")
    executable = shutil.which("mongod")
    if not executable:
        pytest.fail("ARC_TEST_MONGO requires mongod on PATH")
    folder = tmp_path_factory.mktemp("arc-mongo-transactions")
    with socket.socket() as available:
        available.bind(("127.0.0.1", 0))
        port = available.getsockname()[1]
    process = subprocess.Popen(
        [
            executable,
            "--dbpath",
            str(folder),
            "--bind_ip",
            "127.0.0.1",
            "--port",
            str(port),
            "--replSet",
            "arc-test",
            "--logpath",
            str(folder / "mongo.log"),
        ],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    url = f"mongodb://127.0.0.1:{port}/?directConnection=true"
    client = MongoClient(url, serverSelectionTimeoutMS=200)
    try:
        deadline = time.monotonic() + 25
        while True:
            try:
                client.admin.command("ping")
                break
            except PyMongoError:
                if time.monotonic() > deadline or process.poll() is not None:
                    pytest.fail(f"Temporary mongod failed to start; see {folder / 'mongo.log'}")
                time.sleep(0.1)
        client.admin.command(
            "replSetInitiate",
            {
                "_id": "arc-test",
                "members": [{"_id": 0, "host": f"127.0.0.1:{port}"}],
            },
        )
        while not client.admin.command("hello").get("isWritablePrimary"):
            if time.monotonic() > deadline:
                pytest.fail("Temporary replica set did not elect its primary")
            time.sleep(0.1)
        yield _MongoTestUrl(url)
    finally:
        client.close()
        process.terminate()
        process.wait(timeout=15)


@pytest.fixture(params=["memory", "mongo"])
def batch_store(request, monkeypatch):
    if request.param == "memory":
        yield memory_store
        return
    database = request.getfixturevalue("isolated_mongo_store")
    # A fresh uniquely named database is shared by this test run; clear records
    # between cases while retaining indexes. This avoids repeatedly building
    # dozens of indexes on Atlas, which can trigger provider throttling.
    for collection_name in database.database.list_collection_names():
        database.database[collection_name].delete_many({})
    for name, module in list(sys.modules.items()):
        if name.startswith("app.") and getattr(module, "store", None) is memory_store:
            monkeypatch.setattr(module, "store", database)
    yield database


@pytest.fixture(scope="session")
def isolated_mongo_store(temporary_mongo):
    # Atlas limits database names to 38 bytes (9-byte prefix + 29 hex chars).
    database_name = os.environ.get("ARC_TEST_MONGO_DATABASE") or f"arc_test_{uuid4().hex[:29]}"
    if not database_name.startswith("arc_test_") and database_name != "arc_test":
        pytest.fail("ARC_TEST_MONGO_DATABASE must name a disposable arc_test database")
    previous_url, previous_name = settings.mongodb_url, settings.mongodb_database
    settings.mongodb_url = temporary_mongo
    settings.mongodb_database = database_name
    database = None
    try:
        database = MongoStore()
        yield database
    finally:
        if database is not None:
            if os.environ.get("ARC_TEST_MONGO_KEEP_DB") != "1":
                database.client.drop_database(database_name)
            database.client.close()
        settings.mongodb_url, settings.mongodb_database = previous_url, previous_name


def test_mongodb_data_and_indexes_survive_store_restart(temporary_mongo):
    """An app restart reconnects to durable data and recreates its indexes."""
    database_name = os.environ.get("ARC_TEST_MONGO_DATABASE") or f"arc_test_{uuid4().hex[:29]}"
    previous_url, previous_name = settings.mongodb_url, settings.mongodb_database
    first = second = None
    settings.mongodb_url = temporary_mongo
    settings.mongodb_database = database_name
    try:
        first = MongoStore()
        saved = first.save_project(
            Project(
                **ProjectCreate(name="Restart recovery", key="RCR").model_dump(),
                owner_id=uuid4(),
            )
        )
        first.client.close()
        first = None

        second = MongoStore()
        recovered = second.get_project(saved.id)
        assert recovered is not None
        assert recovered.name == "Restart recovery"
        index_names = {index["name"] for index in second.database["projects"].list_indexes()}
        assert "owner_id_1_key_1" in index_names
    finally:
        if second is not None:
            if os.environ.get("ARC_TEST_MONGO_KEEP_DB") != "1":
                second.client.drop_database(database_name)
            second.client.close()
        elif first is not None:
            if os.environ.get("ARC_TEST_MONGO_KEEP_DB") != "1":
                first.client.drop_database(database_name)
            first.client.close()
        settings.mongodb_url, settings.mongodb_database = previous_url, previous_name


def split_setup(client):
    headers, project, sprint, story, base, _, _, _ = setup_plan(client)
    epic = client.post(f"{base}/epics", headers=headers, json={"name": "Payments"}).json()
    source = client.patch(
        f"{base}/issues/{story['id']}",
        headers=headers,
        json={
            "assignee_id": project["owner_id"],
            "priority": "high",
            "epic_id": epic["id"],
            "labels": ["billing"],
            "description": "Original context",
            "checklist": [{"text": "Audit the payment", "done": True}],
        },
    ).json()
    dependent = client.post(
        f"{base}/issues",
        headers=headers,
        json={
            "title": "Receipt",
            "sprint_id": sprint["id"],
            "blocked_by": [source["id"]],
        },
    ).json()
    client.post(
        f"{base}/issues/{source['id']}/comments",
        headers=headers,
        json={"text": "Keep this decision"},
    )
    body = {
        "operation_id": str(uuid4()),
        "expected_version": source["version"],
        "parts": [
            {"title": "Authorize", "story_points": 2, "acceptance": ["Recover safely"]},
            {"title": "Capture", "story_points": 1},
        ],
    }
    path = f"{base}/issues/{source['id']}/split/apply"
    return headers, project, sprint, source, dependent, base, path, body


def test_mongodb_records_and_serves_metadata_only_personal_activity(batch_store):
    if not hasattr(batch_store, "audit_page"):
        pytest.skip("MongoDB audit journal is exercised by the real-store variant")
    actor = uuid4()
    identity = {"id": str(actor), "email": f"{actor}@example.com", "name": "Ada"}
    token = audit_context.set({"actor": str(actor), "request": "test-request"})
    try:
        batch_store.add_user(identity)
        batch_store.add_user({**identity, "name": "Ada Lovelace"})
        organization = Organization(
            name="Audit workspace", owner_id=actor, member_ids=[actor], admin_ids=[actor]
        )
        batch_store.save_organization(organization)
    finally:
        audit_context.reset(token)

    client = TestClient(app)
    headers = {"Authorization": f"Bearer {create_access_token(actor)}"}
    response = client.get(
        "/auth/me/activity",
        headers=headers,
        params={"limit": 1},
    )

    assert response.status_code == 200
    payload = response.json()
    assert payload["durable"] is True
    assert payload["items"]
    assert payload["next_cursor"]
    assert payload["items"][0]["at"].endswith("+00:00")
    events = payload["items"]
    while payload["next_cursor"]:
        response = client.get(
            "/auth/me/activity",
            headers=headers,
            params={"limit": 1, "cursor": payload["next_cursor"]},
        )
        assert response.status_code == 200
        payload = response.json()
        events.extend(payload["items"])
    user_events = [event for event in events if event["collection"] == "users"]
    assert len(user_events) == 2
    created = next(event for event in user_events if event["operation"] == "created")
    updated = next(event for event in user_events if event["operation"] == "updated")
    assert created["collection"] == "users"
    assert created["changed_fields"] == ["email", "name"]
    assert updated["changed_fields"] == ["name"]
    assert all(event["request_id"] == "test-request" for event in events)
    assert "Ada" not in str(user_events)

    response = client.get(f"/organizations/{organization.id}/activity", headers=headers)
    assert response.status_code == 200
    organization_events = response.json()["items"]
    assert len(organization_events) == 1
    assert organization_events[0]["collection"] == "organizations"
    assert organization_events[0]["visibility"] == "organization"

    batch_store.delete_user(actor)
    assert batch_store.audit_page(actor=actor) == []
    retained = batch_store.audit_page(organization=organization.id)
    assert len(retained) == 1
    assert retained[0]["actor_id"] is None


def test_mongodb_signup_persists_and_audits_its_device_session(batch_store):
    if not hasattr(batch_store, "audit_page"):
        pytest.skip("MongoDB session persistence is exercised by the real-store variant")
    email = f"{uuid4()}@example.com"

    response = TestClient(app).post(
        "/auth/signup",
        json={"name": "Session test", "email": email, "password": PASSWORD},
    )

    assert response.status_code == 201
    actor = UUID(response.json()["user"]["id"])
    sessions = batch_store.get_user_sessions(actor)
    assert len(sessions) == 1
    assert sessions[0].sid
    assert any(event["collection"] == "sessions" for event in batch_store.audit_page(actor=actor))


def test_project_activity_page_uses_offset_and_reports_the_untruncated_total(batch_store):
    if not hasattr(batch_store, "audit_page"):
        pytest.skip("MongoDB activity paging is exercised by the real-store variant")
    project_id = uuid4()
    for index in range(35):
        batch_store.record(project_id, None, f"Activity {index}")

    page, total = batch_store.get_project_activity_page(project_id, offset=30, limit=5)

    assert total == 35
    assert len(page) == 5
    assert len({item.id for item in page}) == 5


def test_project_work_log_page_is_database_bounded_and_stably_ordered(batch_store):
    project = batch_store.save_project(
        Project(
            **ProjectCreate(name="Work log pages", key="WLP").model_dump(),
            owner_id=uuid4(),
        )
    )
    sprint = batch_store.add_sprint(
        Sprint(
            **SprintCreate(
                name="Sprint",
                start_date="2026-09-07",
                end_date="2026-09-18",
                committed_story_points=10,
            ).model_dump(),
            project_id=project.id,
        )
    )
    for index in range(35):
        batch_store.add_work_log(
            WorkLog(
                sprint_id=sprint.id,
                member_id=project.owner_id,
                title=f"Log {index}",
                hours_worked=1,
                logged_at=datetime(2026, 9, 7, tzinfo=UTC) + timedelta(minutes=index),
            )
        )

    page, total = batch_store.get_project_work_logs_page(project, offset=30, limit=5)

    assert total == 35
    assert len(page) == 5
    assert [row.title for row in page] == ["Log 4", "Log 3", "Log 2", "Log 1", "Log 0"]


def test_project_recognition_page_preserves_visibility_and_total(batch_store):
    project_id, actor_id, other_id = uuid4(), uuid4(), uuid4()
    for index in range(36):
        batch_store.save_recognition(
            Recognition(
                project_id=project_id,
                member_id=other_id,
                author_id=other_id,
                message=f"Recognition {index}",
                shared=index % 2 == 0,
                created_at=datetime(2026, 9, 7, tzinfo=UTC) + timedelta(minutes=index),
            )
        )
    own = Recognition(
        project_id=project_id,
        member_id=actor_id,
        author_id=other_id,
        message="Private recognition",
        created_at=datetime(2026, 9, 8, tzinfo=UTC),
    )
    batch_store.save_recognition(own)

    page, total = batch_store.get_project_recognitions_page(
        project_id, actor_id, offset=15, limit=5
    )

    assert total == 19
    assert len(page) == 4
    assert all(row.shared or actor_id in (row.member_id, row.author_id) for row in page)
    assert own.id not in {row.id for row in page}


def test_project_leave_request_page_filters_before_count_and_paging(batch_store):
    project_id, visible_id, private_id = uuid4(), uuid4(), uuid4()
    for index in range(36):
        batch_store.save_leave_request(
            LeaveRequest(
                **HolidayCreate(
                    member_id=visible_id if index % 2 == 0 else private_id,
                    start_date="2026-09-07",
                    end_date="2026-09-08",
                ).model_dump(),
                project_id=project_id,
                created_at=datetime(2026, 9, 7, tzinfo=UTC) + timedelta(minutes=index),
            )
        )

    page, total = batch_store.get_project_leave_requests_page(
        project_id, {visible_id}, offset=10, limit=5
    )

    assert total == 18
    assert len(page) == 5
    assert all(row.member_id == visible_id for row in page)


def test_split_preserves_metadata_history_timer_and_dependency_links(batch_store):
    client = TestClient(app)
    headers, project, sprint, source, dependent, base, path, body = split_setup(client)
    batch_store.save_timer(
        Timer(
            id=UUID(project["owner_id"]),
            project_id=UUID(project["id"]),
            issue_id=UUID(source["id"]),
            started_at=datetime.now(UTC) - timedelta(minutes=10),
        )
    )
    result = client.post(path, headers=headers, json=body)
    assert result.status_code == 200, result.text
    children = result.json()["issues"]
    assert len(children) == 2
    for child in children:
        for field in ("assignee_id", "priority", "epic_id", "labels", "sprint_id"):
            assert child[field] == source[field]
        assert child["description"] == source["description"]
        assert child["split_from"] == source["id"]
        assert child["status"] == "todo"
        assert child["checklist"][0]["text"] == "Audit the payment"
        assert child["checklist"][0]["id"] != source["checklist"][0]["id"]
    ids = [child["id"] for child in children]
    archived = client.get(f"/issues/{source['id']}", headers=headers).json()
    assert archived["split_into"] == ids
    refused = client.delete(f"{base}/sprints/{sprint['id']}", headers=headers)
    assert refused.status_code == 409 and "retained split history" in refused.json()["detail"]
    assert client.get(f"/issues/{dependent['id']}", headers=headers).json()["blocked_by"] == ids
    assert source["id"] not in {
        row["id"]
        for row in client.get(
            f"{base}/sprints/{sprint['id']}/issues",
            headers=headers,
        ).json()
    }
    assert client.get(f"{base}/issues/{source['id']}/comments", headers=headers).json()
    assert batch_store.get_timer(UUID(project["owner_id"])) is None
    logs = batch_store.get_project_work_logs(batch_store.get_project(UUID(project["id"])))
    assert len(logs) == 1 and str(logs[0].issue_id) == source["id"]
    assert (
        client.patch(
            f"{base}/issues/{source['id']}", headers=headers, json={"title": "Rewrite"}
        ).status_code
        == 409
    )
    assert client.delete(f"{base}/issues/{source['id']}", headers=headers).status_code == 409
    assert (
        client.post(f"{base}/timer", headers=headers, json={"issue_id": source["id"]}).status_code
        == 409
    )


def test_split_rechecks_live_token_before_applying_its_batch(batch_store, monkeypatch):
    client = TestClient(app)
    headers, project, _, source, dependent, base, path, body = split_setup(client)
    actor = UUID(project["owner_id"])
    original_atomic = batch_store.atomic
    revoked = False

    def revoke_then_run(callback):
        nonlocal revoked
        if not revoked:
            revoked = True
            current = batch_store.get_user(actor)
            current["token_version"] = str(int(current.get("token_version", "1")) + 1)
            batch_store.add_user(current)
        return original_atomic(callback)

    monkeypatch.setattr(batch_store, "atomic", revoke_then_run)
    response = client.post(path, headers=headers, json=body)

    assert response.status_code == 401
    assert batch_store.get_issue(UUID(source["id"])).split_into == []
    assert batch_store.get_issue(UUID(dependent["id"])).blocked_by == [UUID(source["id"])]


@pytest.mark.parametrize("kind", ["split", "plan"])
def test_exact_retry_returns_original_receipt_without_more_writes(batch_store, kind):
    client = TestClient(app)
    if kind == "split":
        headers, _, _, _, _, base, path, body = split_setup(client)
    else:
        headers, _, _, _, base, root, _, body = setup_plan(client)
        path = f"{root}/plan/apply"
        body["operation_id"] = str(uuid4())
    first = client.post(path, headers=headers, json=body)
    assert first.status_code == 200, first.text
    activities = client.get(f"{base}/activity", headers=headers).json()
    issues = client.get(f"{base}/issues", headers=headers).json()
    repeated = client.post(path, headers=headers, json=body)
    assert repeated.status_code == 200 and repeated.json() == first.json()
    assert client.get(f"{base}/activity", headers=headers).json() == activities
    assert client.get(f"{base}/issues", headers=headers).json() == issues
    if kind == "split":
        body["parts"][0]["title"] = "Different intent"
    else:
        body["assignments"][0]["story_points"] = 1
    assert client.post(path, headers=headers, json=body).status_code == 409


@pytest.mark.parametrize("kind", ["split", "plan"])
def test_concurrent_retries_commit_once(batch_store, kind):
    client = TestClient(app)
    if kind == "split":
        headers, _, _, _, _, base, path, body = split_setup(client)
    else:
        headers, _, _, _, base, root, _, body = setup_plan(client)
        path = f"{root}/plan/apply"
        body["operation_id"] = str(uuid4())
    before = client.get(f"{base}/activity", headers=headers).json()
    with ThreadPoolExecutor(max_workers=4) as workers:
        results = list(
            workers.map(
                lambda _: TestClient(app).post(
                    path,
                    headers=headers,
                    json=body,
                ),
                range(4),
            )
        )
    assert [result.status_code for result in results] == [200] * 4
    assert all(result.json() == results[0].json() for result in results)
    assert len(client.get(f"{base}/activity", headers=headers).json()) == len(before) + 1


@pytest.mark.parametrize("kind", ["split", "plan"])
def test_late_failure_rolls_back_every_write_and_story_numbers(batch_store, monkeypatch, kind):
    client = TestClient(app, raise_server_exceptions=False)
    if kind == "split":
        headers, project, _, _, _, base, path, body = split_setup(client)
    else:
        headers, project, sprint, _, base, root, _, _ = setup_plan(client)
        make_issue(client, headers, project, sprint, "Second commitment", 2)
        proposal = client.post(f"{root}/plan", headers=headers).json()
        body = {
            "revision": proposal["revision"],
            "assignments": proposal["assignments"],
            "operation_id": str(uuid4()),
        }
        path = f"{root}/plan/apply"
    before = client.get(f"{base}/issues", headers=headers).json()
    activities = client.get(f"{base}/activity", headers=headers).json()
    counter = batch_store._highest_issue_number(UUID(project["id"]))

    def fail_receipt(_):
        raise RuntimeError("Injected failure after all writes, before commit")

    with monkeypatch.context() as failure:
        failure.setattr(batch_store, "save_mutation", fail_receipt)
        assert client.post(path, headers=headers, json=body).status_code == 500
    assert client.get(f"{base}/issues", headers=headers).json() == before
    assert client.get(f"{base}/activity", headers=headers).json() == activities
    assert batch_store.get_mutation(UUID(body["operation_id"])) is None
    retry = client.post(path, headers=headers, json=body)
    assert retry.status_code == 200, retry.text
    if kind == "split":
        assert [row["number"] for row in retry.json()["issues"]] == [counter + 1, counter + 2]


def test_split_stale_review_and_keep_original(batch_store):
    client = TestClient(app)
    headers, _, _, source, dependent, base, path, body = split_setup(client)
    client.patch(f"{base}/issues/{source['id']}", headers=headers, json={"title": "New title"})
    assert client.post(path, headers=headers, json=body).status_code == 409
    current = client.get(f"/issues/{source['id']}", headers=headers).json()
    body.update(expected_version=current["version"], keep_original=True)
    assert client.post(path, headers=headers, json=body).status_code == 200
    assert client.get(f"/issues/{source['id']}", headers=headers).json()["split_into"] == []
    assert client.get(f"/issues/{dependent['id']}", headers=headers).json()["blocked_by"] == [
        source["id"]
    ]


def test_receipt_is_an_immutable_snapshot_and_rechecks_membership(batch_store):
    client = TestClient(app)
    headers, project, _, _, _, base, path, body = split_setup(client)
    first = client.post(path, headers=headers, json=body)
    assert first.status_code == 200
    child = first.json()["issues"][0]
    client.patch(f"{base}/issues/{child['id']}", headers=headers, json={"title": "Later team edit"})
    assert client.post(path, headers=headers, json=body).json() == first.json()
    saved_project = batch_store.get_project(UUID(project["id"])).model_copy(deep=True)
    saved_project.member_ids = []
    batch_store.save_project(saved_project)
    assert client.post(path, headers=headers, json=body).status_code == 404


def test_plan_later_version_conflict_rolls_back_earlier_assignments(batch_store, monkeypatch):
    client = TestClient(app)
    headers, project, sprint, _, base, root, _, _ = setup_plan(client)
    second = make_issue(client, headers, project, sprint, "Second story", 1)
    client.patch(
        f"{base}/issues/{second['id']}",
        headers=headers,
        json={"description": "Payments maintenance"},
    )
    proposal = client.post(f"{root}/plan", headers=headers).json()
    body = {
        "revision": proposal["revision"],
        "assignments": proposal["assignments"],
        "operation_id": str(uuid4()),
    }
    before = client.get(f"{base}/issues", headers=headers).json()
    original_save = batch_store.compare_and_save_issue
    count = 0

    def conflict_on_second(issue, version):
        nonlocal count
        count += 1
        return None if count == 2 else original_save(issue, version)

    monkeypatch.setattr(batch_store, "compare_and_save_issue", conflict_on_second)
    rejected = client.post(f"{root}/plan/apply", headers=headers, json=body)
    assert rejected.status_code == 409
    assert "No assignments were saved" in rejected.json()["detail"]
    assert client.get(f"{base}/issues", headers=headers).json() == before


def test_plan_effects_run_only_after_commit_and_not_on_replay(batch_store, monkeypatch):
    client = TestClient(app, raise_server_exceptions=False)
    headers, _, _, _, _, root, _, body = setup_plan(client)
    body["operation_id"] = str(uuid4())
    with monkeypatch.context() as failure:

        def reject(_):
            raise RuntimeError("Commit failed")

        failure.setattr(batch_store, "save_mutation", reject)
        assert client.post(f"{root}/plan/apply", headers=headers, json=body).status_code == 500
    assert batch_store.workspace_records("outbox_deliveries") == []
    assert client.post(f"{root}/plan/apply", headers=headers, json=body).status_code == 200
    assert client.post(f"{root}/plan/apply", headers=headers, json=body).status_code == 200
    deliveries = batch_store.workspace_records("outbox_deliveries")
    assert len({row.id for row in deliveries}) == len(deliveries)


@pytest.mark.parametrize("invalid", ["title", "acceptance", "points"])
def test_invalid_split_review_is_rejected_before_writes(batch_store, invalid):
    client = TestClient(app)
    headers, _, _, _, _, base, path, body = split_setup(client)
    before = client.get(f"{base}/issues", headers=headers).json()
    if invalid == "title":
        body["parts"][0]["title"] = "   "
    elif invalid == "acceptance":
        body["parts"][0]["acceptance"] = ["   "]
    else:
        body["parts"][0]["story_points"] = -1
    assert client.post(path, headers=headers, json=body).status_code == 422
    assert client.get(f"{base}/issues", headers=headers).json() == before
