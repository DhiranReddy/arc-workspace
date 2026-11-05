"""Booking one-to-ones: a lead books anyone's, everyone their own."""

from datetime import UTC, datetime, timedelta
from uuid import UUID

from fastapi.testclient import TestClient

from app.main import app
from app.store import store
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


def test_booking_rechecks_live_token_inside_its_transaction(monkeypatch):
    client = TestClient(app)
    project, ada, _, grace_id = team(client)
    actor_id = UUID(project['owner_id'])
    original_atomic = store.atomic
    revoked = False

    def revoke_then_run(callback):
        nonlocal revoked
        if not revoked:
            revoked = True
            current = store.get_user(actor_id)
            current['token_version'] = str(int(current.get('token_version', '1')) + 1)
            store.add_user(current)
        return original_atomic(callback)

    monkeypatch.setattr(store, 'atomic', revoke_then_run)
    response = client.post(
        f"/projects/{project['id']}/members/{grace_id}/one-on-ones",
        headers=ada,
        json={'at': (datetime.now(UTC) + timedelta(days=1)).isoformat()},
    )

    assert response.status_code == 401
    assert store.get_project_one_on_ones(UUID(project['id'])) == []


def test_cancellation_rechecks_live_membership_inside_its_transaction(monkeypatch):
    client = TestClient(app)
    project, ada, _, grace_id = team(client)
    base = f"/projects/{project['id']}"
    booked = client.post(
        f"{base}/members/{grace_id}/one-on-ones",
        headers=ada,
        json={'at': (datetime.now(UTC) + timedelta(days=1)).isoformat()},
    ).json()
    actor_id = UUID(project['owner_id'])
    original_atomic = store.atomic
    revoked = False

    def revoke_then_run(callback):
        nonlocal revoked
        if not revoked:
            revoked = True
            current = store.get_project(UUID(project['id']))
            current.member_ids.remove(actor_id)
            store.save_project(current)
        return original_atomic(callback)

    monkeypatch.setattr(store, 'atomic', revoke_then_run)
    response = client.delete(f"{base}/one-on-ones/{booked['id']}", headers=ada)

    assert response.status_code == 404
    assert store.get_one_on_one(UUID(booked['id'])) is not None
