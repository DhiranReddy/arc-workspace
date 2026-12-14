"""The sign-up-free demo: a filled workspace, nothing sent, gone after a day."""

from datetime import UTC, datetime, timedelta
from uuid import UUID

from fastapi.testclient import TestClient

from app.main import app
from app.routers.account import sweep_guests
from app.store import store


def test_a_guest_gets_a_filled_workspace_sends_nothing_and_is_erased_after_a_day() -> None:
    client = TestClient(app)
    reply = client.post('/auth/demo')
    assert reply.status_code == 201
    body = reply.json()
    assert body['user']['guest'] is True
    assert body['user']['confirmation_pending'] is False
    headers = {'Authorization': f"Bearer {body['access_token']}"}
    [project] = client.get('/projects', headers=headers).json()
    assert project['name'] == 'Northstar Studio'

    base = f"/projects/{project['id']}"
    for method, path, payload in [
        ('post', f'{base}/invitations', {'email': 'someone@example.org'}),
        ('put', f'{base}/integrations/slack',
         {'webhook_url': 'https://hooks.slack.com/services/T/B/x'}),
        ('post', f'{base}/integrations/github', None),
        ('post', f'{base}/integrations/github/authorize', {}),
        ('post', '/auth/verify-email/resend', None),
    ]:
        refused = client.request(method.upper(), path, headers=headers, json=payload)
        assert refused.status_code == 403, (path, refused.text)

    guest_id = UUID(body['user']['id'])
    sweep_guests(datetime.now(UTC))
    assert store.get_user(guest_id)

    sweep_guests(datetime.now(UTC) + timedelta(days=1, minutes=1))
    assert store.get_user(guest_id) is None
    assert store.get_project(UUID(project['id'])) is None
    assert not store.workspace_records('guest_accounts', user_id=guest_id)
    assert client.get('/projects', headers=headers).status_code == 401
