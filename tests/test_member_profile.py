"""A teammate's title and photo: what the top bar, the roster and the standup show."""

from fastapi.testclient import TestClient

from app.main import app
from tests.test_review import team

PHOTO = 'data:image/png;base64,iVBORw0KGgo='


def test_a_person_sets_their_own_photo_and_a_lead_sets_titles() -> None:
    client = TestClient(app)
    project, ada, grace, grace_id = team(client)
    ada_id = client.get('/auth/me', headers=ada).json()['id']
    base = f"/projects/{project['id']}/members"

    mine = client.patch(f'{base}/{grace_id}', headers=grace, json={'avatar': PHOTO})
    titled = client.patch(f'{base}/{grace_id}', headers=ada, json={'title': 'Senior Engineer'})
    others_photo = client.patch(f'{base}/{ada_id}', headers=grace, json={'avatar': PHOTO})
    others_title = client.patch(f'{base}/{ada_id}', headers=grace, json={'title': 'Intern'})

    assert mine.status_code == 200 and mine.json()['avatar'] == PHOTO
    assert titled.json()['title'] == 'Senior Engineer'
    assert others_photo.status_code == others_title.status_code == 403
    listed = {m['id']: m for m in client.get(base, headers=ada).json()}
    assert (listed[grace_id]['title'], listed[grace_id]['avatar']) == ('Senior Engineer', PHOTO)


def test_only_a_picture_is_taken_as_a_photo() -> None:
    client = TestClient(app)
    project, _, grace, grace_id = team(client)
    path = f"/projects/{project['id']}/members/{grace_id}"

    for bad in ('javascript:alert(1)', 'data:image/svg+xml;base64,PHN2Zz4=', 'data:text/html,hi'):
        assert client.patch(path, headers=grace, json={'avatar': bad}).status_code == 422
    assert client.patch(path, headers=grace, json={'avatar': ''}).json()['avatar'] == ''
