from fastapi.testclient import TestClient

from app.main import app
from app.store import store


def setup_function() -> None:
    store.users.clear()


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
