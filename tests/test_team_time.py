"""Where the team is, when it is away, and what everyone can see happened."""

from datetime import UTC, date, datetime
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient

from app.calculations import holiday_weekdays
from app.dependencies import project_today
from app.main import app
from app.models import Holiday, Project
from app.store import store
from tests.test_review import team
from tests.test_sprint_lifecycle import make_sprint, workspace

ADA = uuid4()


# -- the team's own today --------------------------------------------------

@pytest.mark.parametrize(('zone', 'expected'), [
    ('UTC', date(2026, 9, 16)),
    ('Asia/Kolkata', date(2026, 9, 17)),        # 02:00 on the 17th in India
    ('America/Los_Angeles', date(2026, 9, 16)),
])
def test_today_is_the_date_where_the_team_works(zone, expected) -> None:
    project = Project(name='A', key='ATL', owner_id=ADA, timezone=zone)
    late_evening_utc = datetime(2026, 9, 16, 20, 30, tzinfo=UTC)

    assert project_today(project, late_evening_utc) == expected


def test_a_timezone_must_be_real_and_only_the_lead_can_change_it() -> None:
    client = TestClient(app)
    project, ada, grace, _ = team(client)
    path = f"/projects/{project['id']}"

    assert client.post('/projects', headers=ada, json={
        'name': 'B', 'key': 'BAD', 'timezone': 'Mars/Olympus'
    }).status_code == 422
    assert client.patch(path, headers=grace, json={'timezone': 'Asia/Kolkata'}).status_code == 403
    changed = client.patch(path, headers=ada, json={'timezone': 'Asia/Kolkata'})
    assert changed.status_code == 200 and changed.json()['timezone'] == 'Asia/Kolkata'


# -- leave -----------------------------------------------------------------

def leave(start, end=None, member=ADA, half=False) -> Holiday:
    return Holiday(member_id=member, start_date=start, end_date=end or start, half_day=half)


def test_a_half_day_is_half_and_weekends_are_nothing() -> None:
    days = holiday_weekdays(date(2026, 9, 14), date(2026, 9, 20), [
        leave(date(2026, 9, 15), half=True),
        leave(date(2026, 9, 19), date(2026, 9, 20)),   # Saturday and Sunday
    ], ADA)

    assert days == 0.5


def test_a_public_holiday_inside_your_own_leave_is_not_taken_twice() -> None:
    days = holiday_weekdays(date(2026, 12, 21), date(2026, 12, 31), [
        leave(date(2026, 12, 21), date(2026, 12, 31)),        # 9 weekdays
        leave(date(2026, 12, 25), member=None),               # team holiday, same week
        leave(date(2026, 12, 28), member=ADA, half=True),     # already a full day off
    ], ADA)

    assert days == 9


def test_a_team_holiday_takes_capacity_from_everyone_and_only_on_its_project() -> None:
    client = TestClient(app)
    project, ada, grace, _ = team(client)
    base = f"/projects/{project['id']}"
    sprint = make_sprint(client, ada, project, 'Sprint 5', '2026-09-14', '2026-09-25')

    denied = client.post(f'{base}/holidays', headers=grace, json={
        'member_id': None, 'start_date': '2026-09-17', 'end_date': '2026-09-17',
        'reason': 'Founders day',
    })
    assert denied.status_code == 403
    booked = client.post(f'{base}/holidays', headers=ada, json={
        'member_id': None, 'start_date': '2026-09-17', 'end_date': '2026-09-17',
        'reason': 'Founders day',
    })
    summary = client.get(f"{base}/sprints/{sprint['id']}/summary", headers=ada).json()

    assert booked.status_code == 201
    assert [m['holiday_days'] for m in summary['members']] == [1, 1]
    assert [m['available_hours'] for m in summary['members']] == [72, 72]
    # Someone else's project cannot see or remove it.
    outsider_headers, outsider_project = _outsider(client)
    assert client.delete(
        f"/projects/{outsider_project['id']}/holidays/{booked.json()['id']}",
        headers=outsider_headers,
    ).status_code == 404
    assert client.delete(f"{base}/holidays/{booked.json()['id']}", headers=ada).status_code == 204


def test_legacy_projects_cannot_delete_a_member_holiday_from_another_project() -> None:
    client = TestClient(app)
    project, ada, _, ada_id = team(client)
    current = store.get_project(UUID(project["id"]))
    current.access_policy = 1
    store.save_project(current)
    other = client.post(
        "/projects", headers=ada, json={"name": "Other", "key": "OTH"}
    ).json()
    holiday = store.add_holiday(
        Holiday(
            project_id=other["id"],
            member_id=ada_id,
            start_date=date(2026, 9, 17),
            end_date=date(2026, 9, 17),
            reason="Other project leave",
        )
    )

    response = client.delete(
        f"/projects/{project['id']}/holidays/{holiday.id}", headers=ada
    )

    assert response.status_code == 404
    assert store.get_holiday(holiday.id) is not None


def _outsider(client):
    signup = client.post('/auth/signup', json={
        'name': 'Eve', 'email': 'eve@example.com', 'password': 'correct horse battery staple',
    }).json()
    headers = {'Authorization': f"Bearer {signup['access_token']}"}
    project = client.post('/projects', headers=headers, json={'name': 'E', 'key': 'EVE'}).json()
    return headers, project


def test_a_half_day_cannot_span_several_days() -> None:
    client = TestClient(app)
    ada, project = workspace(client)

    response = client.post(f"/projects/{project['id']}/holidays", headers=ada, json={
        'member_id': project['owner_id'], 'start_date': '2026-09-17',
        'end_date': '2026-09-18', 'half_day': True,
    })

    assert response.status_code == 422


# -- activity --------------------------------------------------------------

def test_what_one_person_does_is_in_everyone_elses_feed() -> None:
    client = TestClient(app)
    project, ada, grace, _ = team(client)
    base = f"/projects/{project['id']}"
    make_sprint(client, ada, project, 'Sprint 5', '2026-09-14', '2026-09-25')

    feed = client.get(f'{base}/activity', headers=grace).json()

    assert [item['message'] for item in feed][:2] == [
        'Ada started Sprint 5', 'Grace joined A',
    ]
    outsider_headers, _ = _outsider(client)
    assert client.get(f'{base}/activity', headers=outsider_headers).status_code == 404


# -- roles -----------------------------------------------------------------

def test_a_lead_manages_the_team_but_only_the_owner_hands_out_roles() -> None:
    client = TestClient(app)
    project, ada, grace, grace_id = team(client)
    base = f"/projects/{project['id']}"
    year = datetime.now(UTC).year

    # A member cannot manage anything, or promote themselves.
    assert client.get(f'{base}/review?period={year}', headers=grace).status_code == 403
    assert client.put(
        f'{base}/members/{grace_id}/role', headers=grace, json={'role': 'lead'}
    ).status_code == 403

    promoted = client.put(f'{base}/members/{grace_id}/role', headers=ada, json={'role': 'lead'})
    assert promoted.json()['lead_ids'] == [grace_id]
    # Delivery leadership does not grant people-management access.
    assert client.get(f'{base}/review?period={year}', headers=grace).status_code == 403
    assert client.get(
        f"{base}/members/{project['owner_id']}/review?period={year}", headers=grace
    ).status_code == 403
    assert client.post(
        f'{base}/invitations', headers=grace, json={'email': 'sam@example.com'}
    ).status_code == 201
    # A lead still cannot hand out roles.
    assert client.put(
        f"{base}/members/{project['owner_id']}/role", headers=grace, json={'role': 'member'}
    ).status_code == 403


def test_handing_over_a_project_keeps_the_old_owner_as_a_lead() -> None:
    client = TestClient(app)
    project, ada, grace, grace_id = team(client)
    base = f"/projects/{project['id']}"

    handed = client.post(
        f'{base}/transfer', headers=ada,
        json={'member_id': grace_id, 'password': 'correct horse battery staple'},
    ).json()

    assert handed['owner_id'] == grace_id
    assert handed['lead_ids'] == [project['owner_id']]
    assert client.post(
        f'{base}/transfer', headers=ada,
        json={'member_id': project['owner_id'], 'password': 'correct horse battery staple'}
    ).status_code == 403


def test_someone_removed_from_the_project_stops_being_a_lead() -> None:
    client = TestClient(app)
    project, ada, grace, grace_id = team(client)
    base = f"/projects/{project['id']}"
    client.put(f'{base}/members/{grace_id}/role', headers=ada, json={'role': 'lead'})

    client.delete(f'{base}/members/{grace_id}', headers=ada)

    assert client.get('/projects', headers=ada).json()[0]['lead_ids'] == []


# -- what the fixes above are for ------------------------------------------

def test_two_stories_made_at_once_get_two_numbers() -> None:
    from app.store import store

    project = uuid4()

    numbers = [store.next_issue_number(project) for _ in range(3)]

    assert numbers == [1, 2, 3]


def test_someone_who_leaves_still_counts_in_the_sprint_they_worked_on() -> None:
    client = TestClient(app)
    project, ada, grace, grace_id = team(client)
    base = f"/projects/{project['id']}"
    sprint = make_sprint(client, ada, project, 'Sprint 5', '2026-09-14', '2026-09-25')
    story = client.post(f'{base}/issues', headers=ada, json={
        'sprint_id': sprint['id'], 'title': 'Shipped', 'story_points': 5, 'assignee_id': grace_id,
    }).json()
    client.patch(f"{base}/issues/{story['id']}", headers=grace, json={'status': 'done'})
    client.post(f'{base}/work-logs', headers=ada, json={
        'sprint_id': sprint['id'], 'member_id': grace_id, 'title': 'Shipped', 'hours_worked': 12,
    })

    client.delete(f'{base}/members/{grace_id}', headers=ada)
    summary = client.get(f"{base}/sprints/{sprint['id']}/summary", headers=ada).json()
    gone = [row for row in summary['members'] if row['former']]

    assert [(row['member_name'], row['hours_worked'], row['story_points_completed'])
            for row in gone] == [('Grace', 12, 5)]
    # No capacity to measure them against, so they are not read as idle.
    assert gone[0]['available_hours'] == 0 and gone[0]['utilization_percent'] == 0
    assert summary['total_hours_worked'] == 12


def test_holiday_listing_supports_bounded_pages_and_total_count() -> None:
    client = TestClient(app)
    project, ada, _, _ = team(client)
    base = f"/projects/{project['id']}"
    for index in range(5):
        response = client.post(
            f'{base}/holidays',
            headers=ada,
            json={
                'member_id': None,
                'start_date': f'2026-09-{17 + index:02d}',
                'end_date': f'2026-09-{17 + index:02d}',
                'reason': f'Holiday {index}',
            },
        )
        assert response.status_code == 201

    page = client.get(f'{base}/holidays', headers=ada, params={'limit': 2, 'offset': 2})

    assert page.status_code == 200
    assert page.headers['x-total-count'] == '5'
    assert [holiday['reason'] for holiday in page.json()] == ['Holiday 2', 'Holiday 3']


def test_project_timezones_validate_without_a_system_timezone_database(tmp_path):
    """Slim container images ship no IANA database, or omit legacy aliases that
    browsers still report. The bundled tzdata package must cover both, or every
    stored project in such a zone fails to load."""
    import subprocess
    import sys

    check = (
        "from app.models import ProjectCreate\n"
        "for zone in ('Asia/Calcutta', 'Asia/Kolkata', 'America/New_York'):\n"
        "    ProjectCreate(name='Atlas', key='ATL', timezone=zone)\n"
    )
    result = subprocess.run(
        [sys.executable, "-c", check],
        env={"PYTHONTZPATH": str(tmp_path), "AUTH_SECRET": "x" * 48, "PATH": ""},
        capture_output=True,
        text=True,
    )
    assert result.returncode == 0, result.stderr[-500:]
