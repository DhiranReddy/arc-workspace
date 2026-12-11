"""GitHub webhooks and CSV imports: the two ways work arrives from somewhere else."""

import hashlib
import hmac
import json
from uuid import UUID

from fastapi.testclient import TestClient

from app.main import app
from app.store import store
from tests.test_review import team
from tests.test_sprint_lifecycle import make_issue, make_sprint


def test_members_can_read_connection_status_but_never_secrets_or_change_connections() -> None:
    client = TestClient(app)
    project, ada, grace, _ = team(client)
    base = f"/projects/{project['id']}/integrations"
    connected = client.put(
        f"{base}/slack",
        headers=ada,
        json={"webhook_url": "https://hooks.slack.com/services/T123/B123/private-secret"},
    )
    assert connected.status_code == 200
    status = client.get(base, headers=grace)
    assert status.status_code == 200
    assert status.json()["slack_connected"] is True
    assert set(status.json()) == {
        "slack_connected",
        "github_connected",
        "sentry_connected",
        "slack_command_connected",
        "slack_oauth_available",
        "github_oauth_available",
    }
    assert "private-secret" not in status.text
    assert client.delete(f"{base}/slack", headers=grace).status_code == 403


def test_connecting_integration_rechecks_token_before_persisting_secret(monkeypatch) -> None:
    client = TestClient(app)
    project, ada, _, _ = team(client)
    actor = UUID(project["owner_id"])
    original_atomic = store.atomic
    revoked = False

    def revoke_then_run(callback):
        nonlocal revoked
        if not revoked:
            revoked = True
            account = store.get_user(actor)
            account["token_version"] = str(int(account.get("token_version", "1")) + 1)
            store.add_user(account)
        return original_atomic(callback)

    monkeypatch.setattr(store, "atomic", revoke_then_run)
    response = client.put(
        f"/projects/{project['id']}/integrations/slack",
        headers=ada,
        json={"webhook_url": "https://hooks.slack.com/services/T/B/private"},
    )

    assert response.status_code == 401
    assert store.get_integrations(UUID(project["id"])).slack_webhook_url is None


JIRA = """Summary,Description,Issue Type,Story Points,Status,Assignee,Labels
Rebuild checkout,"Cards, wallets and retries",Story,5,To Do,grace@example.com,"Payments, Launch"
Fix refund rounding,,Bug,2,In Progress,Grace,Payments|Bug
Delete dead flags,,Task,huge,Backlog,someone@elsewhere.com,cleanup
Old work,,Story,8,Done,,legacy
,Nothing here,Story,3,To Do,,ignored
"""


def merged_pull(title="Ship it", body="", branch="main", login="gracehopper"):
    return {
        "action": "closed",
        "pull_request": {
            "title": title,
            "body": body,
            "merged": True,
            "head": {"ref": branch},
            "user": {"login": login},
        },
    }


def signed(client, project_id, secret, payload, event="pull_request"):
    body = json.dumps(payload).encode()
    signature = "sha256=" + hmac.new(secret.encode(), body, hashlib.sha256).hexdigest()
    return client.post(
        f"/integrations/github/{project_id}",
        content=body,
        headers={
            "X-Hub-Signature-256": signature,
            "X-GitHub-Event": event,
            "Content-Type": "application/json",
        },
    )


def test_a_merged_pull_request_finishes_the_story_it_names() -> None:
    client = TestClient(app)
    project, ada, grace, grace_id = team(client)
    base = f"/projects/{project['id']}"
    client.patch(f"{base}/members/{grace_id}", headers=ada, json={"github_login": "gracehopper"})
    sprint = make_sprint(client, ada, project, "Sprint 5", "2026-09-14", "2026-09-25")
    story = make_issue(client, ada, project, sprint, "Refund webhooks", 5)
    secret = client.post(f"{base}/integrations/github", headers=ada).json()

    assert secret["webhook_path"] == f"/integrations/github/{project['id']}"
    sent = signed(
        client,
        project["id"],
        secret["secret"],
        merged_pull(branch=f"feature/{project['key']}-1-refunds"),
    )
    replayed = signed(
        client,
        project["id"],
        secret["secret"],
        merged_pull(branch=f"feature/{project['key']}-1-refunds"),
    )

    assert (sent.status_code, replayed.status_code) == (204, 204)
    stories = client.get(f"{base}/issues", headers=ada).json()
    [issue] = [story_json for story_json in stories if story_json["id"] == story["id"]]
    assert issue["status"] == "done" and issue["number"] == 1
    # Nobody owned it, so the person who merged it does.
    assert issue["assignee_id"] == grace_id
    assert (
        client.get(f"{base}/activity", headers=ada)
        .json()[0]["message"]
        .startswith(f"{project['key']}-1 Refund webhooks was finished by @gracehopper")
    )
    activities = client.get(f"{base}/activity", headers=ada).json()
    assert (
        sum(
            f"{project['key']}-1 Refund webhooks was finished" in row["message"]
            for row in activities
        )
        == 1
    )


def test_stale_open_event_does_not_regress_a_closed_pull_request() -> None:
    client = TestClient(app)
    project, ada, *_ = team(client)
    base = f"/projects/{project['id']}"
    sprint = make_sprint(client, ada, project, "Sprint 5", "2026-09-14", "2026-09-25")
    story = make_issue(client, ada, project, sprint, "Refund webhooks", 5)
    secret = client.post(f"{base}/integrations/github", headers=ada).json()["secret"]

    def deliver(action, state, merged=False):
        payload = merged_pull(title=f"{project['key']}-1: refunds")
        payload["action"] = action
        payload["pull_request"].update(
            {
                "html_url": "https://github.com/acme/app/pull/7",
                "number": 7,
                "merged": merged,
                "state": state,
            }
        )
        return signed(client, project["id"], secret, payload)

    assert deliver("closed", "closed").status_code == 204
    assert deliver("opened", "open").status_code == 204
    [updated] = [
        row
        for row in client.get(f"{base}/issues", headers=ada).json()
        if row["id"] == story["id"]
    ]
    assert updated["pull_requests"][0]["state"] == "closed"

    assert deliver("reopened", "open").status_code == 204
    [reopened] = [
        row
        for row in client.get(f"{base}/issues", headers=ada).json()
        if row["id"] == story["id"]
    ]
    assert reopened["pull_requests"][0]["state"] == "open"


def test_github_secret_rotation_rejects_the_previous_secret() -> None:
    client = TestClient(app)
    project, ada, *_ = team(client)
    base = f"/projects/{project['id']}"
    previous = client.post(f"{base}/integrations/github", headers=ada).json()["secret"]
    current = client.post(f"{base}/integrations/github", headers=ada).json()["secret"]
    assert previous != current
    assert signed(client, project["id"], previous, {}, event="push").status_code == 401
    assert signed(client, project["id"], current, {}, event="push").status_code == 204


def test_missing_pull_request_payload_is_ignored_after_signature_check() -> None:
    client = TestClient(app)
    project, ada, *_ = team(client)
    secret = client.post(f"/projects/{project['id']}/integrations/github", headers=ada).json()[
        "secret"
    ]
    assert signed(client, project["id"], secret, {}, event="pull_request").status_code == 204


def test_an_event_without_a_matching_signature_changes_nothing() -> None:
    client = TestClient(app)
    project, ada, grace, grace_id = team(client)
    base = f"/projects/{project['id']}"
    sprint = make_sprint(client, ada, project, "Sprint 5", "2026-09-14", "2026-09-25")
    make_issue(client, ada, project, sprint, "Refund webhooks", 5)
    secret = client.post(f"{base}/integrations/github", headers=ada).json()["secret"]
    body = json.dumps(merged_pull(title=f"{project['key']}-1 done")).encode()

    forged = client.post(
        f"/integrations/github/{project['id']}",
        content=body,
        headers={"X-Hub-Signature-256": "sha256=" + "f" * 64, "X-GitHub-Event": "pull_request"},
    )
    other_project = client.post(
        "/integrations/github/00000000-0000-0000-0000-000000000000", content=body
    )
    ignored_event = signed(
        client, project["id"], secret, merged_pull(title=f"{project['key']}-1"), event="push"
    )
    unmerged = signed(
        client,
        project["id"],
        secret,
        {"action": "closed", "pull_request": {"title": f"{project['key']}-1", "merged": False}},
    )

    assert (forged.status_code, other_project.status_code) == (401, 404)
    assert (ignored_event.status_code, unmerged.status_code) == (204, 204)
    assert [i["status"] for i in client.get(f"{base}/issues", headers=ada).json()] == ["todo"]


def test_an_oversized_github_event_is_rejected_before_processing() -> None:
    client = TestClient(app)
    project, ada, *_ = team(client)
    secret = client.post(f"/projects/{project['id']}/integrations/github", headers=ada).json()[
        "secret"
    ]
    body = b"x" * (2 * 1024 * 1024 + 1)
    signature = "sha256=" + hmac.new(secret.encode(), body, hashlib.sha256).hexdigest()

    response = client.post(
        f"/integrations/github/{project['id']}",
        content=body,
        headers={"X-Hub-Signature-256": signature, "X-GitHub-Event": "pull_request"},
    )

    assert response.status_code == 413


def test_a_signed_non_utf8_github_event_is_ignored_without_a_server_error() -> None:
    client = TestClient(app)
    project, ada, *_ = team(client)
    secret = client.post(f"/projects/{project['id']}/integrations/github", headers=ada).json()[
        "secret"
    ]
    body = b"\xff"
    signature = "sha256=" + hmac.new(secret.encode(), body, hashlib.sha256).hexdigest()

    response = client.post(
        f"/integrations/github/{project['id']}",
        content=body,
        headers={"X-Hub-Signature-256": signature, "X-GitHub-Event": "pull_request"},
    )

    assert response.status_code == 204


def test_a_jira_export_comes_in_as_a_backlog_with_its_problems_named() -> None:
    client = TestClient(app)
    project, ada, grace, grace_id = team(client)
    base = f"/projects/{project['id']}"

    preview = client.post(f"{base}/import", headers=ada, json={"csv": JIRA}).json()

    assert [
        (row["title"], row["story_points"], row["issue_type"], row["assignee_name"])
        for row in preview["rows"]
    ] == [
        ("Rebuild checkout", 5, "story", "Grace"),
        ("Fix refund rounding", 2, "bug", "Grace"),
        ("Delete dead flags", 0, "task", "someone@elsewhere.com"),
    ]
    assert preview["imported"] == 0
    assert preview["rows"][0]["labels"] == ["payments", "launch"]
    assert client.get(f"{base}/backlog", headers=ada).json() == []
    warnings = " ".join(preview["warnings"])
    assert "1 rows had no title" in warnings
    assert "1 finished stories were left out" in warnings
    assert "not a number" in warnings and "someone@elsewhere.com" in warnings

    done = client.post(f"{base}/import", headers=ada, json={"csv": JIRA, "dry_run": False}).json()
    backlog = client.get(f"{base}/backlog", headers=ada).json()

    assert done["imported"] == 3
    assert [story["title"] for story in backlog] == [row["title"] for row in preview["rows"]]
    assert [story["number"] for story in backlog] == [1, 2, 3]
    assert backlog[0]["assignee_id"] == grace_id
    assert [story["labels"] for story in backlog] == [
        ["payments", "launch"],
        ["payments", "bug"],
        ["cleanup"],
    ]


def test_an_unreadable_file_is_refused_before_anything_is_written() -> None:
    client = TestClient(app)
    project, ada, grace, grace_id = team(client)
    base = f"/projects/{project['id']}"

    nonsense = client.post(
        f"{base}/import", headers=ada, json={"csv": "a,b\\n1,2", "dry_run": False}
    ).json()

    assert nonsense["rows"] == [] and nonsense["imported"] == 0
    assert "No title column found" in nonsense["warnings"][0]
    assert client.post(f"{base}/import", headers=grace, json={"csv": JIRA}).status_code == 403


def test_finished_csv_work_is_restored_only_with_verified_sprint_dates() -> None:
    client = TestClient(app)
    project, ada, *_ = team(client)
    base = f"/projects/{project['id']}"
    sprint = make_sprint(client, ada, project, "Sprint 5", "2026-09-14", "2026-09-25")
    csv = """Summary,Status,Sprint,Resolution Date,Story Points
Shipped checkout,Done,Sprint 5,18/Sep/26 04:30 PM,8
Outside window,Done,Sprint 5,2026-09-30,3
Unknown sprint,Done,Sprint 4,2026-09-18,2
"""

    preview = client.post(f"{base}/import", headers=ada, json={"csv": csv}).json()
    assert len(preview["rows"]) == 1
    row = preview["rows"][0]
    assert (row["title"], row["status"], row["completed_on"]) == (
        "Shipped checkout",
        "done",
        "2026-09-18",
    )
    assert (row["sprint_id"], row["sprint_name"]) == (sprint["id"], "Sprint 5")
    assert "2 finished stories were left out" in " ".join(preview["warnings"])

    saved = client.post(f"{base}/import", headers=ada, json={"csv": csv, "dry_run": False}).json()
    assert saved["imported"] == 1
    [issue] = client.get(f"{base}/issues", headers=ada).json()
    assert (issue["sprint_id"], issue["status"], issue["completed_on"]) == (
        sprint["id"],
        "done",
        "2026-09-18",
    )


def test_a_pull_request_shows_on_its_story_as_it_moves_along() -> None:
    client = TestClient(app)
    project, ada, *_ = team(client)
    base = f"/projects/{project['id']}"
    sprint = make_sprint(client, ada, project, "Sprint 5", "2026-09-14", "2026-09-25")
    story = make_issue(client, ada, project, sprint, "Refund webhooks", 5)
    secret = client.post(f"{base}/integrations/github", headers=ada).json()["secret"]
    key = f"{project['key']}-1"

    def event(action, **pull):
        payload = merged_pull(title=f"{key}: refunds", login="grace")
        payload["action"] = action
        payload["pull_request"].update(
            {
                "html_url": "https://github.com/acme/app/pull/7",
                "number": 7,
                "merged": False,
                "state": "open",
                **pull,
            }
        )
        signed(client, project["id"], secret, payload)
        [shown] = [
            i for i in client.get(f"{base}/issues", headers=ada).json() if i["id"] == story["id"]
        ]
        return shown

    opened = event("opened")
    assert opened["pull_requests"] == [
        {
            "url": "https://github.com/acme/app/pull/7",
            "number": 7,
            "title": f"{key}: refunds",
            "state": "open",
            "author": "grace",
        }
    ]
    assert opened["status"] == "todo" and opened["version"] == story["version"]

    merged = event("closed", merged=True, state="closed")
    assert [pr["state"] for pr in merged["pull_requests"]] == ["merged"]  # one PR, updated
    assert merged["status"] == "done"
