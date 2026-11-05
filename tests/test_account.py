"""A person's own data: exporting it, and erasing it."""

from datetime import UTC, datetime
from uuid import UUID

from fastapi.testclient import TestClient

from app import ratelimit
from app.main import app
from app.store import store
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
