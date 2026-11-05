"""The standup answered in Slack, with /standup."""

import hashlib
import hmac
import time
from datetime import date
from urllib.parse import parse_qs, urlencode, urlparse
from uuid import uuid4

from fastapi.testclient import TestClient

from app.main import app
from tests.test_review import team

SECRET = 'a-slack-signing-secret-0123456789'


def command(client, project_id, text, user='U123', secret=SECRET, age=0, trigger_id=None):
    body = urlencode({'user_id': user, 'user_name': 'grace', 'text': text,
                      'command': '/standup', 'trigger_id': trigger_id or str(uuid4())}).encode()
    stamp = str(int(time.time()) - age)
    signature = 'v0=' + hmac.new(secret.encode(), f'v0:{stamp}:'.encode() + body,
                                 hashlib.sha256).hexdigest()
    return client.post(
        f'/integrations/slack/{project_id}/command', content=body,
        headers={'X-Slack-Request-Timestamp': stamp, 'X-Slack-Signature': signature,
                 'Content-Type': 'application/x-www-form-urlencoded'},
    )


def test_a_standup_from_slack_lands_in_the_journal_once_the_account_is_linked() -> None:
    client = TestClient(app)
    project, ada, grace, grace_id = team(client)
    base = f"/projects/{project['id']}"
    assert client.put(f'{base}/integrations/slack-command', headers=ada,
                      json={'signing_secret': SECRET}).json()['slack_command_connected']

    first = command(client, project['id'], 'finished refunds').json()
    assert first['response_type'] == 'ephemeral' and '/slack-link?token=' in first['text']
    token = parse_qs(urlparse(first['text'].split(' while')[0].split()[-1]).query)['token'][0]
    assert client.post('/slack/link', headers=grace, json={'token': token}).status_code == 200

    said = 'finished refund webhooks; starting disputes\n- blocked: waiting on keys'
    trigger_id = str(uuid4())
    reply = command(client, project['id'], said, trigger_id=trigger_id).json()
    replay = command(client, project['id'], said, trigger_id=trigger_id).json()
    help_ = command(client, project['id'], 'help').json()

    assert reply['text'].startswith('Added 3 lines')
    assert replay['text'] == 'This standup command was already recorded.'
    assert 'a line or a semicolon per thing' in help_['text']
    today = date.today().isoformat()
    entries = client.get(f'{base}/work-entries', headers=grace, params={'start': today,
                                                                     'end': today}).json()
    assert {entry['text'] for entry in entries} == {
        'finished refund webhooks', 'starting disputes', 'blocked: waiting on keys',
    }
    assert all(entry['shared'] for entry in entries)


def test_only_a_signed_recent_command_is_heard() -> None:
    client = TestClient(app)
    project, ada, *_ = team(client)
    client.put(f"/projects/{project['id']}/integrations/slack-command", headers=ada,
               json={'signing_secret': SECRET})

    forged = command(client, project['id'], 'hi', secret='someone else entirely here')
    stale = command(client, project['id'], 'hi', age=600)

    assert forged.status_code == 401 and stale.status_code == 401


def test_an_oversized_signed_command_is_rejected() -> None:
    client = TestClient(app)
    project, ada, *_ = team(client)
    client.put(
        f"/projects/{project['id']}/integrations/slack-command",
        headers=ada,
        json={"signing_secret": SECRET},
    )
    body = b"x" * (64 * 1024 + 1)
    stamp = str(int(time.time()))
    signature = "v0=" + hmac.new(
        SECRET.encode(), f"v0:{stamp}:".encode() + body, hashlib.sha256
    ).hexdigest()

    response = client.post(
        f"/integrations/slack/{project['id']}/command",
        content=body,
        headers={
            "X-Slack-Request-Timestamp": stamp,
            "X-Slack-Signature": signature,
        },
    )

    assert response.status_code == 413


def test_a_signed_non_utf8_command_is_rejected_without_a_server_error() -> None:
    client = TestClient(app)
    project, ada, *_ = team(client)
    client.put(
        f"/projects/{project['id']}/integrations/slack-command",
        headers=ada,
        json={"signing_secret": SECRET},
    )
    body = b"\xff"
    stamp = str(int(time.time()))
    signature = "v0=" + hmac.new(
        SECRET.encode(), f"v0:{stamp}:".encode() + body, hashlib.sha256
    ).hexdigest()

    response = client.post(
        f"/integrations/slack/{project['id']}/command",
        content=body,
        headers={"X-Slack-Request-Timestamp": stamp, "X-Slack-Signature": signature},
    )

    assert response.status_code == 400
