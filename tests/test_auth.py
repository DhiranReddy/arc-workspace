from uuid import UUID

from fastapi.testclient import TestClient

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
    assert client.get('/auth/me', headers=laptop).status_code == 200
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
