from fastapi.testclient import TestClient

from app.main import app


def test_sprint_planning_respects_the_shared_ai_allowance() -> None:
    from app import ratelimit

    client = TestClient(app)
    user, headers, project, sprint = project_with_sprint(client)
    for _ in range(ratelimit.AI_LIMIT):
        ratelimit.ai_budget(user['id'])
    blocked = client.post(
        f"/projects/{project['id']}/sprints/{sprint['id']}/plan", headers=headers,
    )
    assert blocked.status_code == 429
    assert 'Retry-After' in blocked.headers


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


def test_a_stale_edit_is_refused_rather_than_overwriting() -> None:
    """Two people editing the same field: the second must be told, not ignored."""
    client = TestClient(app)
    user, headers, project, sprint = project_with_sprint(client)
    issue = client.post(
        f"/projects/{project['id']}/issues",
        headers=headers,
        json={'sprint_id': sprint['id'], 'title': 'Shared', 'story_points': 5},
    ).json()
    assert issue['version'] == 1

    # Both open it and see version 1. The first save wins.
    first = client.patch(
        f"/projects/{project['id']}/issues/{issue['id']}",
        headers=headers,
        json={'title': 'Renamed by the lead', 'expected_version': 1},
    )
    assert first.status_code == 200
    assert first.json()['version'] == 2

    stale = client.patch(
        f"/projects/{project['id']}/issues/{issue['id']}",
        headers=headers,
        json={'title': 'Renamed by someone else', 'expected_version': 1},
    )
    assert stale.status_code == 409
    assert 'changed this story' in stale.json()['detail']

    # The first edit survived, and retrying with the current version works.
    assert client.get(
        f"/projects/{project['id']}/sprints/{sprint['id']}/issues", headers=headers
    ).json()[0]['title'] == 'Renamed by the lead'
    assert client.patch(
        f"/projects/{project['id']}/issues/{issue['id']}",
        headers=headers,
        json={'title': 'Agreed name', 'expected_version': 2},
    ).status_code == 200


def test_omitting_the_version_keeps_the_old_last_write_wins_behaviour() -> None:
    """Moving a card by dragging it does not need a version; it changes one field."""
    client = TestClient(app)
    user, headers, project, sprint = project_with_sprint(client)
    issue = client.post(
        f"/projects/{project['id']}/issues",
        headers=headers,
        json={'sprint_id': sprint['id'], 'title': 'Draggable', 'story_points': 3},
    ).json()

    moved = client.patch(
        f"/projects/{project['id']}/issues/{issue['id']}",
        headers=headers,
        json={'status': 'in_progress'},
    )
    assert moved.status_code == 200
    assert moved.json()['version'] == 2
