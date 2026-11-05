"""Batch rollback and response-loss recovery, on memory and an isolated replica set.

ARC_TEST_MONGO=1 runs the same tests against a temporary local mongod. It never
uses .env or an existing server and only drops databases created by this fixture.
"""

import os
import shutil
import socket
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient
from pymongo import MongoClient
from pymongo.errors import PyMongoError

from app.config import settings
from app.main import app
from app.models import Timer
from app.store import MongoStore
from app.store import store as memory_store
from tests.test_plan_review import setup_plan
from tests.test_sprint_lifecycle import make_issue


@pytest.fixture(scope="session")
def temporary_mongo(tmp_path_factory):
    if os.environ.get("ARC_TEST_MONGO") != "1":
        pytest.skip("Enable ARC_TEST_MONGO=1 to test real MongoDB transactions")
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
        yield url
    finally:
        client.close()
        process.terminate()
        process.wait(timeout=15)


@pytest.fixture(params=["memory", "mongo"])
def batch_store(request, monkeypatch):
    if request.param == "memory":
        yield memory_store
        return
    url = request.getfixturevalue("temporary_mongo")
    database_name = f"arc_test_batch_{uuid4().hex}"
    monkeypatch.setattr(settings, "mongodb_url", url)
    monkeypatch.setattr(settings, "mongodb_database", database_name)
    database = MongoStore()
    for name, module in list(sys.modules.items()):
        if name.startswith("app.") and getattr(module, "store", None) is memory_store:
            monkeypatch.setattr(module, "store", database)
    try:
        yield database
    finally:
        database.client.drop_database(database_name)
        database.client.close()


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
