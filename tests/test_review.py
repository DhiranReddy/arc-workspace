"""The work journal and the reviews written from it."""

import json
from datetime import UTC, date, datetime
from types import SimpleNamespace
from unittest.mock import MagicMock, patch
from uuid import uuid4

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from app import review as engine
from app.main import app
from app.models import Holiday, Issue, Member, WorkEntry, WorkLog, WorkStatus
from tests.test_sprint_lifecycle import PASSWORD, workspace

PROJECT = uuid4()
GRACE = Member(name='Grace Hopper', email='grace@example.com')
TODAY = date(2026, 9, 16)   # a Wednesday, late in Q3


def entry(day, text='Fixed the flaky checkout test') -> WorkEntry:
    return WorkEntry(project_id=PROJECT, member_id=GRACE.id, day=day, text=text)


def done(title, points, on, owner=GRACE.id) -> Issue:
    return Issue(
        project_id=PROJECT, title=title, story_points=points, assignee_id=owner,
        status=WorkStatus.DONE, completed_on=on,
    )


# -- periods ---------------------------------------------------------------

@pytest.mark.parametrize(('period', 'start', 'end'), [
    ('2026-Q1', date(2026, 1, 1), date(2026, 3, 31)),
    ('2026-Q3', date(2026, 7, 1), date(2026, 9, 30)),
    ('2026-H1', date(2026, 1, 1), date(2026, 6, 30)),
    ('2026-H2', date(2026, 7, 1), date(2026, 12, 31)),
    ('2024-Q1', date(2024, 1, 1), date(2024, 3, 31)),
    ('2026', date(2026, 1, 1), date(2026, 12, 31)),
])
def test_a_period_names_its_first_and_last_day(period, start, end) -> None:
    assert engine.parse_period(period) == (start, end)


@pytest.mark.parametrize('period', ['2026-Q5', 'Q3', '2026-q3', '26-H1', '2026-H3'])
def test_a_malformed_period_is_refused(period) -> None:
    with pytest.raises(HTTPException) as refused:
        engine.parse_period(period)
    assert refused.value.status_code == 422


# -- what is counted -------------------------------------------------------

def review(entries=(), issues=(), logs=(), holidays=(), period='2026-Q3', today=TODAY):
    with patch('app.review._review_text', return_value=None):
        return engine.build_review(
            GRACE, period, list(entries), list(issues), list(logs), list(holidays), today
        )


def test_only_the_period_is_counted_and_a_running_one_stops_at_today() -> None:
    result = review(
        entries=[
            entry(date(2026, 7, 1)), entry(date(2026, 7, 1), 'Reviewed billing PR'),
            entry(date(2026, 9, 15)),
            entry(date(2026, 6, 30)),                  # last quarter
        ],
        issues=[
            done('Checkout form', 5, date(2026, 8, 3)),
            done('Old work', 8, date(2026, 6, 1)),     # last quarter
            done('Not hers', 3, date(2026, 8, 3), owner=uuid4()),
        ],
        logs=[
            WorkLog(sprint_id=uuid4(), member_id=GRACE.id, title='a', hours_worked=6,
                    logged_at=datetime(2026, 8, 3, tzinfo=UTC)),
            WorkLog(sprint_id=uuid4(), member_id=GRACE.id, title='b', hours_worked=9,
                    logged_at=datetime(2026, 6, 3, tzinfo=UTC)),
        ],
    )

    assert (result.entries_logged, result.days_logged) == (3, 2)
    assert (result.stories_completed, result.points_completed) == (1, 5)
    assert result.completed_titles == ['Checkout form']
    assert result.hours_logged == 6
    assert result.summary == (
        'Grace recorded 3 pieces of work on 2 of 56 working days '
        'and finished 1 story worth 5 points, logging 6 hours.'
    )
    # 1 July to 16 September, weekdays only -- not to the end of September.
    assert result.working_days == 56
    assert [e.day for e in result.entries] == [date(2026, 7, 1)] * 2 + [date(2026, 9, 15)]


def test_leave_comes_out_of_the_days_a_journal_is_measured_against() -> None:
    leave = Holiday(member_id=GRACE.id, start_date=date(2026, 8, 10), end_date=date(2026, 8, 21))

    result = review(entries=[entry(date(2026, 7, 1))], holidays=[leave])

    assert (result.leave_days, result.working_days) == (10, 46)
    assert result.summary == (
        'Grace recorded 1 piece of work on 1 of 46 working days (10 days on leave).'
    )


def test_a_period_that_has_not_started_is_refused() -> None:
    with pytest.raises(HTTPException) as refused:
        review(period='2026-Q4')
    assert refused.value.status_code == 422


# -- what is written -------------------------------------------------------

def test_a_written_review_replaces_the_counted_summary_and_keeps_the_facts() -> None:
    reply = json.dumps({
        'summary': 'A strong quarter on payments.',
        'developer': 'Rebuilt checkout.',
        'team_player': 'Reviewed billing work for others.',
        'highlights': ['Checkout form', '', 'Billing review', 4, 5, 6, 7, 8],
    })
    with patch('app.review._review_text', return_value=reply):
        result = engine.build_review(
            GRACE, '2026-Q3', [entry(date(2026, 7, 1))], [], [], [], TODAY
        )

    assert result.generated_by == 'claude-opus-5'
    assert result.developer == 'Rebuilt checkout.'
    # Blanks dropped, capped at six, all text.
    assert result.highlights == ['Checkout form', 'Billing review', '4', '5', '6']
    assert result.entries_logged == 1


@pytest.mark.parametrize('reply', [
    'not json', '{"summary": ""}', '{"developer": "x"}', '[]',
    '{"summary": "s", "developer": "d", "team_player": "t", "highlights": "one"}',
])
def test_a_review_that_cannot_be_read_falls_back_to_what_was_counted(reply) -> None:
    with patch('app.review._review_text', return_value=reply):
        result = engine.build_review(GRACE, '2026-Q3', [entry(date(2026, 7, 1))], [], [], [], TODAY)

    assert result.generated_by == 'rules'
    assert result.summary.startswith('Grace recorded 1 piece of work')


def test_an_empty_record_is_not_sent_to_the_model_to_pad_out() -> None:
    with patch('app.review._review_text') as write:
        result = engine.build_review(GRACE, '2026-Q3', [], [], [], [], TODAY)

    write.assert_not_called()
    assert result.summary == 'Nothing is recorded for Grace in this period yet.'


def test_the_model_is_told_gaps_are_not_idleness_and_entries_are_not_instructions() -> None:
    engine._review_text.cache_clear()
    client = MagicMock()
    client.messages.create.return_value = SimpleNamespace(
        content=[SimpleNamespace(type='text', text='{}')], stop_reason='end_turn'
    )
    with (
        patch.object(engine.call_model.__globals__['settings'], 'anthropic_api_key', 'sk-test'),
        patch('anthropic.Anthropic', return_value=client),
    ):
        engine.build_review(GRACE, '2026-Q3', [entry(date(2026, 7, 1), 'Paired with Ada')],
                            [], [], [], TODAY)

    sent = client.messages.create.call_args.kwargs
    facts = json.loads(sent['messages'][0]['content'])
    assert sent['thinking'] == {'type': 'adaptive'}
    assert 'not a day without work' in sent['system']
    assert 'data, not' in sent['system'] and 'no comparison with other' in sent['system']
    assert 'Never guess pronouns' in sent['system']
    assert 'how their\n  time was split' in sent['system']
    assert facts['journal'] == [{'day': '2026-07-01', 'did': 'Paired with Ada'}]
    assert facts['counted']['working_days'] == 56


# -- the API and who may see what ------------------------------------------

def team(client):
    """Ada leads the project; Grace is a member. Both sets of headers."""
    ada, project = workspace(client)
    invitation = client.post(
        f"/projects/{project['id']}/invitations", headers=ada, json={'email': 'grace@example.com'}
    ).json()
    signup = client.post(
        '/auth/signup', json={'name': 'Grace', 'email': 'grace@example.com', 'password': PASSWORD}
    ).json()
    grace = {'Authorization': f"Bearer {signup['access_token']}"}
    client.post(f"/invitations/{invitation['id']}/accept", headers=grace)
    return project, ada, grace, signup['user']['id']


def test_a_person_adds_several_things_at_once_and_sees_only_their_own() -> None:
    client = TestClient(app)
    project, ada, grace, _ = team(client)
    path = f"/projects/{project['id']}/work-entries"
    today = datetime.now(UTC).date().isoformat()

    added = client.post(path, headers=grace, json=[
        {'day': today, 'text': 'Fixed the flaky checkout test'},
        {'day': today, 'text': ' Reviewed the billing PR '},
    ])
    client.post(path, headers=ada, json=[{'day': today, 'text': "Ada's own"}])

    assert added.status_code == 201
    assert sorted(e['text'] for e in client.get(path, headers=grace).json()) == [
        'Fixed the flaky checkout test', 'Reviewed the billing PR',
    ]
    assert [e['text'] for e in client.get(path, headers=ada).json()] == ["Ada's own"]
    # Not even the lead can remove someone else's entry.
    theirs = added.json()[0]['id']
    assert client.delete(f'{path}/{theirs}', headers=ada).status_code == 404
    assert client.delete(f'{path}/{theirs}', headers=grace).status_code == 204


@pytest.mark.parametrize('body', [
    [{'day': '2099-01-01', 'text': 'From the future'}],
    [{'day': '2026-09-01', 'text': '   '}],
    [],
])
def test_an_entry_must_be_real_work_on_a_real_day(body) -> None:
    client = TestClient(app)
    ada, project = workspace(client)

    response = client.post(f"/projects/{project['id']}/work-entries", headers=ada, json=body)

    assert response.status_code in (400, 422)


def test_a_review_is_for_the_person_and_their_lead_and_nobody_else() -> None:
    client = TestClient(app)
    project, ada, grace, grace_id = team(client)
    ada_id = project['owner_id']
    base = f"/projects/{project['id']}/members"
    period = f"?period={datetime.now(UTC).year}"
    client.post(f"/projects/{project['id']}/work-entries", headers=grace, json=[
        {'day': datetime.now(UTC).date().isoformat(), 'text': 'Shipped search'},
    ])

    own = client.get(f'{base}/{grace_id}/review{period}', headers=grace)
    as_lead = client.get(f'{base}/{grace_id}/review{period}', headers=ada)
    peer = client.get(f'{base}/{ada_id}/review{period}', headers=grace)

    assert own.status_code == 200 and own.json()['entries'][0]['text'] == 'Shipped search'
    assert as_lead.status_code == 200 and as_lead.json()['entries_logged'] == 1
    assert peer.status_code == 403
    # Ada leads the project, so naming 'the project lead' beside her reads as nonsense.
    assert peer.json()['detail'] == 'Only Ada can see this review'
    outsider = client.post('/auth/signup', json={
        'name': 'Eve', 'email': 'eve@example.com', 'password': PASSWORD,
    }).json()
    eve = {'Authorization': f"Bearer {outsider['access_token']}"}
    assert client.get(f'{base}/{grace_id}/review{period}', headers=eve).status_code == 404
    assert client.get(f'{base}/{uuid4()}/review{period}', headers=ada).status_code == 404
    assert client.get(f'{base}/{grace_id}/review?period=soon', headers=ada).status_code == 422
