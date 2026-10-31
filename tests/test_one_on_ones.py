"""Booking one-to-ones: a lead books anyone's, everyone their own."""

from datetime import UTC, datetime, timedelta

from fastapi.testclient import TestClient

from app.main import app
from tests.test_review import team


def test_a_lead_books_anyone_and_a_member_sees_only_their_own() -> None:
    client = TestClient(app)
    project, ada, grace, grace_id = team(client)
    ada_id = client.get('/auth/me', headers=ada).json()['id']
    base = f"/projects/{project['id']}"
    soon = (datetime.now(UTC) + timedelta(days=1)).isoformat()
    later = (datetime.now(UTC) + timedelta(days=3)).isoformat()

    booked = client.post(f'{base}/members/{grace_id}/one-on-ones', headers=ada,
                         json={'at': later, 'where': 'Google Meet'})
    own = client.post(f'{base}/members/{ada_id}/one-on-ones', headers=ada, json={'at': soon})
    not_hers = client.post(f'{base}/members/{ada_id}/one-on-ones', headers=grace,
                           json={'at': soon})

    assert booked.status_code == own.status_code == 201
    assert not_hers.status_code == 403
    everyone = client.get(f'{base}/one-on-ones', headers=ada).json()
    assert [m['member_id'] for m in everyone] == [ada_id, grace_id]  # soonest first
    assert [m['where'] for m in client.get(f'{base}/one-on-ones', headers=grace).json()] == [
        'Google Meet'
    ]


def test_a_past_time_is_refused_and_only_the_two_of_them_cancel() -> None:
    client = TestClient(app)
    project, ada, grace, grace_id = team(client)
    base = f"/projects/{project['id']}"
    past = (datetime.now(UTC) - timedelta(days=1)).isoformat()
    naive = (datetime.now(UTC) + timedelta(days=1)).replace(tzinfo=None).isoformat()
    soon = (datetime.now(UTC) + timedelta(days=1)).isoformat()

    assert client.post(f'{base}/members/{grace_id}/one-on-ones', headers=ada,
                       json={'at': past}).status_code == 400
    assert client.post(f'{base}/members/{grace_id}/one-on-ones', headers=ada,
                       json={'at': naive}).status_code == 422
    meeting = client.post(f'{base}/members/{grace_id}/one-on-ones', headers=grace,
                          json={'at': soon}).json()

    assert client.delete(f"{base}/one-on-ones/{meeting['id']}", headers=grace).status_code == 204
    assert client.get(f'{base}/one-on-ones', headers=ada).json() == []


def test_one_on_one_listing_supports_bounded_pages_and_total_count() -> None:
    client = TestClient(app)
    project, ada, grace, grace_id = team(client)
    base = f"/projects/{project['id']}"
    for index in range(5):
        response = client.post(
            f'{base}/members/{grace_id}/one-on-ones',
            headers=ada,
            json={
                'at': (datetime.now(UTC) + timedelta(days=index + 1)).isoformat(),
                'where': f'Room {index}',
            },
        )
        assert response.status_code == 201

    page = client.get(f'{base}/one-on-ones', headers=ada, params={'limit': 2, 'offset': 2})

    assert page.status_code == 200
    assert page.headers['x-total-count'] == '5'
    assert [meeting['where'] for meeting in page.json()] == ['Room 2', 'Room 3']
