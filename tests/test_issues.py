from datetime import date

from fastapi.testclient import TestClient

from app.main import app
from app.store import store


def setup_function() -> None:
    store.members.clear()
    store.sprints.clear()
    store.holidays.clear()
    store.work_logs.clear()
    store.issues.clear()


def test_issue_lifecycle_and_sprint_assignee_validation() -> None:
    client = TestClient(app)
    member = client.post('/members', json={'name': 'Ada', 'email': 'ada@example.com'}).json()
    sprint = client.post(
        '/sprints',
        json={
            'name': 'Sprint 1',
            'start_date': date(2026, 9, 7).isoformat(),
            'end_date': date(2026, 9, 18).isoformat(),
            'committed_story_points': 20,
        },
    ).json()
    client.post(f"/sprints/{sprint['id']}/members/{member['id']}")

    created = client.post(
        '/issues',
        json={
            'sprint_id': sprint['id'],
            'title': 'Capacity API',
            'issue_type': 'feature',
            'story_points': 5,
            'assignee_id': member['id'],
        },
    )

    assert created.status_code == 201
    issue = created.json()
    assert issue['status'] == 'todo'
    assert client.get(f"/sprints/{sprint['id']}/issues").json()[0]['title'] == 'Capacity API'
    updated = client.patch(f"/issues/{issue['id']}", json={'status': 'done'})
    assert updated.status_code == 200
    assert updated.json()['status'] == 'done'

    rejected = client.post(
        '/issues',
        json={
            'sprint_id': sprint['id'],
            'title': 'Invalid assignment',
            'assignee_id': '00000000-0000-0000-0000-000000000001',
        },
    )
    assert rejected.status_code == 400
