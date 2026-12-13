"""Confirming an address before the product emails it on its own.

Nothing stops someone signing up with an address that is not theirs, and this
product emails people when work is put on their name. Unconfirmed, a team
could be made to send a stranger work -- so assignments and reminders wait.
"""

import re
from types import SimpleNamespace
from unittest.mock import patch
from uuid import UUID

from fastapi.testclient import TestClient

from app.auth import create_reset_token, create_verify_token
from app.main import app
from app.models import Issue, Member
from app.notify import tell_assigned
from app.store import store

PASSWORD = 'correct horse battery staple'
# All an assignment reads of a project.
ATLAS = SimpleNamespace(id=UUID(int=7), name='Atlas', key='ATL')


def delivering():
    """A server with email delivery configured, so mail really leaves it."""
    return patch('app.emailer.delivers', return_value=True)


class Mail:
    def __enter__(self):
        self.sent = []
        self._patch = patch(
            'app.emailer._deliver',
            side_effect=lambda to, subject, body, html=None: self.sent.append((to, subject, body)),
        )
        self._patch.start()
        return self

    def __exit__(self, *_):
        self._patch.stop()


def sign_up(client, email='grace@example.com'):
    body = client.post('/auth/signup', json={'name': 'Grace', 'email': email, 'password': PASSWORD})
    return body.json(), {'Authorization': f"Bearer {body.json()['access_token']}"}


def test_signing_up_sends_a_link_and_the_account_works_meanwhile() -> None:
    client = TestClient(app)
    with Mail() as mail:
        body, headers = sign_up(client)

    assert body['user']['email_verified'] is False
    assert client.get('/auth/me', headers=headers).status_code == 200
    [(to, subject, text)] = mail.sent
    assert to == 'grace@example.com'
    assert 'Confirm your email' in subject
    assert re.search(r'/verify-email\?token=\S+', text)


def test_the_link_confirms_it_without_needing_a_session() -> None:
    client = TestClient(app)
    with Mail() as mail:
        _, headers = sign_up(client)
    token = re.search(r'token=(\S+)', mail.sent[0][2]).group(1)

    confirmed = client.post('/auth/verify-email', json={'token': token})

    assert confirmed.status_code == 200
    assert confirmed.json()['email_verified'] is True
    assert client.get('/auth/me', headers=headers).json()['email_verified'] is True


def test_a_bad_link_is_refused_and_a_confirmation_link_is_not_a_session() -> None:
    client = TestClient(app)
    sign_up(client)
    user = store.find_user_by_email('grace@example.com')
    token = create_verify_token(user)

    assert client.post('/auth/verify-email', json={'token': 'nonsense'}).status_code == 400
    assert client.post('/auth/verify-email', json={'token': token[:-4] + 'AAAA'}).status_code == 400
    assert client.get('/auth/me', headers={'Authorization': f'Bearer {token}'}).status_code == 401


def test_nobody_is_emailed_work_until_they_confirm() -> None:
    client = TestClient(app)
    body, _ = sign_up(client)
    grace = UUID(body['user']['id'])
    project = ATLAS
    refunds = Issue(project_id=ATLAS.id, title='Refund webhooks')
    store.add_member(Member(id=grace, name='Grace', email='grace@example.com'))

    with delivering(), Mail() as mail:
        tell_assigned(project, UUID(int=0), 'Sprint 5', {grace: [refunds]})
    assert mail.sent == []

    client.post('/auth/verify-email', json={'token': create_verify_token(store.get_user(grace))})
    with delivering(), Mail() as mail:
        tell_assigned(project, UUID(int=0), 'Sprint 5', {grace: [refunds]})
    assert [to for to, *_ in mail.sent] == ['grace@example.com']


def test_resetting_the_password_confirms_the_address_and_takes_it_back() -> None:
    # Someone signs up with Grace's address first. The reset link goes to the
    # real Grace, which proves the address is hers, and ends their sessions.
    client = TestClient(app)
    _, squatter = sign_up(client)
    user = store.find_user_by_email('grace@example.com')

    token = create_reset_token(user)
    reset = client.post('/auth/reset-password', json={'token': token, 'password': 'mine now 1234'})

    assert reset.json()['user']['email_verified'] is True
    assert client.get('/auth/me', headers=squatter).status_code == 401


def test_a_new_link_can_be_asked_for_a_few_times_an_hour() -> None:
    client = TestClient(app)
    _, headers = sign_up(client)

    with delivering(), Mail() as mail:
        answers = [client.post('/auth/verify-email/resend', headers=headers) for _ in range(4)]

    assert [answer.status_code for answer in answers] == [202, 202, 202, 429]
    assert len(mail.sent) == 3


def test_a_confirmed_address_is_not_sent_another_link() -> None:
    client = TestClient(app)
    _, headers = sign_up(client)
    client.post('/auth/verify-email', json={
        'token': create_verify_token(store.find_user_by_email('grace@example.com')),
    })

    with Mail() as mail:
        answer = client.post('/auth/verify-email/resend', headers=headers)

    assert answer.status_code == 202
    assert mail.sent == []


def test_accounts_from_before_confirmation_existed_count_as_confirmed() -> None:
    client = TestClient(app)
    _, headers = sign_up(client)
    user = store.find_user_by_email('grace@example.com')
    del user['email_verified']
    store.add_user(user)

    assert client.get('/auth/me', headers=headers).json()['email_verified'] is True


def test_the_links_in_emails_land_on_a_page() -> None:
    # They answered 404, so a forgotten password could not be reset at all.
    client = TestClient(app)

    for path in ('/reset-password?token=x', '/verify-email?token=x'):
        page = client.get(path)
        assert page.status_code == 200
        assert 'text/html' in page.headers['content-type']


def test_a_server_that_can_send_asks_for_confirmation() -> None:
    client = TestClient(app)
    with delivering(), Mail():
        body, headers = sign_up(client)
        assert body['user']['confirmation_pending'] is True
        client.post('/auth/verify-email', json={
            'token': create_verify_token(store.find_user_by_email('grace@example.com')),
        })
        assert client.get('/auth/me', headers=headers).json()['confirmation_pending'] is False


def test_without_smtp_nothing_is_asked_and_nothing_is_held_back() -> None:
    # No link can reach anyone, so there is nothing to confirm with -- and a
    # message that is only a line in the log reaches no stranger either.
    client = TestClient(app)
    body, headers = sign_up(client)
    grace = UUID(body['user']['id'])
    store.add_member(Member(id=grace, name='Grace', email='grace@example.com'))

    assert body['user']['email_verified'] is False
    assert body['user']['confirmation_pending'] is False
    resend = client.post('/auth/verify-email/resend', headers=headers).json()
    assert 'does not send email' in resend['status']
    with Mail() as mail:
        refunds = Issue(project_id=ATLAS.id, title='Refunds')
        tell_assigned(ATLAS, UUID(int=0), 'S5', {grace: [refunds]})
    assert [to for to, *_ in mail.sent] == ['grace@example.com']
