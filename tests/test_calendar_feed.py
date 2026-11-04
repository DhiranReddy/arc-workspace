"""The team's calendar as a feed a calendar app subscribes to, without signing in."""

from urllib.parse import urlparse

from fastapi.testclient import TestClient

from app.main import app
from tests.test_review import team
from tests.test_sprint_lifecycle import make_sprint


def test_the_feed_carries_sprints_leave_and_the_standup() -> None:
    client = TestClient(app)
    project, ada, grace, grace_id = team(client)
    base = f"/projects/{project['id']}"
    make_sprint(client, ada, project, 'Sprint 5', '2026-09-14', '2026-09-25')
    client.post(f'{base}/holidays', headers=ada, json={
        'member_id': grace_id, 'start_date': '2026-09-21', 'end_date': '2026-09-22',
        'reason': 'Family visit, and a wedding; long one ' * 3,
    })
    client.patch(base, headers=ada, json={'standup_post_time': '09:30'})

    url = client.get(f'{base}/calendar-feed', headers=grace).json()['url']
    ics = client.get(urlparse(url).path)  # no sign-in: a calendar app has none

    assert ics.headers['content-type'].startswith('text/calendar')
    assert ics.headers['cache-control'] == 'private, no-store'
    text = ics.text
    assert 'SUMMARY:Sprint 5' in text
    assert 'DTSTART;VALUE=DATE:20260914' in text and 'DTEND;VALUE=DATE:20260926' in text
    assert 'Grace away' in text
    assert 'Family visit' not in text  # Personal reasons stay out of subscription feeds.
    assert 'RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR' in text and 'T093000' in text
    assert all(len(line.encode()) <= 75 for line in text.split('\r\n'))


def test_a_reset_or_leaving_the_project_ends_the_old_address() -> None:
    client = TestClient(app)
    project, ada, grace, grace_id = team(client)
    base = f"/projects/{project['id']}"
    old = urlparse(client.get(f'{base}/calendar-feed', headers=grace).json()['url']).path
    new = urlparse(client.post(f'{base}/calendar-feed/reset', headers=grace).json()['url']).path

    assert client.get(old).status_code == 404
    assert client.get(new).status_code == 200
    client.delete(f'{base}/members/{grace_id}', headers=ada)
    assert client.get(new).status_code == 404
    assert client.get('/calendar/not-a-token.ics').status_code == 404
