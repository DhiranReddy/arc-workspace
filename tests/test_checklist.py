"""A story's checklist: what it needs done, ticked off where everyone sees it."""

from fastapi.testclient import TestClient

from app.main import app
from tests.test_review import team


def test_a_checklist_is_kept_ticked_and_bounded() -> None:
    client = TestClient(app)
    project, ada, *_ = team(client)
    base = f"/projects/{project['id']}"
    story = client.post(f'{base}/issues', headers=ada, json={
        'title': 'Refunds', 'checklist': [{'text': ' Partial refunds '}, {'text': 'Webhook'}],
    }).json()
    first, second = story['checklist']
    assert (first['text'], first['done']) == ('Partial refunds', False)

    path = f"{base}/issues/{story['id']}"
    ticked = client.patch(path, headers=ada, json={
        'checklist': [{**first, 'done': True}, second],
    }).json()
    assert [item['done'] for item in ticked['checklist']] == [True, False]
    assert ticked['checklist'][0]['id'] == first['id']  # the same item, not a new one

    blank = client.patch(path, headers=ada, json={'checklist': [{'text': '  '}]})
    too_long = client.patch(path, headers=ada, json={'checklist': [{'text': 'x'}] * 31})
    cleared = client.patch(path, headers=ada, json={'checklist': None}).json()
    assert blank.status_code == too_long.status_code == 422
    assert cleared['checklist'] == []
