"""An earlier morning's standup, and today's as Slack would get it."""

from datetime import timedelta
from uuid import UUID

from fastapi.testclient import TestClient

from app.dependencies import project_today
from app.main import app
from app.store import store
from tests.test_review import team


def test_an_earlier_morning_counts_only_what_was_done_by_then() -> None:
    client = TestClient(app)
    project, ada, _, _ = team(client)
    base = f"/projects/{project['id']}"
    today = project_today(store.get_project(UUID(project['id'])))
    start = today - timedelta(days=13)
    sprint = client.post(f'{base}/sprints', headers=ada, json={
        'name': 'S', 'start_date': start.isoformat(),
        'end_date': (start + timedelta(days=20)).isoformat(), 'committed_story_points': 10,
    }).json()
    ada_id = client.get('/auth/me', headers=ada).json()['id']
    story = client.post(f'{base}/issues', headers=ada, json={
        'title': 'Refunds', 'sprint_id': sprint['id'], 'assignee_id': ada_id,
        'story_points': 3,
    }).json()
    client.patch(f"{base}/issues/{story['id']}", headers=ada, json={
        'status': 'done', 'completed_on': today.isoformat(),
    })
    path = f"{base}/sprints/{sprint['id']}/standup"

    now = client.get(path, headers=ada).json()
    earlier = client.get(path, headers=ada, params={'day': (today - timedelta(days=7)).isoformat()})
    ahead = client.get(path, headers=ada, params={'day': (today + timedelta(days=1)).isoformat()})
    before = client.get(path, headers=ada, params={'day': (start - timedelta(days=1)).isoformat()})

    mine = next(p for p in now['people'] if p['member_name'] == 'Ada')
    assert mine['finished'] == ['Refunds']
    then = next(p for p in earlier.json()['people'] if p['member_name'] == 'Ada')
    assert then['finished'] == []
    assert ahead.status_code == before.status_code == 400


def test_the_slack_preview_is_the_posted_words_and_needs_no_connection() -> None:
    client = TestClient(app)
    project, _, grace, _ = team(client)

    preview = client.get(
        f"/projects/{project['id']}/integrations/slack/standup", headers=grace
    ).json()

    assert preview == {'text': '', 'connected': False}  # no sprint running yet
