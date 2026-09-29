"""Signed-in devices: listed, this one marked, and each ended on its own."""

from fastapi.testclient import TestClient

from app.main import app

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
