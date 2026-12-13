"""Telling people about a comment.

A question on a story was seen only when someone happened to open the story.
Whoever a comment concerns is now told: the story's owner, anyone it
@mentions, and anyone who spoke on it before -- so the person who asked hears
the answer. Never the person who wrote it.
"""

from unittest.mock import patch
from uuid import uuid4

from fastapi.testclient import TestClient

from app.main import app
from app.models import Member
from app.notify import mentioned
from tests.test_review import team
from tests.test_sprint_lifecycle import make_issue, make_sprint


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

    def to(self):
        return sorted(to for to, *_ in self.sent)


def story(client, owner=None):
    project, ada, grace, grace_id = team(client)
    sprint = make_sprint(client, ada, project, 'Sprint 5', '2026-09-14', '2026-09-25')
    issue = make_issue(client, ada, project, sprint, 'Refund webhooks', 5)
    base = f"/projects/{project['id']}"
    if owner:
        who = project['owner_id'] if owner == 'ada' else grace_id
        client.patch(f"{base}/issues/{issue['id']}", headers=ada, json={'assignee_id': who})
    return project, ada, grace, grace_id, issue, f"{base}/issues/{issue['id']}/comments", sprint


def test_the_owner_hears_about_a_comment_on_their_story() -> None:
    client = TestClient(app)
    *_, grace, _, _, path, _ = story(client, owner='ada')

    with Mail() as mail:
        client.post(path, headers=grace, json={'text': 'Which provider version?'})

    [(to, subject, body)] = mail.sent
    assert to == 'ada@example.com'
    assert subject == 'Grace on ATL-1 Refund webhooks'
    assert 'commented on your story' in body and 'Which provider version?' in body


def test_a_mention_tells_that_person() -> None:
    client = TestClient(app)
    _, ada, _, grace_id, _, path, _ = story(client)

    with Mail() as mail:
        said = client.post(path, headers=ada, json={'text': '@grace can you look at this?'}).json()

    assert said['mentions'] == [grace_id]
    assert mail.to() == ['grace@example.com']
    assert 'mentioned you' in mail.sent[0][2]


def test_whoever_asked_hears_the_answer() -> None:
    client = TestClient(app)
    _, ada, grace, _, _, path, _ = story(client)
    client.post(path, headers=grace, json={'text': 'Is v1 still supported?'})

    with Mail() as mail:
        client.post(path, headers=ada, json={'text': 'No, v2 only.'})

    assert mail.to() == ['grace@example.com']
    assert 'replied' in mail.sent[0][2]


def test_nobody_is_told_about_their_own_words() -> None:
    client = TestClient(app)
    _, ada, _, _, _, path, _ = story(client, owner='ada')

    with Mail() as mail:
        client.post(path, headers=ada, json={'text': 'Note to self: check the retries.'})

    assert mail.sent == []


def test_someone_who_turned_emails_off_is_not_told() -> None:
    client = TestClient(app)
    _, ada, grace, _, _, path, _ = story(client, owner='grace')
    client.patch('/auth/me', headers=grace, json={'email_notifications': False})

    with Mail() as mail:
        client.post(path, headers=ada, json={'text': '@Grace this one is yours.'})

    assert mail.sent == []


def test_the_board_counts_what_has_been_said_on_each_story() -> None:
    client = TestClient(app)
    project, ada, grace, _, issue, path, sprint = story(client)
    quiet = make_issue(client, ada, project, sprint, 'Quiet one', 1)
    for text in ('First', 'Second'):
        client.post(path, headers=grace, json={'text': text})

    counts = {
        row['title']: row['comment_count']
        for row in client.get(
            f"/projects/{project['id']}/sprints/{sprint['id']}/issues", headers=ada
        ).json()
    }

    assert counts == {issue['title']: 2, quiet['title']: 0}


def test_issue_comments_support_bounded_pages_and_total_count() -> None:
    client = TestClient(app)
    _, ada, _, _, _, path, _ = story(client)
    for index in range(5):
        assert (
            client.post(path, headers=ada, json={'text': f'Comment {index}'}).status_code == 201
        )

    page = client.get(path, headers=ada, params={'limit': 2, 'offset': 2})

    assert page.status_code == 200
    assert page.headers['x-total-count'] == '5'
    assert [comment['text'] for comment in page.json()] == ['Comment 2', 'Comment 3']


def test_a_mention_is_a_full_name_or_a_first_name_nobody_else_shares() -> None:
    priya, marcus, sam_a, sam_b = (
        Member(id=uuid4(), name=name, email=f'{n}@example.com')
        for n, name in enumerate(['Priya Nair', 'Marcus Chen', 'Sam Lee', 'Sam Ortiz'])
    )
    team_ = [priya, marcus, sam_a, sam_b]

    assert mentioned('@Priya Nair can you check', team_) == [priya.id]
    assert mentioned('thanks @marcus!', team_) == [marcus.id]
    # Two Sams: the first name alone says nobody in particular.
    assert mentioned('@Sam can you look', team_) == []
    assert mentioned('@Sam Ortiz can you look', team_) == [sam_b.id]
    # An address is not a mention, even when its name part matches someone.
    assert mentioned('write to marcus@priya.dev', team_) == []


def test_the_email_links_to_the_story_itself() -> None:
    client = TestClient(app)
    *_, grace, _, issue, path, _ = story(client, owner='ada')

    with Mail() as mail:
        client.post(path, headers=grace, json={'text': 'Which provider version?'})

    assert f"/stories/{issue['id']}" in mail.sent[0][2]
    page = client.get(f"/stories/{issue['id']}")
    assert page.status_code == 200 and 'text/html' in page.headers['content-type']


def test_a_story_is_found_by_its_id_alone_but_only_by_its_team() -> None:
    client = TestClient(app)
    project, ada, *_ , issue, _, _ = story(client)
    outsider = client.post('/auth/signup', json={
        'name': 'Eve', 'email': 'eve@elsewhere.com', 'password': 'correct horse battery',
    }).json()
    eve = {'Authorization': f"Bearer {outsider['access_token']}"}

    found = client.get(f"/issues/{issue['id']}", headers=ada)

    assert found.status_code == 200
    assert found.json()['project_id'] == project['id']
    assert client.get(f"/issues/{issue['id']}", headers=eve).status_code == 404
    assert client.get(f"/issues/{uuid4()}", headers=ada).status_code == 404

def test_issue_comment_cursor_pages_do_not_repeat_when_new_comments_arrive() -> None:
    client = TestClient(app)
    _, ada, _, _, _, path, _ = story(client)
    for index in range(5):
        client.post(path, headers=ada, json={'text': f'Comment {index}'})

    first = client.get(path, headers=ada, params={'limit': 2})
    # The cursor must remain valid if its boundary comment is deleted.
    assert client.delete(f"{path}/{first.json()[-1]['id']}", headers=ada).status_code == 204
    client.post(path, headers=ada, json={'text': 'Arrived between pages'})
    second = client.get(
        path,
        headers=ada,
        params={
            'limit': 2,
            'after_id': first.json()[-1]['id'],
            'after_created_at': first.json()[-1]['created_at'],
        },
    )
    third = client.get(
        path,
        headers=ada,
        params={
            'limit': 2,
            'after_id': second.json()[-1]['id'],
            'after_created_at': second.json()[-1]['created_at'],
        },
    )

    assert [item['text'] for item in first.json()] == ['Comment 0', 'Comment 1']
    assert [item['text'] for item in second.json()] == ['Comment 2', 'Comment 3']
    assert [item['text'] for item in third.json()] == ['Comment 4', 'Arrived between pages']
    assert first.headers['x-has-more'] == second.headers['x-has-more'] == 'true'
    assert third.headers['x-has-more'] == 'false'
