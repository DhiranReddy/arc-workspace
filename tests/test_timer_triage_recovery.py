"""Concurrent transitions and retry recovery on memory and real MongoDB."""

from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from threading import Event
from uuid import UUID, uuid4

import pytest
from fastapi import BackgroundTasks
from fastapi.testclient import TestClient

from app.main import app
from app.models import StoryDraft, TriageItem
from app.routers import triage
from tests import test_batch_mutations as batch_tests
from tests.test_plan_review import setup_plan
from tests.test_sprint_lifecycle import make_issue
from tests.test_timers import at

batch_store = batch_tests.batch_store
temporary_mongo = batch_tests.temporary_mongo
isolated_mongo_store = batch_tests.isolated_mongo_store


def timer_setup(client):
    headers, project, sprint, story, base, *_ = setup_plan(client)
    start = datetime.now(UTC) - timedelta(hours=1)
    with at(start):
        response = client.post(
            f"{base}/timer",
            headers=headers,
            json={
                "issue_id": story["id"],
                "expected_run_id": None,
                "operation_id": str(uuid4()),
            },
        )
    assert response.status_code == 200, response.text
    return headers, project, sprint, story, base, response.json()


def action(timer):
    return {
        "operation_id": str(uuid4()),
        "expected_run_id": timer["run_id"],
        "expected_version": timer["version"],
    }


@pytest.mark.parametrize("transition", ["pause", "resume", "stop"])
def test_timer_concurrent_exact_retries_commit_once(batch_store, transition):
    client = TestClient(app)
    headers, project, _, _, base, timer = timer_setup(client)
    if transition == "resume":
        timer = client.post(f"{base}/timer/pause", headers=headers, json=action(timer)).json()
    body = action(timer)
    with ThreadPoolExecutor(max_workers=4) as workers:
        replies = list(
            workers.map(
                lambda _: TestClient(app).post(
                    f"{base}/timer/{transition}",
                    headers=headers,
                    json=body,
                ),
                range(4),
            )
        )
    assert [reply.status_code for reply in replies] == [200] * 4
    assert all(reply.json() == replies[0].json() for reply in replies)
    if transition == "stop":
        logs = client.get(f"{base}/work-logs", headers=headers).json()
        assert len(logs) == 1 and logs[0]["hours_worked"] == 1
        activities = client.get(f"{base}/activity", headers=headers).json()
        assert len([row for row in activities if "logged 1h" in row["message"]]) == 1
        assert batch_store.get_timer(UUID(project["owner_id"])) is None
    else:
        assert replies[0].json()["version"] == timer["version"] + 1


def test_distinct_stops_of_one_run_return_one_settlement(batch_store):
    client = TestClient(app)
    headers, _, _, _, base, timer = timer_setup(client)
    with ThreadPoolExecutor(max_workers=4) as workers:
        replies = list(
            workers.map(
                lambda _: TestClient(app).post(
                    f"{base}/timer/stop",
                    headers=headers,
                    json=action(timer),
                ),
                range(4),
            )
        )
    assert [reply.status_code for reply in replies] == [200] * 4
    assert len(client.get(f"{base}/work-logs", headers=headers).json()) == 1


def test_stale_timer_actions_cannot_touch_a_new_run(batch_store):
    client = TestClient(app)
    headers, project, sprint, _, base, first = timer_setup(client)
    old_stop = action(first)
    assert client.post(f"{base}/timer/stop", headers=headers, json=old_stop).status_code == 200
    next_story = make_issue(client, headers, project, sprint, "A different task", 1)
    started = client.post(
        f"{base}/timer",
        headers=headers,
        json={
            "issue_id": next_story["id"],
            "expected_run_id": None,
            "operation_id": str(uuid4()),
        },
    ).json()
    assert started["run_id"] != first["run_id"]
    assert client.post(f"{base}/timer/stop", headers=headers, json=old_stop).status_code == 200
    for path in ("pause", "resume"):
        assert (
            client.post(f"{base}/timer/{path}", headers=headers, json=action(first)).status_code
            == 409
        )
    assert client.get(f"{base}/timer", headers=headers).json()["run_id"] == started["run_id"]


def test_changed_timer_version_rejects_late_stop(batch_store):
    client = TestClient(app)
    headers, _, _, _, base, timer = timer_setup(client)
    paused = client.post(f"{base}/timer/pause", headers=headers, json=action(timer)).json()
    assert client.post(f"{base}/timer/stop", headers=headers, json=action(timer)).status_code == 409
    assert client.get(f"{base}/timer", headers=headers).json()["version"] == paused["version"]
    assert client.get(f"{base}/work-logs", headers=headers).json() == []


def test_same_story_start_does_not_reset_elapsed_or_log_it(batch_store):
    client = TestClient(app)
    headers, _, _, story, base, timer = timer_setup(client)
    same = client.post(
        f"{base}/timer",
        headers=headers,
        json={
            **action(timer),
            "issue_id": story["id"],
        },
    )
    assert same.status_code == 200 and same.json()["run_id"] == timer["run_id"]
    assert same.json()["elapsed_seconds"] >= 3600
    assert client.get(f"{base}/work-logs", headers=headers).json() == []


def test_stop_failure_retains_frozen_duration_and_rolls_back_log_activity_and_cleanup(
    batch_store, monkeypatch
):
    client = TestClient(app, raise_server_exceptions=False)
    headers, project, _, _, base, timer = timer_setup(client)
    body = action(timer)
    before = client.get(f"{base}/activity", headers=headers).json()
    with monkeypatch.context() as failure:
        failure.setattr(
            batch_store,
            "save_timer_settlement",
            lambda _: (_ for _ in ()).throw(RuntimeError("write failed")),
        )
        assert client.post(f"{base}/timer/stop", headers=headers, json=body).status_code == 500
    frozen = batch_store.get_timer(UUID(project["owner_id"]))
    assert frozen.settling and frozen.started_at is None
    assert client.get(f"{base}/work-logs", headers=headers).json() == []
    assert client.get(f"{base}/activity", headers=headers).json() == before
    with at(datetime.now(UTC) + timedelta(hours=2)):
        stopped = client.post(f"{base}/timer/stop", headers=headers, json=body)
    assert stopped.status_code == 200 and stopped.json()["logged_hours"] == 1


def test_timer_switch_rolls_back_the_old_settlement_if_new_start_fails(batch_store, monkeypatch):
    client = TestClient(app, raise_server_exceptions=False)
    headers, project, sprint, _, base, timer = timer_setup(client)
    next_story = make_issue(client, headers, project, sprint, "Next task", 1)
    body = {**action(timer), "issue_id": next_story["id"]}
    original_save = batch_store.save_timer

    def fail_new(timer_to_save):
        if str(timer_to_save.issue_id) == next_story["id"]:
            raise RuntimeError("Failed to start next timer")
        return original_save(timer_to_save)

    with monkeypatch.context() as failure:
        failure.setattr(batch_store, "save_timer", fail_new)
        assert client.post(f"{base}/timer", headers=headers, json=body).status_code == 500
    current = batch_store.get_timer(UUID(project["owner_id"]))
    assert str(current.run_id) == timer["run_id"] and not current.settling
    assert client.get(f"{base}/work-logs", headers=headers).json() == []
    assert client.post(f"{base}/timer", headers=headers, json=body).status_code == 200
    assert len(client.get(f"{base}/work-logs", headers=headers).json()) == 1


def report_setup(client, batch_store):
    headers, project, _, _, base, *_ = setup_plan(client)
    item = batch_store.save_triage(
        TriageItem(
            project_id=UUID(project["id"]),
            source="github",
            external_id="77",
            title="Recovery",
            body="Original report details",
            url="https://github.com/acme/app/issues/77",
            draft=StoryDraft(title="Recover safely", description="Keep context", story_points=3),
        )
    )
    body = {
        "operation_id": str(uuid4()),
        "expected_version": item.version,
        "title": "Reviewed recovery",
        "description": "Edited details",
        "story_points": 2,
        "acceptance": ["Retry once", "Preserve context"],
    }
    return headers, project, base, item, body


def test_concurrent_webhooks_keep_one_report_and_queue_one_draft(batch_store):
    client = TestClient(app)
    _, project, *_ = setup_plan(client)
    project_id = UUID(project["id"])

    def take(_):
        tasks = BackgroundTasks()
        kept = triage.take_in(
            project_id,
            "github",
            "991",
            "https://github.com/acme/app/issues/991",
            "Retry protection",
            "Details",
            tasks,
        )
        return kept, len(tasks.tasks)

    with ThreadPoolExecutor(max_workers=4) as workers:
        results = list(workers.map(take, range(4)))
    assert len(batch_store.get_project_triage(project_id)) == 1
    assert sum(count for _, count in results) == 1
    assert sum(item is not None for item, _ in results) == 1


def test_legacy_report_identity_is_still_deduplicated(batch_store):
    headers, project, _, item, _ = report_setup(TestClient(app), batch_store)
    assert (
        triage.take_in(UUID(project["id"]), "github", "77", "", "Again", "", BackgroundTasks())
        is None
    )
    assert batch_store.get_triage(item.id) is not None


def test_concurrent_acceptance_with_different_operation_ids_creates_one_story(batch_store):
    client = TestClient(app)
    headers, _, base, item, body = report_setup(client, batch_store)

    def accept(_):
        return TestClient(app).post(
            f"{base}/triage/{item.id}/accept",
            headers=headers,
            json={**body, "operation_id": str(uuid4())},
        )

    with ThreadPoolExecutor(max_workers=4) as workers:
        replies = list(workers.map(accept, range(4)))
    assert [reply.status_code for reply in replies] == [200] * 4
    assert len({reply.json()["id"] for reply in replies}) == 1
    assert len(client.get(f"{base}/issues", headers=headers).json()) == 2
    issue = replies[0].json()
    assert issue["title"] == body["title"] and issue["story_points"] == 2
    assert [criterion["text"] for criterion in issue["checklist"]] == body["acceptance"]
    assert item.url in issue["description"] and "Edited details" in issue["description"]


def test_triage_late_failure_rolls_back_every_write_then_retries(batch_store, monkeypatch):
    client = TestClient(app, raise_server_exceptions=False)
    headers, project, base, item, body = report_setup(client, batch_store)
    before = client.get(f"{base}/issues", headers=headers).json()
    highest = batch_store._highest_issue_number(UUID(project["id"]))
    with monkeypatch.context() as failure:
        failure.setattr(
            batch_store,
            "save_mutation",
            lambda _: (_ for _ in ()).throw(RuntimeError("receipt failed")),
        )
        assert (
            client.post(f"{base}/triage/{item.id}/accept", headers=headers, json=body).status_code
            == 500
        )
    assert batch_store.get_triage(item.id).status == "new"
    assert client.get(f"{base}/issues", headers=headers).json() == before
    first = client.post(f"{base}/triage/{item.id}/accept", headers=headers, json=body)
    assert first.status_code == 200 and first.json()["number"] == highest + 1
    assert (
        client.post(f"{base}/triage/{item.id}/accept", headers=headers, json=body).json()
        == first.json()
    )
    body["title"] = "Changed intent"
    assert (
        client.post(f"{base}/triage/{item.id}/accept", headers=headers, json=body).status_code
        == 409
    )


@pytest.mark.parametrize("verdict", ["accept", "dismiss"])
def test_late_model_draft_never_revives_reviewed_report(batch_store, monkeypatch, verdict):
    client = TestClient(app)
    headers, _, base, item, body = report_setup(client, batch_store)
    item.draft = None
    batch_store.save_triage(item)
    started, release = Event(), Event()

    def delayed(*_):
        started.set()
        assert release.wait(10)
        return StoryDraft(title="Late model draft")

    monkeypatch.setattr(triage, "triage_draft", delayed)
    with ThreadPoolExecutor(max_workers=1) as worker:
        draft = worker.submit(triage._draft, item.id)
        assert started.wait(10)
        try:
            response = client.post(
                f"{base}/triage/{item.id}/{verdict}",
                headers=headers,
                json=body if verdict == "accept" else None,
            )
            assert response.status_code in (200, 204)
        finally:
            release.set()
        draft.result(timeout=10)
    current = batch_store.get_triage(item.id)
    assert current.status == ("accepted" if verdict == "accept" else "dismissed")
    assert current.draft is None


def test_changed_report_draft_rejects_stale_review(batch_store):
    client = TestClient(app)
    headers, _, base, item, body = report_setup(client, batch_store)
    batch_store.save_triage(item.model_copy(update={"version": item.version + 1}))
    response = client.post(f"{base}/triage/{item.id}/accept", headers=headers, json=body)
    assert response.status_code == 409
    assert batch_store.get_triage(item.id).status == "new"


def test_timer_remains_visible_and_can_switch_across_accessible_projects(batch_store):
    from tests.test_sprint_lifecycle import make_sprint

    client = TestClient(app)
    headers, _, _, _, base, first = timer_setup(client)
    other = client.post(
        "/projects", headers=headers, json={"name": "Other team", "key": "OTH"}
    ).json()
    sprint = make_sprint(client, headers, other, "Other sprint", "2026-10-12", "2026-10-23")
    story = make_issue(client, headers, other, sprint, "Other work", 1)
    root = f"/projects/{other['id']}"
    visible = client.get(f"{root}/timer", headers=headers).json()
    assert visible["run_id"] == first["run_id"] and visible["project_id"] == first["project_id"]
    switched = client.post(
        f"{root}/timer", headers=headers, json={**action(first), "issue_id": story["id"]}
    )
    assert switched.status_code == 200
    assert switched.json()["project_id"] == other["id"]
    assert (
        client.get(f"{base}/timer", headers=headers).json()["run_id"] == switched.json()["run_id"]
    )
    assert len(client.get(f"{base}/work-logs", headers=headers).json()) == 1


@pytest.mark.parametrize("kind", ["timer", "triage"])
def test_retry_receipts_cannot_bypass_revoked_membership(batch_store, kind):
    client = TestClient(app)
    if kind == "timer":
        headers, project, _, _, base, timer = timer_setup(client)
        body = action(timer)
        path = f"{base}/timer/pause"
    else:
        headers, project, base, item, body = report_setup(client, batch_store)
        path = f"{base}/triage/{item.id}/accept"
    assert client.post(path, headers=headers, json=body).status_code == 200
    saved = batch_store.get_project(UUID(project["id"])).model_copy(deep=True)
    saved.member_ids = []
    batch_store.save_project(saved)
    assert client.post(path, headers=headers, json=body).status_code == 404


def test_timer_transition_rechecks_live_token_inside_atomic_write(batch_store, monkeypatch):
    client = TestClient(app)
    headers, project, _, _, base, timer = timer_setup(client)
    actor = UUID(project["owner_id"])
    original_atomic = batch_store.atomic
    revoked = False

    def revoke_then_run(callback):
        nonlocal revoked
        if not revoked:
            revoked = True
            account = batch_store.get_user(actor)
            account["token_version"] = str(int(account.get("token_version", "1")) + 1)
            batch_store.add_user(account)
        return original_atomic(callback)

    monkeypatch.setattr(batch_store, "atomic", revoke_then_run)
    response = client.post(f"{base}/timer/pause", headers=headers, json=action(timer))

    assert response.status_code == 401
    assert batch_store.get_timer(actor).version == timer["version"]


def test_an_already_accepted_report_does_not_silently_ignore_a_different_review(batch_store):
    client = TestClient(app)
    headers, _, base, item, body = report_setup(client, batch_store)
    path = f"{base}/triage/{item.id}/accept"
    first = client.post(path, headers=headers, json=body)
    assert first.status_code == 200
    changed = {**body, "operation_id": str(uuid4()), "title": "A different review"}
    refused = client.post(path, headers=headers, json=changed)
    assert refused.status_code == 409 and "already in the backlog" in refused.json()["detail"]
    assert (
        client.get(f"/issues/{first.json()['id']}", headers=headers).json()["title"]
        == body["title"]
    )
