"""Work collected before it is scheduled.

A story used to require a sprint, so there was nowhere to put work you had not
committed to yet, and a sprint that closed with unfinished stories left them
inside itself where nobody would look again.
"""

from fastapi.testclient import TestClient

from app.main import app

PASSWORD = 'correct horse battery staple'


def workspace(client: TestClient) -> tuple[dict, dict, str]:
    signup = client.post(
        '/auth/signup',
        json={'name': 'Ada', 'email': 'ada@example.com', 'password': PASSWORD},
    ).json()
    headers = {'Authorization': f"Bearer {signup['access_token']}"}
    project = client.post('/projects', headers=headers, json={'name': 'A', 'key': 'ATL'}).json()
    return headers, project, signup['user']['id']


def sprint_for(client, headers, project, name='Sprint 1') -> dict:
    return client.post(
        f"/projects/{project['id']}/sprints",
        headers=headers,
        json={
            'name': name,
            'start_date': '2026-09-07',
            'end_date': '2026-09-18',
            'committed_story_points': 20,
        },
    ).json()


def add(client, headers, project, title, sprint=None, points=3) -> dict:
    body = {'title': title, 'story_points': points}
    if sprint:
        body['sprint_id'] = sprint['id']
    return client.post(f"/projects/{project['id']}/issues", headers=headers, json=body).json()


def titles(response) -> list[str]:
    return sorted(issue['title'] for issue in response.json())


def test_a_story_can_be_collected_without_a_sprint() -> None:
    client = TestClient(app)
    headers, project, _ = workspace(client)
    sprint = sprint_for(client, headers, project)
    add(client, headers, project, 'Someday', points=5)
    add(client, headers, project, 'Committed', sprint=sprint)

    assert titles(client.get(f"/projects/{project['id']}/backlog", headers=headers)) == ['Someday']
    assert titles(
        client.get(f"/projects/{project['id']}/sprints/{sprint['id']}/issues", headers=headers)
    ) == ['Committed']
    # Both belong to the project regardless of where they sit.
    assert titles(client.get(f"/projects/{project['id']}/issues", headers=headers)) == [
        'Committed',
        'Someday',
    ]


def test_a_backlog_story_can_be_edited_and_deleted_without_a_sprint() -> None:
    client = TestClient(app)
    headers, project, _ = workspace(client)
    issue = add(client, headers, project, 'Rough idea')

    updated = client.patch(
        f"/projects/{project['id']}/issues/{issue['id']}",
        headers=headers,
        json={'title': 'Sharper idea', 'description': 'Now with detail.'},
    )
    assert updated.status_code == 200
    assert updated.json()['title'] == 'Sharper idea'
    assert updated.json()['sprint_id'] is None

    assert client.delete(
        f"/projects/{project['id']}/issues/{issue['id']}", headers=headers
    ).status_code == 204
    assert client.get(f"/projects/{project['id']}/backlog", headers=headers).json() == []


def test_planning_can_pull_the_backlog_into_the_sprint() -> None:
    client = TestClient(app)
    headers, project, me = workspace(client)
    sprint = sprint_for(client, headers, project)
    add(client, headers, project, 'Waiting A', points=2)
    add(client, headers, project, 'Waiting B', points=2)

    ignored = client.post(
        f"/projects/{project['id']}/sprints/{sprint['id']}/plan", headers=headers, json={}
    ).json()
    assert ignored['assignments'] == [], 'the backlog is opt-in'

    plan = client.post(
        f"/projects/{project['id']}/sprints/{sprint['id']}/plan?include_backlog=true",
        headers=headers,
        json={},
    ).json()
    assert sorted(a['title'] for a in plan['assignments']) == ['Waiting A', 'Waiting B']

    # Still only a proposal until it is applied.
    assert len(client.get(f"/projects/{project['id']}/backlog", headers=headers).json()) == 2
    client.post(
        f"/projects/{project['id']}/sprints/{sprint['id']}/plan/apply",
        headers=headers,
        json=[
            {
                'issue_id': a['issue_id'],
                'assignee_id': a['assignee_id'],
                'story_points': a['story_points'],
            }
            for a in plan['assignments']
        ],
    )

    assert client.get(f"/projects/{project['id']}/backlog", headers=headers).json() == []
    assert titles(
        client.get(f"/projects/{project['id']}/sprints/{sprint['id']}/issues", headers=headers)
    ) == ['Waiting A', 'Waiting B']


def test_the_backlog_is_private_to_its_project() -> None:
    client = TestClient(app)
    headers, project, _ = workspace(client)
    add(client, headers, project, 'Ours')
    outsider = client.post(
        '/auth/signup',
        json={'name': 'Eve', 'email': 'eve@example.com', 'password': PASSWORD},
    ).json()

    assert client.get(f"/projects/{project['id']}/backlog").status_code == 401
    assert client.get(
        f"/projects/{project['id']}/backlog",
        headers={'Authorization': f"Bearer {outsider['access_token']}"},
    ).status_code == 404


def test_a_story_cannot_be_smuggled_into_another_projects_sprint() -> None:
    client = TestClient(app)
    headers, mine, _ = workspace(client)
    other = client.post('/projects', headers=headers, json={'name': 'B', 'key': 'BBB'}).json()
    their_sprint = sprint_for(client, headers, other, 'Theirs')

    refused = client.post(
        f"/projects/{mine['id']}/issues",
        headers=headers,
        json={'title': 'Smuggled', 'sprint_id': their_sprint['id']},
    )
    assert refused.status_code == 404
