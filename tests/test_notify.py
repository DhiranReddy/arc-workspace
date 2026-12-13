"""What leaves the product on its own: standups to Slack, reminders and assignment emails."""

from datetime import UTC, datetime
from unittest.mock import patch
from uuid import UUID

from fastapi.testclient import TestClient

from app.auth import create_verify_token
from app.main import app
from app.notify import run_due
from app.store import store
from tests.test_review import team
from tests.test_sprint_lifecycle import make_issue, make_sprint

WEBHOOK = 'https://hooks.slack.com/services/T000/B000/XXXX'
# Wednesday 16 September 2026, 04:10 UTC: 09:40 in India, the night before in California.
MORNING_IN_INDIA = datetime(2026, 9, 16, 4, 10, tzinfo=UTC)


def configured(client, **settings):
    project, ada, grace, grace_id = team(client)
    base = f"/projects/{project['id']}"
    # Both confirm their addresses, as anyone the product emails has to.
    for email in ('ada@example.com', 'grace@example.com'):
        token = create_verify_token(store.find_user_by_email(email))
        client.post('/auth/verify-email', json={'token': token})
    client.patch(base, headers=ada, json={'timezone': 'Asia/Kolkata', **settings})
    return project, ada, grace, grace_id, base


class Outbox:
    def __init__(self):
        self.emails, self.posts = [], []

    def __enter__(self):
        self._patches = [
            # These tests exercise delivery behavior with a fake provider; the
            # production guard correctly leaves the outbox pending without a provider.
            patch('app.emailer.delivers', return_value=True),
            patch('app.emailer._deliver', side_effect=lambda to, subject, body, html=None:
                  self.emails.append((to, subject))),
            patch('app.notify.post_to_slack', side_effect=lambda url, text:
                  self.posts.append(text) or True),
        ]
        for active in self._patches:
            active.start()
        return self

    def __exit__(self, *_):
        for active in self._patches:
            active.stop()


def test_the_standup_posts_once_after_its_time_on_a_weekday_in_the_teams_timezone() -> None:
    client = TestClient(app)
    project, ada, grace, grace_id, base = configured(client, standup_post_time='09:30')
    client.put(f'{base}/integrations/slack', headers=ada, json={'webhook_url': WEBHOOK})
    sprint = make_sprint(client, ada, project, 'Sprint 5', '2026-09-14', '2026-09-25')
    make_issue(client, ada, project, sprint, 'Refund webhooks', 5)

    with Outbox() as outbox:
        too_early = run_due(datetime(2026, 9, 16, 3, 50, tzinfo=UTC))    # 09:20 IST
        first = run_due(MORNING_IN_INDIA)
        again = run_due(MORNING_IN_INDIA.replace(minute=40))
        saturday = run_due(datetime(2026, 9, 19, 4, 10, tzinfo=UTC))

    assert (too_early, len(first), again, saturday) == ([], 1, [], [])
    assert outbox.posts[0].startswith('*Standup for Sprint 5* since Tue 15 Sep')


def test_nothing_is_posted_without_a_slack_connection_or_a_running_sprint() -> None:
    client = TestClient(app)
    project, ada, grace, grace_id, base = configured(client, standup_post_time='09:30')

    with Outbox() as outbox:
        run_due(MORNING_IN_INDIA)                      # not connected
        client.put(f'{base}/integrations/slack', headers=ada, json={'webhook_url': WEBHOOK})
        run_due(MORNING_IN_INDIA.replace(day=17))      # connected, but no sprint

    assert outbox.posts == []


def test_the_journal_reminder_skips_whoever_wrote_is_away_or_opted_out() -> None:
    client = TestClient(app)
    project, ada, grace, grace_id, base = configured(client, journal_reminder_time='17:30')
    evening_in_india = datetime(2026, 9, 16, 12, 30, tzinfo=UTC)   # 18:00 IST

    with Outbox() as outbox:
        run_due(evening_in_india)
    assert sorted(to for to, _ in outbox.emails) == ['ada@example.com', 'grace@example.com']

    client.post(f'{base}/work-entries', headers=grace,
                json=[{'day': '2026-09-17', 'text': 'Shipped search'}])
    client.post(f'{base}/holidays', headers=ada, json={
        'member_id': project['owner_id'], 'start_date': '2026-09-17', 'end_date': '2026-09-17'})
    client.patch('/auth/me', headers=grace, json={'email_notifications': False})
    with Outbox() as outbox:
        run_due(evening_in_india.replace(day=17))
    assert outbox.emails == []


def test_people_are_emailed_about_work_put_on_their_name_by_someone_else() -> None:
    client = TestClient(app)
    project, ada, grace, grace_id, base = configured(client)
    sprint = make_sprint(client, ada, project, 'Sprint 5', '2026-09-14', '2026-09-25')
    story = make_issue(client, ada, project, sprint, 'Refund webhooks', 5)
    mine = make_issue(client, ada, project, sprint, 'Search', 3)

    with Outbox() as outbox:
        client.post(f"{base}/sprints/{sprint['id']}/plan/apply", headers=ada, json=[
            {'issue_id': story['id'], 'assignee_id': grace_id},
            {'issue_id': mine['id'], 'assignee_id': project['owner_id']},   # Ada, herself
        ])
        # Unchanged owner: no second email.
        client.patch(f"{base}/issues/{story['id']}", headers=ada, json={'assignee_id': grace_id})
    assert outbox.emails == [('grace@example.com', '1 story for you in Sprint 5')]

    client.patch('/auth/me', headers=grace, json={'email_notifications': False})
    with Outbox() as outbox:
        client.patch(f"{base}/issues/{mine['id']}", headers=ada, json={'assignee_id': grace_id})
    assert outbox.emails == []


def test_a_slack_webhook_must_be_slacks_and_never_leaves_the_server() -> None:
    client = TestClient(app)
    project, ada, grace, grace_id, base = configured(client)

    assert client.put(f'{base}/integrations/slack', headers=ada,
                      json={'webhook_url': 'http://169.254.169.254/latest'}).status_code == 422
    for deceptive in (
        'https://hooks.slack.com.evil.example/services/T/B/S',
        'https://hooks.slack.com@evil.example/services/T/B/S',
        'https://hooks.slack.com/services/T/B/S?redirect=https://evil.example',
        'https://hooks.slack.com/services/T/B/S/extra',
    ):
        assert client.put(f'{base}/integrations/slack', headers=ada,
                          json={'webhook_url': deceptive}).status_code == 422
    assert client.put(f'{base}/integrations/slack', headers=grace,
                      json={'webhook_url': WEBHOOK}).status_code == 403
    connected = client.put(f'{base}/integrations/slack', headers=ada, json={'webhook_url': WEBHOOK})

    assert connected.json() | {'slack_oauth_available': None, 'github_oauth_available': None} == {
        'slack_connected': True, 'github_connected': False, 'sentry_connected': False,
        'slack_command_connected': False,
        'slack_oauth_available': None, 'github_oauth_available': None,
    }
    for path in ('/projects', f'{base}/activity'):
        response = client.get(path, headers=grace)
        assert 'hooks.slack.com' not in response.text


def test_a_time_of_day_must_be_a_time_and_null_turns_it_off() -> None:
    client = TestClient(app)
    project, ada, grace, grace_id, base = configured(client, standup_post_time='09:30')

    assert client.patch(base, headers=ada, json={'standup_post_time': '9.30am'}).status_code == 422
    off = client.patch(base, headers=ada, json={'standup_post_time': None}).json()
    assert off['standup_post_time'] is None and off['timezone'] == 'Asia/Kolkata'
    assert UUID(grace_id)


def test_someone_on_two_projects_is_reminded_once() -> None:
    client = TestClient(app)
    project, ada, grace, grace_id, base = configured(client, journal_reminder_time='17:30')
    second = client.post('/projects', headers=ada, json={'name': 'B', 'key': 'BEE'}).json()
    client.patch(f"/projects/{second['id']}", headers=ada,
                 json={'timezone': 'Asia/Kolkata', 'journal_reminder_time': '17:30'})

    with Outbox() as outbox:
        run_due(datetime(2026, 9, 16, 12, 30, tzinfo=UTC))

    assert [to for to, _ in outbox.emails].count('ada@example.com') == 1
