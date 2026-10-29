"""A team's own board columns, each one of the three states everything else reads."""

from fastapi.testclient import TestClient

from app.main import app
from tests.test_review import team

REVIEW = [
    {'id': 'todo', 'name': 'To do', 'status': 'todo'},
    {'id': 'doing', 'name': 'Doing', 'status': 'in_progress', 'limit': 3},
    {'id': 'review', 'name': 'In review', 'status': 'in_progress', 'limit': 2},
    {'id': 'done', 'name': 'Done', 'status': 'done'},
]


def test_a_story_moved_into_a_column_takes_that_columns_state() -> None:
    client = TestClient(app)
    project, ada, grace, _ = team(client)
    base = f"/projects/{project['id']}"
    columns = [c['id'] for c in project['columns']]
    assert columns == ['todo', 'in_progress', 'review', 'blocked', 'done']

    saved = client.patch(base, headers=ada, json={'columns': REVIEW}).json()
    story = client.post(f'{base}/issues', headers=grace, json={'title': 'S'}).json()
    path = f"{base}/issues/{story['id']}"

    reviewed = client.patch(path, headers=grace, json={'column': 'review'}).json()
    assert (reviewed['column'], reviewed['status']) == ('review', 'in_progress')
    assert reviewed['started_on']  # the in-progress clock started
    # Moving by state alone puts it in that state's first column.
    finished = client.patch(path, headers=grace, json={'status': 'done'}).json()
    assert (finished['column'], finished['status']) == (None, 'done')
    assert client.patch(path, headers=grace, json={'column': 'nowhere'}).status_code == 400
    assert saved['columns'][2]['limit'] == 2


def test_a_board_keeps_a_column_for_every_state_and_only_leads_change_it() -> None:
    client = TestClient(app)
    project, ada, grace, _ = team(client)
    base = f"/projects/{project['id']}"

    no_done = client.patch(base, headers=ada, json={'columns': REVIEW[:3]})
    twice = client.patch(base, headers=ada, json={'columns': [*REVIEW, REVIEW[0]]})
    by_member = client.patch(base, headers=grace, json={'columns': REVIEW})

    assert no_done.status_code == twice.status_code == 422
    assert 'done' in no_done.text
    assert by_member.status_code == 403


def test_a_column_limit_blocks_new_moves_but_allows_same_column_edits_and_frees_capacity() -> None:
    client = TestClient(app)
    project, ada, grace, _ = team(client)
    base = f"/projects/{project['id']}"
    assert client.patch(base, headers=ada, json={'columns': REVIEW}).status_code == 200

    stories = [
        client.post(f'{base}/issues', headers=grace, json={'title': title}).json()
        for title in ('First', 'Second', 'Third')
    ]
    paths = [f"{base}/issues/{story['id']}" for story in stories]

    assert client.patch(paths[0], headers=grace, json={'column': 'review'}).status_code == 200
    assert client.patch(paths[1], headers=grace, json={'column': 'review'}).status_code == 200
    blocked = client.patch(paths[2], headers=grace, json={'column': 'review'})
    assert blocked.status_code == 409
    assert 'WIP limit of 2' in blocked.json()['detail']

    edited = client.patch(
        paths[0], headers=grace, json={'column': 'review', 'title': 'First revised'}
    )
    assert edited.status_code == 200
    assert edited.json()['title'] == 'First revised'

    assert client.patch(paths[0], headers=grace, json={'status': 'done'}).status_code == 200
    freed = client.patch(paths[2], headers=grace, json={'column': 'review'})
    assert freed.status_code == 200


def test_backlog_intake_is_not_limited_by_a_board_column() -> None:
    client = TestClient(app)
    project, ada, grace, _ = team(client)
    base = f"/projects/{project['id']}"
    columns = [{**REVIEW[0], 'limit': 5}, *REVIEW[1:]]
    assert client.patch(base, headers=ada, json={'columns': columns}).status_code == 200

    for title in ('First', 'Second', 'Third', 'Fourth', 'Fifth', 'Sixth'):
        response = client.post(f'{base}/issues', headers=grace, json={'title': title})
        assert response.status_code == 201
