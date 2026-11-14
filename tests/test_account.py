"""A person's own data: exporting it, and erasing it."""

from datetime import UTC, datetime
from uuid import UUID

from fastapi.testclient import TestClient

from app import ratelimit
from app.config import settings
from app.main import app
from app.routers import account
from app.store import store
from app.workspace_models import (
    CommentDraftRecord,
    JournalDraftRecord,
    OutboxDelivery,
    ReviewDraftRecord,
)
from tests.test_review import team
from tests.test_sprint_lifecycle import PASSWORD, make_issue, make_sprint


def erase(client, headers, password=PASSWORD):
    return client.request('DELETE', '/auth/me', headers=headers, json={'password': password})


def test_an_export_holds_what_is_about_you_and_nothing_of_anyone_else() -> None:
    client = TestClient(app)
    project, ada, grace, grace_id = team(client)
    base = f"/projects/{project['id']}"
    today = datetime.now(UTC).date().isoformat()
    client.post(f'{base}/work-entries', headers=grace, json=[{'day': today, 'text': 'Mine'}])
    client.post(f'{base}/work-entries', headers=ada, json=[{'day': today, 'text': "Ada's"}])
    client.post(f'{base}/members/{grace_id}/goals', headers=grace,
                json={'period': '2026-Q4', 'text': 'Own billing'})

    exported = client.get('/auth/me/export', headers=grace).json()

    assert exported['account']['email'] == 'grace@example.com'
    assert 'password_hash' not in exported['account']
    [membership] = exported['projects']
    assert membership['role'] == 'member'
    assert [entry['text'] for entry in membership['journal']] == ['Mine']
    assert [goal['text'] for goal in membership['goals']] == ['Own billing']


def test_account_export_rejects_an_oversized_synchronous_response(monkeypatch) -> None:
    client = TestClient(app)
    _project, _ada, grace, _grace_id = team(client)
    monkeypatch.setattr(account, "MAX_ACCOUNT_EXPORT_RECORDS", 0)

    response = client.get('/auth/me/export', headers=grace)
    assert response.status_code == 422
    assert "assisted export" in response.json()["detail"]


def test_account_export_rejects_an_oversized_json_body(monkeypatch) -> None:
    client = TestClient(app)
    _project, _ada, grace, _grace_id = team(client)
    monkeypatch.setattr(settings, "max_account_export_bytes", 1_000_000)
    # The lower validated setting remains far above a normal test export; make
    # the user's saved data sufficiently large to cross it.
    client.post('/auth/me/impact/2026-11', headers=grace, json={'text': 'x' * 12_000, 'version': 0})
    monkeypatch.setattr(settings, "max_account_export_bytes", 1)
    response = client.get('/auth/me/export', headers=grace)
    assert response.status_code == 422


def test_erasing_an_account_takes_what_is_personal_and_leaves_the_teams_record() -> None:
    client = TestClient(app)
    project, ada, grace, grace_id = team(client)
    base = f"/projects/{project['id']}"
    today = datetime.now(UTC).date().isoformat()
    sprint = make_sprint(client, ada, project, 'Sprint 5', '2026-09-14', '2026-09-25')
    shipped = make_issue(client, ada, project, sprint, 'Shipped', 5)
    open_story = make_issue(client, ada, project, sprint, 'Open', 3)
    for story in (shipped, open_story):
        client.patch(f"{base}/issues/{story['id']}", headers=ada, json={'assignee_id': grace_id})
    client.patch(f"{base}/issues/{shipped['id']}", headers=grace, json={'status': 'done'})
    client.post(f'{base}/work-entries', headers=grace, json=[{'day': today, 'text': 'Mine'}])
    client.post(f'{base}/memories', headers=grace, json=[{'summary': 'Deploys need two reviews'}])
    client.post(f'{base}/memories', headers=ada,
                json=[{'summary': 'Grace knows billing', 'member_id': grace_id}])

    assert erase(client, grace, 'wrong password').status_code == 403
    assert erase(client, grace).status_code == 204

    assert client.post('/auth/login', json={
        'email': 'grace@example.com', 'password': PASSWORD}).status_code == 401
    stories = client.get(f'{base}/issues', headers=ada).json()
    issues = {story['title']: story['assignee_id'] for story in stories}
    assert issues == {'Shipped': grace_id, 'Open': None}
    memories = client.get(f'{base}/memories', headers=ada).json()
    feed = [item['message'] for item in client.get(f'{base}/activity', headers=ada).json()]
    # What happened stays; her name does not.
    assert any('A former member finished Shipped' == line for line in feed)
    assert not any('Grace' in line for line in feed)
    # Team knowledge she wrote stays, without her name; what was filed about her goes.
    assert [(m['summary'], m['author_id']) for m in memories] == [
        ('Deploys need two reviews', None)
    ]
    assert store.work_entries == {}
    assert client.get('/projects', headers=ada).json()[0]['member_ids'] == [project['owner_id']]


def test_an_owner_hands_a_shared_project_over_before_leaving_and_a_solo_one_goes() -> None:
    client = TestClient(app)
    project, ada, grace, grace_id = team(client)

    refused = erase(client, ada)
    assert refused.status_code == 409 and 'A' in refused.json()['detail']

    assert client.post(
        f"/projects/{project['id']}/transfer", headers=ada,
        json={'member_id': grace_id, 'password': 'wrong password'},
    ).status_code == 403
    client.post(
        f"/projects/{project['id']}/transfer", headers=ada,
        json={'member_id': grace_id, 'password': PASSWORD},
    )
    assert erase(client, ada).status_code == 409  # Organization ownership is separate.
    assert client.post(f"/organizations/{project['organization_id']}/transfer", headers=ada,
                       json={'member_id': grace_id, 'password': PASSWORD}).status_code == 200
    own = client.post('/projects', headers=ada, json={'name': 'Solo', 'key': 'SOLO'}).json()
    make_sprint(client, ada, own, 'Only sprint', '2026-09-14', '2026-09-25')

    assert erase(client, ada).status_code == 204
    assert [p['name'] for p in client.get('/projects', headers=grace).json()] == ['A']
    assert all(sprint.project_id != own['id'] for sprint in store.sprints.values())


def test_deleting_a_solo_project_removes_queued_delivery_and_private_drafts() -> None:
    client = TestClient(app)
    project, ada, _, grace_id = team(client)
    owner = UUID(project["owner_id"])
    own = client.post('/projects', headers=ada, json={'name': 'Solo', 'key': 'SOLO'}).json()
    project_id = UUID(own["id"])
    sprint = make_sprint(client, ada, own, 'Solo sprint', '2026-09-14', '2026-09-25')
    issue = make_issue(client, ada, own, sprint, 'Private draft source', 2)

    records = (
        JournalDraftRecord(
            id=UUID(int=1), user_id=owner, project_id=project_id, revision="1", draft={}
        ),
        CommentDraftRecord(
            id=UUID(int=2),
            user_id=owner,
            project_id=project_id,
            issue_id=UUID(issue["id"]),
            revision="1",
            draft={},
        ),
        ReviewDraftRecord(
            id=UUID(int=3),
            user_id=owner,
            project_id=project_id,
            kind="triage",
            entity_id=UUID(issue["id"]),
            revision="1",
            record={},
        ),
        OutboxDelivery(
            id=UUID(int=4),
            user_id=owner,
            project_id=project_id,
            kind="assignment",
            actor_id=owner,
            sprint="Solo",
            issue_ids=[UUID(issue["id"])],
        ),
    )
    collections = ("journal_drafts", "comment_drafts", "review_drafts", "outbox_deliveries")
    for collection, record in zip(collections, records, strict=True):
        store.save_workspace_record(collection, record)

    assert erase(client, ada).status_code == 409  # shared project still needs transfer
    assert client.post(
        f"/projects/{project['id']}/transfer", headers=ada,
        json={'member_id': grace_id, 'password': PASSWORD},
    ).status_code == 200
    assert client.post(
        f"/organizations/{project['organization_id']}/transfer", headers=ada,
        json={'member_id': grace_id, 'password': PASSWORD},
    ).status_code == 200
    assert erase(client, ada).status_code == 204
    assert store.get_project(project_id) is None
    assert project_id not in store.counters
    for collection in ("journal_drafts", "comment_drafts", "review_drafts", "outbox_deliveries"):
        assert not store.workspace_records(collection, project_id=project_id)


def test_destructive_password_guesses_share_one_account_level_limit() -> None:
    client = TestClient(app)
    project, ada, _, grace_id = team(client)
    path = f"/projects/{project['id']}/transfer"

    for _ in range(ratelimit.REAUTH_LIMIT):
        refused = client.post(
            path, headers=ada, json={'member_id': grace_id, 'password': 'wrong password'}
        )
        assert refused.status_code == 403

    blocked = erase(client, ada, 'still wrong')
    assert blocked.status_code == 429
    assert blocked.headers['Retry-After'].isdigit()
    # A remembered correct password is not locked out by guesses from a stolen session.
    assert erase(client, ada, PASSWORD).status_code == 409


def test_account_deletion_rechecks_live_token_before_erasing_data() -> None:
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

    store.atomic = revoke_then_run
    try:
        response = erase(client, ada)
    finally:
        store.atomic = original_atomic

    assert response.status_code == 401
    assert store.get_user(actor) is not None
    assert store.get_project(UUID(project["id"])) is not None
