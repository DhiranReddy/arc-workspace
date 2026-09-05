import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from app.main import app
from app.models import MAX_SPRINT_DAYS, HolidayCreate, SprintCreate


def project(client: TestClient, key: str = 'ATL') -> tuple[dict, dict]:
    signup = client.post(
        '/auth/signup',
        json={'name': 'Lead', 'email': 'lead@example.com', 'password': 'correct horse staple'},
    ).json()
    headers = {'Authorization': f"Bearer {signup['access_token']}"}
    return headers, client.post('/projects', headers=headers, json={'name': 'A', 'key': key}).json()


@pytest.mark.parametrize(
    ('start', 'end'),
    [('2026-09-18', '2026-09-07'), ('2020-01-01', '2030-01-01')],
    ids=['end-before-start', 'longer-than-the-cap'],
)
def test_sprint_dates_are_rejected(start: str, end: str) -> None:
    with pytest.raises(ValidationError):
        SprintCreate(name='S', start_date=start, end_date=end, committed_story_points=1)


def test_sprint_at_exactly_the_cap_is_accepted() -> None:
    sprint = SprintCreate(
        name='S', start_date='2026-01-01', end_date='2026-03-31', committed_story_points=1
    )
    assert (sprint.end_date - sprint.start_date).days + 1 == MAX_SPRINT_DAYS


def test_holiday_end_must_not_precede_start() -> None:
    with pytest.raises(ValidationError):
        HolidayCreate(
            member_id='00000000-0000-0000-0000-000000000001',
            start_date='2026-09-11',
            end_date='2026-09-10',
        )


def test_signup_rejects_an_address_that_is_not_an_email() -> None:
    assert TestClient(app).post(
        '/auth/signup', json={'name': 'X', 'email': 'lol', 'password': 'correct horse staple'}
    ).status_code == 422


def test_project_keys_are_unique_per_owner_but_not_globally() -> None:
    client = TestClient(app)
    headers, _ = project(client)

    assert client.post(
        '/projects', headers=headers, json={'name': 'B', 'key': 'ATL'}
    ).status_code == 409
    # Lowercase input normalises to the same key, so it collides too.
    assert client.post(
        '/projects', headers=headers, json={'name': 'B', 'key': 'atl'}
    ).status_code == 409

    other = client.post(
        '/auth/signup',
        json={'name': 'Other', 'email': 'other@example.com', 'password': 'correct horse staple'},
    ).json()
    assert client.post(
        '/projects',
        headers={'Authorization': f"Bearer {other['access_token']}"},
        json={'name': 'C', 'key': 'ATL'},
    ).status_code == 201


def test_invitation_email_whitespace_does_not_break_acceptance() -> None:
    client = TestClient(app)
    headers, created = project(client)
    guest = client.post(
        '/auth/signup',
        json={'name': 'Guest', 'email': 'guest@example.com', 'password': 'correct horse staple'},
    ).json()
    invitation = client.post(
        f"/projects/{created['id']}/invitations",
        headers=headers,
        json={'email': '  Guest@Example.com  '},
    ).json()

    assert invitation['email'] == 'guest@example.com'
    assert client.post(
        f"/invitations/{invitation['id']}/accept",
        headers={'Authorization': f"Bearer {guest['access_token']}"},
    ).status_code == 200


def test_leave_is_listed_and_removable_by_project_members_only() -> None:
    client = TestClient(app)
    headers, created = project(client)
    me = client.get('/auth/me', headers=headers).json()
    booked = client.post(
        f"/projects/{created['id']}/holidays",
        headers=headers,
        json={
            'member_id': me['id'],
            'start_date': '2026-09-09',
            'end_date': '2026-09-11',
            'reason': 'Annual leave',
        },
    ).json()

    listed = client.get(f"/projects/{created['id']}/holidays", headers=headers)
    assert [row['reason'] for row in listed.json()] == ['Annual leave']
    assert client.get(f"/projects/{created['id']}/holidays").status_code == 401

    assert client.delete(
        f"/projects/{created['id']}/holidays/{booked['id']}", headers=headers
    ).status_code == 204
    assert client.get(f"/projects/{created['id']}/holidays", headers=headers).json() == []
    assert client.delete(
        f"/projects/{created['id']}/holidays/{booked['id']}", headers=headers
    ).status_code == 404
