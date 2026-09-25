"""Signing out ends this device's session, not every one the account has.

It used to end all of them: signing out on a phone signed the laptop out too,
because a token carried only the account's version and the only way to end
one was to bump it. Each sign-in now carries its own session id.
"""

from uuid import UUID

from fastapi.testclient import TestClient

from app.auth import create_access_token
from app.main import app
from app.store import store

PASSWORD = 'correct horse battery staple'


def devices(client: TestClient, count: int = 2) -> list[dict]:
    client.post('/auth/signup', json={
        'name': 'Grace', 'email': 'g@example.com', 'password': PASSWORD,
    })
    return [sign_in(client) for _ in range(count)]


def sign_in(client: TestClient) -> dict:
    token = client.post(
        '/auth/login', json={'email': 'g@example.com', 'password': PASSWORD}
    ).json()['access_token']
    return {'Authorization': f'Bearer {token}'}


def test_signing_out_one_device_leaves_the_others_signed_in() -> None:
    client = TestClient(app)
    phone, laptop = devices(client)

    assert client.post('/auth/logout', headers=phone).status_code == 204

    assert client.get('/auth/me', headers=phone).status_code == 401
    assert client.get('/auth/me', headers=laptop).status_code == 200


def test_a_signed_out_session_stays_out() -> None:
    client = TestClient(app)
    [phone] = devices(client, 1)
    client.post('/auth/logout', headers=phone)

    # Signing out again with it, or anything else with it, is refused.
    assert client.post('/auth/logout', headers=phone).status_code == 401
    assert client.post('/auth/logout?everywhere=true', headers=phone).status_code == 401


def test_everywhere_ends_every_session_and_a_new_sign_in_still_works() -> None:
    client = TestClient(app)
    phone, laptop, tablet = devices(client, 3)

    assert client.post('/auth/logout?everywhere=true', headers=phone).status_code == 204

    for device in (phone, laptop, tablet):
        assert client.get('/auth/me', headers=device).status_code == 401
    assert client.get('/auth/me', headers=sign_in(client)).status_code == 200


def test_a_token_from_before_sessions_had_ids_signs_out_everywhere() -> None:
    # It has no id of its own to revoke, so the only honest way to end it is
    # to end them all -- rather than answer 204 and leave it working.
    client = TestClient(app)
    [current] = devices(client, 1)
    user = store.find_user_by_email('g@example.com')
    token = create_access_token(UUID(user['id']), user['token_version'])
    old = {'Authorization': f'Bearer {token}'}
    assert client.get('/auth/me', headers=old).status_code == 200

    assert client.post('/auth/logout', headers=old).status_code == 204

    assert client.get('/auth/me', headers=old).status_code == 401
    assert client.get('/auth/me', headers=current).status_code == 401
