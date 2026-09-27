"""A story's priority, and the board a project starts with."""

from fastapi.testclient import TestClient

from app.importer import read_csv
from app.main import app
from app.models import DEFAULT_COLUMNS, BoardColumn, Priority, Project, WorkStatus
from tests.test_review import team


def test_a_story_carries_a_priority_that_can_change() -> None:
    client = TestClient(app)
    project, ada, _, _ = team(client)
    base = f"/projects/{project['id']}/issues"

    plain = client.post(base, headers=ada, json={'title': 'Receipts'}).json()
    urgent = client.post(base, headers=ada, json={'title': 'Outage', 'priority': 'high'}).json()
    lowered = client.patch(f"{base}/{urgent['id']}", headers=ada, json={'priority': 'low'}).json()

    assert plain['priority'] == 'medium'
    assert urgent['priority'] == 'high'
    assert lowered['priority'] == 'low'
    unknown = client.post(base, headers=ada, json={'title': 'X', 'priority': 'soon'})
    assert unknown.status_code == 422


def test_a_csv_priority_is_read_in_jira_s_words() -> None:
    rows, _ = read_csv('Summary,Priority\nA,Highest\nB,Minor\nC,\nD,Whenever\n', [])
    assert [row.priority for row in rows] == [
        Priority.HIGH,
        Priority.LOW,
        Priority.MEDIUM,
        Priority.MEDIUM,
    ]


def test_a_board_nobody_chose_moves_to_the_current_default_and_a_chosen_one_stays() -> None:
    first = [
        {'id': 'todo', 'name': 'To do', 'status': 'todo'},
        {'id': 'in_progress', 'name': 'In progress', 'status': 'in_progress'},
        {'id': 'done', 'name': 'Done', 'status': 'done'},
    ]
    owner = '00000000-0000-0000-0000-000000000001'
    untouched = Project(name='A', key='AA', owner_id=owner, columns=first)
    renamed = Project(
        name='B', key='BB', owner_id=owner, columns=[*first[:2], {**first[2], 'name': 'Shipped'}]
    )

    upgraded = [c.id for c in untouched.columns]
    assert upgraded == ['todo', 'in_progress', 'review', 'blocked', 'done']
    assert [c.name for c in renamed.columns] == ['To do', 'In progress', 'Shipped']
    blocked = BoardColumn(id='blocked', name='Blocked', status=WorkStatus.IN_PROGRESS)
    assert DEFAULT_COLUMNS[3] == blocked
