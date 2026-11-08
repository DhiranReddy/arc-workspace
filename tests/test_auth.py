from unittest.mock import patch
from uuid import UUID

from fastapi.testclient import TestClient

from app.auth import (
    LEGACY_ITERATIONS,
    MAX_SIGNED_TOKEN_LENGTH,
    create_verify_token,
    decode_access_token,
)
from app.main import app
from app.store import store


def test_signup_login_and_current_user() -> None:
    client = TestClient(app)
    signup = client.post(
        '/auth/signup',
        json={
            'name': 'Ada Lovelace',
            'email': 'Ada@Example.com',
            'password': 'correct horse battery staple',
        },
    )

    assert signup.status_code == 201
    body = signup.json()
    assert body['user']['email'] == 'ada@example.com'
    assert body['token_type'] == 'bearer'
    current_user = client.get(
        '/auth/me', headers={'Authorization': f"Bearer {body['access_token']}"}
    )
    assert current_user.json()['name'] == 'Ada Lovelace'

    duplicate = client.post(
        '/auth/signup',
        json={
            'name': 'Another Ada',
            'email': 'ada@example.com',
            'password': 'correct horse battery staple',
        },
    )
    assert duplicate.status_code == 409

    login = client.post(
        '/auth/login',
        json={'email': 'ADA@example.com', 'password': 'correct horse battery staple'},
    )
    assert login.status_code == 200
    assert client.post(
        '/auth/login', json={'email': 'ada@example.com', 'password': 'wrongpass'}
    ).status_code == 401
    assert client.get('/auth/me', headers={'Authorization': 'Bearer invalid'}).status_code == 401


def test_signup_email_confirmation_link_verifies_the_new_account() -> None:
    client = TestClient(app)
    signup = client.post(
        '/auth/signup',
        json={
            'name': 'First Run',
            'email': 'first-run-confirm@example.com',
            'password': 'correct horse battery staple',
        },
    )
    assert signup.status_code == 201
    assert signup.json()['user']['email_verified'] is False

    user = store.find_user_by_email('first-run-confirm@example.com')
    token = create_verify_token(user)
    verified = client.post('/auth/verify-email', json={'token': token})
    assert verified.status_code == 200
    assert verified.json()['email_verified'] is True
    assert client.get(
        '/auth/me', headers={'Authorization': f"Bearer {signup.json()['access_token']}"}
    ).status_code == 200

    invalid = client.post('/auth/verify-email', json={'token': 'not-a-verification-link'})
    assert invalid.status_code == 400


def test_oversized_and_malformed_bearer_tokens_fail_before_signature_work() -> None:
    oversized = 'a' * (MAX_SIGNED_TOKEN_LENGTH + 1)
    with patch('app.auth.hmac.new') as sign:
        assert decode_access_token(oversized) is None
    sign.assert_not_called()

    for malformed in ('', '.', 'abc.' + '!' * 43, 'abc.' + 'a' * 42, 'a.b.c'):
        assert decode_access_token(malformed) is None

    client = TestClient(app)
    response = client.get('/auth/me', headers={'Authorization': f'Bearer {oversized}'})
    assert response.status_code == 401


def test_signing_out_everywhere_invalidates_every_token_already_issued() -> None:
    client = TestClient(app)
    signup = client.post(
        '/auth/signup',
        json={
            'name': 'Grace Hopper',
            'email': 'grace@example.com',
            'password': 'correct horse battery staple',
        },
    ).json()
    laptop = {'Authorization': f"Bearer {signup['access_token']}"}
    phone = {
        'Authorization': f"""Bearer {client.post(
            '/auth/login',
            json={'email': 'grace@example.com', 'password': 'correct horse battery staple'},
        ).json()['access_token']}"""
    }
    profile = client.get('/auth/me', headers=laptop)
    assert profile.status_code == 200
    assert profile.headers['cache-control'] == 'no-store'
    assert client.get('/auth/me', headers=phone).status_code == 200

    assert client.post('/auth/logout?everywhere=true', headers=laptop).status_code == 204

    # Both sessions die, not just the one that called logout.
    assert client.get('/auth/me', headers=laptop).status_code == 401
    assert client.get('/auth/me', headers=phone).status_code == 401
    assert client.post('/auth/logout', headers=laptop).status_code == 401

    # Signing in again works and issues a token that survives.
    fresh = client.post(
        '/auth/login',
        json={'email': 'grace@example.com', 'password': 'correct horse battery staple'},
    ).json()
    assert client.get(
        '/auth/me', headers={'Authorization': f"Bearer {fresh['access_token']}"}
    ).status_code == 200


def test_tokens_issued_before_versioning_still_work() -> None:
    """Accounts stored without a token_version predate revocation and must not lock out."""
    client = TestClient(app)
    signup = client.post(
        '/auth/signup',
        json={
            'name': 'Legacy',
            'email': 'legacy@example.com',
            'password': 'correct horse battery staple',
        },
    ).json()
    store.get_user(UUID(signup['user']['id'])).pop('token_version')

    assert client.get(
        '/auth/me', headers={'Authorization': f"Bearer {signup['access_token']}"}
    ).status_code == 200


def test_profile_update_rechecks_current_session_inside_transaction(monkeypatch) -> None:
    client = TestClient(app)
    created = client.post(
        "/auth/signup",
        json={
            "name": "Ada",
            "email": "ada@example.com",
            "password": "correct horse battery staple",
        },
    ).json()
    headers = {"Authorization": f"Bearer {created['access_token']}"}
    actor = UUID(created["user"]["id"])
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
    response = client.patch("/auth/me", headers=headers, json={"digest": "daily"})

    assert response.status_code == 401
    assert store.get_user(actor).get("digest", "off") == "off"


def test_login_upgrades_a_legacy_password_hash() -> None:
    import base64
    import hashlib

    client = TestClient(app)
    client.post('/auth/signup', json={
        'name': 'Legacy', 'email': 'legacy@example.com',
        'password': 'correct horse battery staple',
    })
    user = store.find_user_by_email('legacy@example.com')
    salt = b'sixteen-byte-slt'
    digest = hashlib.pbkdf2_hmac(
        'sha256', b'correct horse battery staple', salt, LEGACY_ITERATIONS,
    )
    user['password_hash'] = (
        f"{base64.urlsafe_b64encode(salt).decode()}$"
        f"{base64.urlsafe_b64encode(digest).decode()}"
    )
    store.add_user(user)

    response = client.post('/auth/login', json={
        'email': 'legacy@example.com', 'password': 'correct horse battery staple',
    })

    assert response.status_code == 200
    assert store.find_user_by_email('legacy@example.com')['password_hash'].startswith('600000$')
