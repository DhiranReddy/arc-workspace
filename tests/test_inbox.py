"""Notifications inside the app.

Without an email provider nobody was told anything: a mention, a reply or new work on your
name waited until you happened to look. Now each lands in the bell whether or
not it was also emailed.
"""

from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

from fastapi.testclient import TestClient

from app.main import app
from app.models import Notification, NotificationKind
from app.store import store
from tests.test_account import erase
from tests.test_comment_notify import story
from tests.test_store import store as mongo_store  # noqa: F401  (a fixture)


def inbox(client, headers):
    return client.get('/auth/me/notifications', headers=headers).json()


def test_a_comment_reaches_the_owner_in_the_app_and_not_the_author() -> None:
    client = TestClient(app)
    _, ada, grace, _, _, path, _ = story(client, owner='ada')
    client.post(path, headers=grace, json={'text': 'Which provider version?'})

    mine = inbox(client, ada)
    assert mine['unread'] == 1
    [note] = mine['items']
    assert note['kind'] == 'comment'
    assert note['title'] == 'Grace commented on your story on ATL-1 Refund webhooks'
    assert note['excerpt'] == 'Which provider version?'
    assert inbox(client, grace) == {'unread': 0, 'items': []}


def test_it_arrives_with_email_turned_off() -> None:
    client = TestClient(app)
    _, ada, grace, *_ , path, _ = story(client, owner='ada')
    client.patch('/auth/me', headers=ada, json={'email_notifications': False})

    client.post(path, headers=grace, json={'text': 'Still here?'})

    assert inbox(client, ada)['unread'] == 1


def test_mentions_replies_and_assignments_each_say_what_they_are() -> None:
    client = TestClient(app)
    project, ada, grace, grace_id, issue, path, _ = story(client)
    client.post(path, headers=grace, json={'text': 'Is v1 still supported?'})
    client.post(path, headers=ada, json={'text': '@Grace no -- and it is yours now.'})
    client.patch(f"/projects/{project['id']}/issues/{issue['id']}", headers=ada,
                 json={'assignee_id': grace_id})

    kinds = [note['kind'] for note in inbox(client, grace)['items']]

    # Newest first. A mention outranks a reply on the same comment.
    assert kinds == ['assigned', 'mention']
    assigned = inbox(client, grace)['items'][0]
    assert assigned['title'] == 'Ada put ATL-1 Refund webhooks on your name in Sprint 5'
    assert assigned['issue_id'] == issue['id']


def test_reading_marks_only_your_own() -> None:
    client = TestClient(app)
    _, ada, grace, _, _, path, _ = story(client, owner='ada')
    for text in ('One', 'Two'):
        client.post(path, headers=grace, json={'text': text})
    first = inbox(client, ada)['items'][0]['id']

    client.post('/auth/me/notifications/read', headers=grace, json={'ids': [first]})
    assert inbox(client, ada)['unread'] == 2

    after = client.post('/auth/me/notifications/read', headers=ada, json={'ids': [first]}).json()
    assert after['unread'] == 1
    client.post('/auth/me/notifications/read', headers=ada, json={})
    assert inbox(client, ada)['unread'] == 0


def test_notification_reads_have_a_bounded_page_size_and_unread_metadata() -> None:
    client = TestClient(app)
    _, ada, grace, _, _, path, _ = story(client, owner='ada')
    for text in ('One', 'Two', 'Three'):
        client.post(path, headers=grace, json={'text': text})

    response = client.get('/auth/me/notifications?limit=2', headers=ada)

    assert response.status_code == 200
    assert response.headers['x-unread-count'] == '3'
    assert response.headers['cache-control'] == 'no-store'
    assert len(response.json()['items']) == 2


def test_someone_taken_off_a_project_loses_its_news_and_a_deleted_account_all_of_it() -> None:
    client = TestClient(app)
    project, ada, grace, grace_id, _, path, _ = story(client, owner='grace')
    client.post(path, headers=ada, json={'text': 'For you'})
    # Being made the owner, then the comment on it.
    assert inbox(client, grace)['unread'] == 2
    assert len(client.get('/auth/me/export', headers=grace).json()['notifications']) == 2

    client.delete(f"/projects/{project['id']}/members/{grace_id}", headers=ada)
    assert inbox(client, grace)['items'] == []

    client.post(path, headers=grace, json={'text': 'Mine'})  # Refused: not a member now.
    assert erase(client, grace).status_code == 204
    assert store.get_notifications(UUID(grace_id)) == (0, [])


def test_the_mongo_store_counts_sorts_and_marks(mongo_store) -> None:  # noqa: F811
    me, someone = uuid4(), uuid4()
    now = datetime.now(UTC)
    notes = [
        Notification(user_id=me, project_id=uuid4(), issue_id=uuid4(),
                     kind=NotificationKind.MENTION, title=f'n{n}',
                     created_at=now - timedelta(minutes=n))
        for n in range(3)
    ] + [Notification(user_id=someone, project_id=uuid4(), issue_id=uuid4(),
                      kind=NotificationKind.REPLY, title='theirs')]
    mongo_store.add_notifications(notes)

    unread, items = mongo_store.get_notifications(me, limit=2)
    assert unread == 3
    assert [note.title for note in items] == ['n0', 'n1']

    mongo_store.mark_read(me, [notes[1].id])
    assert mongo_store.get_notifications(me)[0] == 2
    mongo_store.mark_read(me, None)
    assert mongo_store.get_notifications(me)[0] == 0
    assert mongo_store.get_notifications(someone)[0] == 1
    assert isinstance(items[0].user_id, UUID)
