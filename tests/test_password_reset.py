"""Account recovery, and the limits that keep it from being abused."""

from unittest.mock import patch
from uuid import UUID

from fastapi.testclient import TestClient

from app.auth import create_reset_token
from app.main import app
from app.store import store

PASSWORD = 'correct horse battery staple'


def register(client: TestClient, email: str = 'ada@example.com') -> dict:
    return client.post(
        '/auth/signup', json={'name': 'Ada Lovelace', 'email': email, 'password': PASSWORD}
    ).json()


def sent_reset_link() -> str:
    """The link the background task would have emailed."""
    with patch('app.routers.auth.send_password_reset') as mailer:
        client = TestClient(app)
        client.post('/auth/forgot-password', json={'email': 'ada@example.com'})
        assert mailer.called, 'no reset email was queued'
        return mailer.call_args.args[2]


def test_a_locked_out_user_can_get_back_in() -> None:
    client = TestClient(app)
    register(client)
    token = sent_reset_link().split('token=')[1]

    reset = client.post(
        '/auth/reset-password', json={'token': token, 'password': 'a whole new one'}
    )
    assert reset.status_code == 200
    assert reset.json()['user']['email'] == 'ada@example.com'

    assert client.post(
        '/auth/login', json={'email': 'ada@example.com', 'password': 'a whole new one'}
    ).status_code == 200
    assert client.post(
        '/auth/login', json={'email': 'ada@example.com', 'password': PASSWORD}
    ).status_code == 401


def test_a_reset_link_works_once() -> None:
    client = TestClient(app)
    register(client)
    token = sent_reset_link().split('token=')[1]

    assert client.post(
        '/auth/reset-password', json={'token': token, 'password': 'first new password'}
    ).status_code == 200
    # The token is bound to the old password hash, so changing it spends the link.
    assert client.post(
        '/auth/reset-password', json={'token': token, 'password': 'second new password'}
    ).status_code == 400


def test_resetting_signs_existing_sessions_out() -> None:
    client = TestClient(app)
    signup = register(client)
    old_session = {'Authorization': f"Bearer {signup['access_token']}"}
    assert client.get('/auth/me', headers=old_session).status_code == 200

    token = sent_reset_link().split('token=')[1]
    client.post('/auth/reset-password', json={'token': token, 'password': 'a whole new one'})

    assert client.get('/auth/me', headers=old_session).status_code == 401


def test_an_unknown_address_is_answered_the_same_way() -> None:
    client = TestClient(app)
    register(client)
    known = client.post('/auth/forgot-password', json={'email': 'ada@example.com'})
    unknown = client.post('/auth/forgot-password', json={'email': 'nobody@example.com'})

    assert known.status_code == unknown.status_code == 202
    assert known.json() == unknown.json()


def test_a_reset_token_is_not_a_session() -> None:
    client = TestClient(app)
    register(client)
    token = sent_reset_link().split('token=')[1]

    assert client.get('/auth/me', headers={'Authorization': f'Bearer {token}'}).status_code == 401


def test_a_tampered_or_expired_link_is_refused() -> None:
    client = TestClient(app)
    signup = register(client)
    user = store.get_user(UUID(signup['user']['id']))

    for token in [
        'not-a-token',
        sent_reset_link().split('token=')[1][:-4] + 'AAAA',   # signature broken
        create_reset_token(user, minutes=-1),                  # already expired
    ]:
        assert client.post(
            '/auth/reset-password', json={'token': token, 'password': 'a whole new one'}
        ).status_code == 400


def test_login_stops_accepting_guesses() -> None:
    client = TestClient(app)
    register(client)
    codes = [
        client.post(
            '/auth/login', json={'email': 'ada@example.com', 'password': f'guess-{n}-aaaaa'}
        ).status_code
        for n in range(14)
    ]

    assert codes[:10] == [401] * 10
    assert codes[10:] == [429] * 4
    # And the real password is refused too while the window is closed, so a
    # burst cannot be used to distinguish right from wrong.
    blocked = client.post('/auth/login', json={'email': 'ada@example.com', 'password': PASSWORD})
    assert blocked.status_code == 429
    assert blocked.headers['Retry-After'].isdigit()


def test_one_account_being_attacked_does_not_lock_out_another() -> None:
    client = TestClient(app)
    register(client)
    register(client, 'grace@example.com')
    for n in range(12):
        client.post('/auth/login', json={'email': 'ada@example.com', 'password': f'guess-{n}-aaa'})

    assert client.post(
        '/auth/login', json={'email': 'grace@example.com', 'password': PASSWORD}
    ).status_code == 200


def test_the_reset_link_is_logged_when_smtp_is_not_configured(caplog) -> None:
    """Local development has no SMTP, so the link has to reach the log.

    It did not: a module logger at INFO with no root handler is dropped, so the
    fallback wrote into a void and there was no way to recover an account.
    """
    import logging

    client = TestClient(app)
    register(client)
    with caplog.at_level(logging.INFO, logger='app.emailer'):
        client.post('/auth/forgot-password', json={'email': 'ada@example.com'})

    printed = '\n'.join(record.getMessage() for record in caplog.records)
    assert '/reset-password?token=' in printed
    assert 'ada@example.com' in printed
