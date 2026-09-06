"""Removing things, and what removing them must not take with it."""

from fastapi.testclient import TestClient

from app.main import app

PASSWORD = 'correct horse battery staple'


def signup(client: TestClient, name: str, email: str) -> tuple[str, dict]:
    body = client.post(
        '/auth/signup', json={'name': name, 'email': email, 'password': PASSWORD}
    ).json()
    return body['user']['id'], {'Authorization': f"Bearer {body['access_token']}"}


def team_project(client: TestClient) -> tuple[dict, dict, str, str]:
    owner_id, owner = signup(client, 'Ada', 'ada@example.com')
    mate_id, mate = signup(client, 'Grace', 'grace@example.com')
    project = client.post('/projects', headers=owner, json={'name': 'A', 'key': 'ATL'}).json()
    invitation = client.post(
        f"/projects/{project['id']}/invitations", headers=owner, json={'email': 'grace@example.com'}
    ).json()
    client.post(f"/invitations/{invitation['id']}/accept", headers=mate)
    return project, owner, owner_id, mate_id


def a_sprint(client, headers, project, name='Sprint 1') -> dict:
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


def test_a_story_can_be_deleted() -> None:
    client = TestClient(app)
    project, owner, _, _ = team_project(client)
    sprint = a_sprint(client, owner, project)
    issue = client.post(
        f"/projects/{project['id']}/issues",
        headers=owner,
        json={'sprint_id': sprint['id'], 'title': 'Mistake', 'story_points': 3},
    ).json()

    assert client.delete(
        f"/projects/{project['id']}/issues/{issue['id']}", headers=owner
    ).status_code == 204
    assert client.get(f"/projects/{project['id']}/issues", headers=owner).json() == []
    assert client.delete(
        f"/projects/{project['id']}/issues/{issue['id']}", headers=owner
    ).status_code == 404


def test_an_empty_sprint_can_be_discarded_but_one_holding_work_cannot() -> None:
    client = TestClient(app)
    project, owner, _, _ = team_project(client)
    empty = a_sprint(client, owner, project, 'Typo')
    busy = a_sprint(client, owner, project, 'Real')
    client.post(
        f"/projects/{project['id']}/issues",
        headers=owner,
        json={'sprint_id': busy['id'], 'title': 'Work', 'story_points': 3},
    )

    assert client.delete(
        f"/projects/{project['id']}/sprints/{empty['id']}", headers=owner
    ).status_code == 204
    refused = client.delete(f"/projects/{project['id']}/sprints/{busy['id']}", headers=owner)
    assert refused.status_code == 409
    assert 'still holds 1 stories' in refused.json()['detail']


def test_a_closed_sprint_is_kept_as_history() -> None:
    client = TestClient(app)
    project, owner, _, _ = team_project(client)
    sprint = a_sprint(client, owner, project)
    client.post(f"/projects/{project['id']}/sprints/{sprint['id']}/close", headers=owner, json={})

    assert client.delete(
        f"/projects/{project['id']}/sprints/{sprint['id']}", headers=owner
    ).status_code == 409


def test_removing_someone_keeps_what_they_delivered_and_frees_what_they_had_not() -> None:
    client = TestClient(app)
    project, owner, _, mate_id = team_project(client)
    sprint = a_sprint(client, owner, project)

    def story(title: str, status: str) -> dict:
        issue = client.post(
            f"/projects/{project['id']}/issues",
            headers=owner,
            json={
                'sprint_id': sprint['id'],
                'title': title,
                'story_points': 5,
                'assignee_id': mate_id,
            },
        ).json()
        if status != 'todo':
            client.patch(
                f"/projects/{project['id']}/issues/{issue['id']}", headers=owner,
                json={'status': status},
            )
        return issue

    shipped = story('Shipped', 'done')
    open_work = story('Still open', 'in_progress')

    assert client.delete(
        f"/projects/{project['id']}/members/{mate_id}", headers=owner
    ).status_code == 204

    assert [m['name'] for m in client.get(
        f"/projects/{project['id']}/members", headers=owner
    ).json()] == ['Ada']
    listed = client.get(f"/projects/{project['id']}/issues", headers=owner).json()
    by_id = {issue['id']: issue for issue in listed}
    # Credit for finished work survives; open work needs a new owner.
    assert by_id[shipped['id']]['assignee_id'] == mate_id
    assert by_id[open_work['id']]['assignee_id'] is None


def test_only_the_owner_removes_people_and_never_themselves() -> None:
    client = TestClient(app)
    project, owner, owner_id, mate_id = team_project(client)
    _, mate = signup(client, 'Grace Again', 'grace2@example.com')

    assert client.delete(
        f"/projects/{project['id']}/members/{owner_id}", headers=owner
    ).status_code == 400
    assert client.delete(
        f"/projects/{project['id']}/members/{mate_id}", headers=mate
    ).status_code == 404
