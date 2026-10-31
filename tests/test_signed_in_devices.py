"""Signed-in devices: listed, this one marked, and each ended on its own."""

from datetime import UTC, datetime, timedelta
from uuid import UUID

from fastapi.testclient import TestClient

from app.auth import ACCESS_TOKEN_DAYS
from app.main import app
from app.models import Session
from app.store import store

MAC = (
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 '
    'Version/17.5 Safari/605.1.15'
)
PHONE = (
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) Version/17.5 '
    'Mobile Safari/604.1'
)
PASSWORD = 'correct horse battery staple'


def sign_in(client: TestClient, agent: str) -> dict[str, str]:
    token = client.post(
        '/auth/login',
        json={'email': 'ada@example.com', 'password': PASSWORD},
        headers={'user-agent': agent},
    ).json()['access_token']
    return {'Authorization': f'Bearer {token}'}


def test_each_device_is_listed_and_ended_alone() -> None:
    client = TestClient(app)
    ada = {'name': 'Ada', 'email': 'ada@example.com', 'password': PASSWORD}
    client.post('/auth/signup', json=ada)
    laptop, phone = sign_in(client, MAC), sign_in(client, PHONE)

    listed = client.get('/auth/me/sessions', headers=laptop).json()
    devices = {s['device']: s for s in listed}
    assert {'Safari on macOS', 'Safari on iPhone'} <= set(devices)
    assert devices['Safari on macOS']['current'] and not devices['Safari on iPhone']['current']

    ended = client.delete(f"/auth/me/sessions/{devices['Safari on iPhone']['id']}", headers=laptop)
    assert ended.status_code == 204
    assert client.get('/auth/me', headers=phone).status_code == 401
    assert client.get('/auth/me', headers=laptop).status_code == 200
    remaining = [s['device'] for s in client.get('/auth/me/sessions', headers=laptop).json()]
    assert 'Safari on iPhone' not in remaining


def test_signing_out_everywhere_empties_the_list_and_others_cannot_end_yours() -> None:
    client = TestClient(app)
    ada = {'name': 'Ada', 'email': 'ada@example.com', 'password': PASSWORD}
    client.post('/auth/signup', json=ada)
    grace = client.post(
        '/auth/signup', json={'name': 'Grace', 'email': 'grace@example.com', 'password': PASSWORD}
    ).json()
    laptop = sign_in(client, MAC)
    mine = client.get('/auth/me/sessions', headers=laptop).json()[0]['id']
    other = {'Authorization': f"Bearer {grace['access_token']}"}

    assert client.delete(f'/auth/me/sessions/{mine}', headers=other).status_code == 404
    client.post('/auth/logout?everywhere=true', headers=laptop)
    again = sign_in(client, PHONE)
    assert [s['device'] for s in client.get('/auth/me/sessions', headers=again).json()] == [
        'Safari on iPhone'
    ]


def test_a_new_sign_in_prunes_session_records_past_token_retention() -> None:
    client = TestClient(app)
    signup = client.post('/auth/signup', json={
        'name': 'Ada', 'email': 'ada@example.com', 'password': PASSWORD,
    }).json()
    actor = UUID(signup['user']['id'])
    old = Session(
        sid='expired-session',
        user_id=actor,
        device='Old browser',
        created_at=datetime.now(UTC) - timedelta(days=ACCESS_TOKEN_DAYS + 2),
    )
    store.save_session(old)

    current = sign_in(client, MAC)

    assert old.id not in store.sessions
    assert client.get('/auth/me', headers=current).status_code == 200


def test_session_listing_supports_bounded_pages_and_total_count() -> None:
    client = TestClient(app)
    client.post(
        '/auth/signup',
        json={'name': 'Ada', 'email': 'ada@example.com', 'password': PASSWORD},
    )
    current = sign_in(client, MAC)
    sign_in(client, PHONE)
    sign_in(client, 'Mozilla/5.0 (X11; Linux x86_64) Chrome/120.0')

    page = client.get('/auth/me/sessions', headers=current, params={'limit': 1, 'offset': 1})

    assert page.status_code == 200
    assert int(page.headers['x-total-count']) >= 3
    assert len(page.json()) == 1
    assert not page.json()[0]['current']
