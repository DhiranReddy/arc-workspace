"""Signing in with Google or GitHub: the provider vouches for the address."""

from unittest.mock import patch
from urllib.parse import parse_qs, urlparse

from fastapi.testclient import TestClient

from app.config import settings
from app.main import app
from app.routers import oauth
from app.store import store

GITHUB = {'github_client_id': 'id', 'github_client_secret': 'secret'}


def replies(email='ada@example.com', verified=True):
    def call(url, data=None, token=''):
        if url.endswith('/access_token'):
            assert data['code'] == 'the-code' and data['client_secret'] == 'secret'
            return {'access_token': 'gh-token'}
        if url.endswith('/user'):
            return {'login': 'ada', 'name': 'Ada Lovelace'}
        return [{'email': 'old@example.com', 'verified': True},
                {'email': email, 'primary': True, 'verified': verified}]
    return call


def sign_in(client, call, after='/'):
    """Start, come back from the provider, and read where the browser is sent."""
    started = client.get(f'/auth/oauth/github/start?next={after}', follow_redirects=False)
    state = parse_qs(urlparse(started.headers['location']).query)['state'][0]
    with patch.object(oauth, '_call', call):
        back = client.get(
            f'/auth/oauth/github/callback?code=the-code&state={state}', follow_redirects=False
        )
    where = urlparse(back.headers['location'])
    return where.path, parse_qs(where.fragment), back.headers


def test_only_providers_set_up_are_offered() -> None:
    client = TestClient(app)
    assert client.get('/auth/providers').json() == {'providers': [], 'desktop_download_url': ''}
    assert client.get('/auth/oauth/github/start', follow_redirects=False).status_code == 404
    with patch.multiple(settings, **GITHUB):
        assert client.get('/auth/providers').json()['providers'] == ['github']


def test_oauth_nonce_cookie_stays_secure_behind_tls_terminating_proxy() -> None:
    client = TestClient(app, base_url='http://internal-app')
    with patch.multiple(settings, **GITHUB, public_url='https://arc.example.com'):
        response = client.get('/auth/oauth/github/start', follow_redirects=False)

    cookie = response.headers['set-cookie'].lower()
    assert 'secure' in cookie
    assert 'httponly' in cookie
    assert 'samesite=lax' in cookie
    redirect = parse_qs(urlparse(response.headers['location']).query)['redirect_uri'][0]
    assert redirect == 'https://arc.example.com/auth/oauth/github/callback'


def test_a_new_person_gets_a_confirmed_account_and_a_session() -> None:
    client = TestClient(app)
    with patch.multiple(settings, **GITHUB):
        path, fragment, callback_headers = sign_in(client, replies(), after='/invitations/abc')

    assert path == '/invitations/abc'  # back where they were going
    assert callback_headers['cache-control'] == 'no-store'
    me = client.get('/auth/me', headers={'Authorization': f"Bearer {fragment['oauth'][0]}"})
    assert me.json()['email'] == 'ada@example.com' and me.json()['name'] == 'Ada Lovelace'
    assert me.json()['email_verified'] is True


def test_oauth_callback_returns_to_the_separate_frontend() -> None:
    client = TestClient(app)
    with patch.multiple(settings, **GITHUB, frontend_url='https://arc.example.com'):
        _, _, headers = sign_in(client, replies())

    assert headers['location'].startswith('https://arc.example.com/#oauth=')


def test_an_unconfirmed_account_is_taken_back_by_the_addresss_owner() -> None:
    client = TestClient(app)
    squatter = client.post('/auth/signup', json={
        'name': 'Not Ada', 'email': 'ada@example.com', 'password': 'correct horse battery',
    }).json()
    with patch.multiple(settings, **GITHUB):
        _, fragment, _ = sign_in(client, replies())

    old = client.get('/auth/me', headers={'Authorization': f"Bearer {squatter['access_token']}"})
    login = client.post('/auth/login', json={
        'email': 'ada@example.com', 'password': 'correct horse battery',
    })
    assert 'oauth' in fragment
    assert old.status_code == 401 and login.status_code == 401
    assert store.find_user_by_email('ada@example.com')['email_verified'] == '1'


def test_a_confirmed_account_is_signed_into_and_keeps_its_password() -> None:
    client = TestClient(app)
    mine = client.post('/auth/signup', json={
        'name': 'Ada', 'email': 'ada@example.com', 'password': 'correct horse battery',
    }).json()
    user = store.find_user_by_email('ada@example.com')
    store.add_user({**user, 'email_verified': '1'})
    with patch.multiple(settings, **GITHUB):
        _, fragment, _ = sign_in(client, replies())

    assert client.get('/auth/me', headers={
        'Authorization': f"Bearer {fragment['oauth'][0]}"}).json()['id'] == mine['user']['id']
    assert client.post('/auth/login', json={
        'email': 'ada@example.com', 'password': 'correct horse battery',
    }).status_code == 200


def test_a_sign_in_not_started_in_this_browser_or_unconfirmed_is_refused() -> None:
    client = TestClient(app)
    with patch.multiple(settings, **GITHUB):
        started = client.get('/auth/oauth/github/start', follow_redirects=False)
        state = parse_qs(urlparse(started.headers['location']).query)['state'][0]
        elsewhere = TestClient(app)  # no cookie: someone else's browser
        with patch.object(oauth, '_call', replies()):
            stolen = elsewhere.get(
                f'/auth/oauth/github/callback?code=the-code&state={state}',
                follow_redirects=False,
            )
        _, unverified, _ = sign_in(client, replies(email='new@example.com', verified=False))
        path, open_redirect, _ = sign_in(client, replies(), after='//evil.example')

    assert 'oauth-error' in parse_qs(urlparse(stolen.headers['location']).fragment)
    assert 'oauth-error' in unverified and store.find_user_by_email('new@example.com') is None
    assert store.find_user_by_email('old@example.com') is None  # not used instead
    assert 'oauth' in open_redirect and path == '/'  # never sent to another site
