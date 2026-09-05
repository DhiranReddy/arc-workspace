from fastapi.testclient import TestClient

from app.main import app
from app.store import store


def setup_function() -> None:
    store.users.clear()
    store.projects.clear()
    store.members.clear()
    store.sprints.clear()
    store.holidays.clear()
    store.work_logs.clear()
    store.issues.clear()


def project_with_sprint(client: TestClient) -> tuple[dict, str, dict, dict]:
    signup = client.post(
        '/auth/signup',
        json={
            'name': 'Ada',
            'email': 'ada@example.com',
            'password': 'correct horse battery staple',
        },
    ).json()
    headers = {'Authorization': f"Bearer {signup['access_token']}"}
    project = client.post('/projects', headers=headers, json={'name': 'Atlas', 'key': 'ATL'}).json()
    sprint = client.post(
        f"/projects/{project['id']}/sprints",
        headers=headers,
        json={
            'name': 'Sprint 1',
            'start_date': '2026-09-07',
            'end_date': '2026-09-18',
            'committed_story_points': 20,
        },
    ).json()
    return signup['user'], headers, project, sprint


def test_issue_lifecycle_and_sprint_assignee_validation() -> None:
    client = TestClient(app)
    user, headers, project, sprint = project_with_sprint(client)

    created = client.post(
        f"/projects/{project['id']}/issues",
        headers=headers,
        json={
            'sprint_id': sprint['id'],
            'title': 'Capacity API',
            'issue_type': 'feature',
            'story_points': 5,
            'assignee_id': user['id'],
        },
    )

    assert created.status_code == 201
    issue = created.json()
    assert issue['status'] == 'todo'
    listed = client.get(
        f"/projects/{project['id']}/sprints/{sprint['id']}/issues", headers=headers
    )
    assert listed.json()[0]['title'] == 'Capacity API'

    updated = client.patch(
        f"/projects/{project['id']}/issues/{issue['id']}", headers=headers, json={'status': 'done'}
    )
    assert updated.status_code == 200
    assert updated.json()['status'] == 'done'

    rejected = client.post(
        f"/projects/{project['id']}/issues",
        headers=headers,
        json={
            'sprint_id': sprint['id'],
            'title': 'Invalid assignment',
            'assignee_id': '00000000-0000-0000-0000-000000000001',
        },
    )
    assert rejected.status_code == 400


def test_issue_routes_reject_anonymous_and_non_member_callers() -> None:
    client = TestClient(app)
    user, headers, project, sprint = project_with_sprint(client)
    issue = client.post(
        f"/projects/{project['id']}/issues",
        headers=headers,
        json={'sprint_id': sprint['id'], 'title': 'Private work', 'story_points': 3},
    ).json()
    outsider = client.post(
        '/auth/signup',
        json={
            'name': 'Eve',
            'email': 'eve@example.com',
            'password': 'correct horse battery staple',
        },
    ).json()
    outsider_headers = {'Authorization': f"Bearer {outsider['access_token']}"}

    for request_headers in ({}, outsider_headers):
        assert client.get(
            f"/projects/{project['id']}/sprints/{sprint['id']}/issues", headers=request_headers
        ).status_code in (401, 404)
        assert client.patch(
            f"/projects/{project['id']}/issues/{issue['id']}",
            headers=request_headers,
            json={'title': 'pwned'},
        ).status_code in (401, 404)
        assert client.get(
            f"/projects/{project['id']}/sprints/{sprint['id']}/summary", headers=request_headers
        ).status_code in (401, 404)

    assert client.get(
        f"/projects/{project['id']}/sprints/{sprint['id']}/issues", headers=headers
    ).json()[0]['title'] == 'Private work'
