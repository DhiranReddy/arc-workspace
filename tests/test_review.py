"""The work journal and the reviews written from it."""

import json
from datetime import UTC, date, datetime
from types import SimpleNamespace
from unittest.mock import MagicMock, patch
from uuid import UUID, uuid4

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from app import model
from app import review as engine
from app.main import app
from app.models import Goal, Holiday, Issue, Member, WorkEntry, WorkLog, WorkStatus
from app.store import store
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
        patch.object(model.settings, 'anthropic_api_key', 'sk-test'),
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
    assert peer.json()['detail'] == 'Only Ada and their assigned manager can see this review'
    outsider = client.post('/auth/signup', json={
        'name': 'Eve', 'email': 'eve@example.com', 'password': PASSWORD,
    }).json()
    eve = {'Authorization': f"Bearer {outsider['access_token']}"}
    assert client.get(f'{base}/{grace_id}/review{period}', headers=eve).status_code == 404
    assert client.get(f'{base}/{uuid4()}/review{period}', headers=ada).status_code == 404
    assert client.get(f'{base}/{grace_id}/review?period=soon', headers=ada).status_code == 422


# -- the team --------------------------------------------------------------

def test_a_team_review_counts_everyone_and_every_sprint_that_ended() -> None:
    from app.models import Sprint

    ada = Member(name='Ada Lovelace', email='ada@example.com')
    ended = Sprint(project_id=PROJECT, name='Sprint 5', start_date=date(2026, 8, 31),
                   end_date=date(2026, 9, 11), committed_story_points=13)
    running = Sprint(project_id=PROJECT, name='Sprint 6', start_date=date(2026, 9, 14),
                     end_date=date(2026, 9, 25), committed_story_points=10)
    issues = [done('Checkout form', 5, date(2026, 9, 10)),
              done('Search', 3, date(2026, 9, 10), owner=ada.id)]
    for issue in issues:
        issue.sprint_id = ended.id
    with patch('app.review._review_text', return_value=None):
        result = engine.build_team_review(
            '2026-Q3', [GRACE, ada],
            [entry(date(2026, 7, 1)), entry(date(2026, 7, 2), 'Paired on search')],
            issues, [], [], [ended, running], TODAY,
        )

    assert [(p.member_name, p.entries_logged, p.points_completed) for p in result.people] == [
        ('Grace Hopper', 2, 5), ('Ada Lovelace', 0, 3),
    ]
    # Sprint 6 has not ended, so it is not judged yet.
    assert [(s.name, s.committed, s.delivered) for s in result.sprints] == [('Sprint 5', 13, 8)]
    assert result.summary == (
        'The team finished 2 stories worth 8 points and wrote down 2 pieces of work; '
        '1 sprint ended, delivering 8 of 13 committed points.'
    )


def test_the_team_prompt_forbids_ranking_the_people_in_it() -> None:
    reply = json.dumps({'summary': 'S', 'delivery': 'D', 'collaboration': 'C', 'highlights': []})
    with patch('app.review._review_text', return_value=reply) as write:
        result = engine.build_team_review(
            '2026-Q3', [GRACE], [entry(date(2026, 7, 1))], [], [], [], [], TODAY
        )

    system, facts = write.call_args.args
    assert 'Never rank, score or compare the people' in system
    assert json.loads(facts)['journal'] == [
        {'who': 'Grace Hopper', 'day': '2026-07-01', 'did': 'Fixed the flaky checkout test'}
    ]
    assert (result.delivery, result.collaboration, result.generated_by) == (
        'D', 'C', 'claude-opus-5'
    )


def test_only_the_lead_can_open_the_team_review() -> None:
    client = TestClient(app)
    project, ada, grace, _ = team(client)
    path = f"/projects/{project['id']}/review?period={datetime.now(UTC).year}"

    assert client.get(path, headers=ada).status_code == 200
    assert client.get(path, headers=grace).status_code == 403


def test_manager_team_review_prompt_contains_only_assigned_reports() -> None:
    client = TestClient(app)
    project, ada, grace, grace_id = team(client)
    owner_id = project['owner_id']
    current = store.get_project(UUID(project['id']))
    current.access_policy = 2
    current.manager_ids = [UUID(owner_id)]
    current.reporting_lines = {grace_id: UUID(owner_id)}
    store.save_project(current)
    today = datetime.now(UTC).date().isoformat()
    client.post(
        f"/projects/{project['id']}/work-entries",
        headers=grace,
        json=[{'day': today, 'text': 'REPORT_WORK_SENTINEL'}],
    )
    client.post(
        f"/projects/{project['id']}/work-entries",
        headers=ada,
        json=[{'day': today, 'text': 'UNASSIGNED_MANAGER_PRIVATE_SENTINEL'}],
    )
    captured = {}

    def inspect_prompt(_system, facts_json):
        captured['facts'] = json.loads(facts_json)
        return json.dumps({'summary': 'Summary', 'delivery': 'Delivery',
                           'collaboration': 'Collaboration', 'highlights': []})

    with patch('app.review._review_text', side_effect=inspect_prompt):
        response = client.get(
            f"/projects/{project['id']}/review?period={datetime.now(UTC).year}",
            headers=ada,
        )

    assert response.status_code == 200
    prompt = json.dumps(captured['facts'])
    assert 'REPORT_WORK_SENTINEL' in prompt
    assert 'UNASSIGNED_MANAGER_PRIVATE_SENTINEL' not in prompt
    assert [person['name'] for person in captured['facts']['people']] == ['Grace']


def test_manager_team_review_is_withheld_if_one_report_is_revoked_mid_generation() -> None:
    client = TestClient(app)
    project, ada, grace, grace_id = team(client)
    owner_id = UUID(project['owner_id'])
    invitation = client.post(
        f"/projects/{project['id']}/invitations",
        headers=ada,
        json={'email': 'bob@example.com'},
    ).json()
    signup = client.post(
        '/auth/signup',
        json={'name': 'Bob', 'email': 'bob@example.com', 'password': PASSWORD},
    ).json()
    bob = {'Authorization': f"Bearer {signup['access_token']}"}
    client.post(f"/invitations/{invitation['id']}/accept", headers=bob)
    current = store.get_project(UUID(project['id']))
    current.access_policy = 2
    current.manager_ids = [owner_id]
    current.reporting_lines = {grace_id: owner_id, signup['user']['id']: owner_id}
    store.save_project(current)
    today = datetime.now(UTC).date().isoformat()
    for headers, text in ((grace, 'Grace report'), (bob, 'Bob report')):
        client.post(
            f"/projects/{project['id']}/work-entries",
            headers=headers,
            json=[{'day': today, 'text': text}],
        )

    build = engine.build_team_review

    def revoke_one_report(*args):
        result = build(*args)
        latest = store.get_project(UUID(project['id']))
        latest.reporting_lines.pop(grace_id)
        store.save_project(latest)
        return result

    with patch('app.routers.memory.build_team_review', side_effect=revoke_one_report):
        response = client.get(
            f"/projects/{project['id']}/review?period={datetime.now(UTC).year}",
            headers=ada,
        )

    assert response.status_code == 403
    assert response.json()['detail'] == 'Report access changed while the review was generated'


# -- the standup -----------------------------------------------------------

def test_shared_journal_lines_reach_the_standup_and_private_ones_do_not() -> None:
    from app.models import Sprint
    from app.standup import build_standup

    sprint = Sprint(project_id=PROJECT, name='Sprint 6', start_date=date(2026, 9, 14),
                    end_date=date(2026, 9, 25), committed_story_points=10)
    journal = [
        entry(date(2026, 9, 15), 'Reviewed the billing PR'),
        WorkEntry(project_id=PROJECT, member_id=GRACE.id, day=date(2026, 9, 15),
                  text='Interviewed at another company', shared=False),
        entry(date(2026, 9, 11), 'Before the last standup'),
    ]

    report = build_standup(sprint, [GRACE], [], [], [], date(2026, 9, 16), journal=journal)

    [grace] = report.people
    assert grace.noted == ['Reviewed the billing PR']
    # Wrote something down, so not flagged as quiet despite nothing on the board.
    assert grace.quiet is False


def test_an_entry_is_shared_unless_its_writer_says_otherwise() -> None:
    client = TestClient(app)
    ada, project = workspace(client)
    path = f"/projects/{project['id']}/work-entries"
    today = datetime.now(UTC).date().isoformat()

    client.post(path, headers=ada, json=[
        {'day': today, 'text': 'Shared by default'},
        {'day': today, 'text': 'Kept to myself', 'shared': False},
    ])

    assert {e['text']: e['shared'] for e in client.get(path, headers=ada).json()} == {
        'Shared by default': True, 'Kept to myself': False,
    }


# -- goals and saved reviews -----------------------------------------------

def goal(period, text='Ship refunds') -> Goal:
    return Goal(project_id=PROJECT, member_id=GRACE.id, created_by=GRACE.id,
                period=period, text=text)


def test_a_quarters_goals_belong_to_its_half_and_year_but_not_other_quarters() -> None:
    goals = [goal('2026-Q3', 'Q3 goal'), goal('2026-Q2', 'Q2 goal'), goal('2026', 'Year goal')]

    def texts(period):
        with patch('app.review._review_text', return_value=None):
            return [g.text for g in engine.build_review(
                GRACE, period, [], [], [], [], TODAY, goals).goals]

    assert texts('2026-Q3') == ['Q3 goal', 'Year goal']
    assert texts('2026-H2') == ['Q3 goal', 'Year goal']
    assert texts('2026') == ['Q3 goal', 'Q2 goal', 'Year goal']


def test_the_model_is_asked_about_goals_and_its_answer_kept_only_when_there_are_some() -> None:
    reply = json.dumps({'summary': 'S', 'against_goals': 'Refunds shipped on 5 Aug.'})
    with patch('app.review._review_text', return_value=reply) as write:
        with_goal = engine.build_review(
            GRACE, '2026-Q3', [entry(date(2026, 8, 5))], [], [], [], TODAY, [goal('2026-Q3')]
        )
        without = engine.build_review(
            GRACE, '2026-Q3', [entry(date(2026, 8, 5))], [], [], [], TODAY
        )

    assert json.loads(write.call_args_list[0].args[1])['goals'] == ['Ship refunds']
    assert 'Never call a goal met or missed' in write.call_args_list[0].args[0]
    assert with_goal.against_goals == 'Refunds shipped on 5 Aug.'
    assert without.against_goals == ''
    # A model that leaves the developer section out does not cost the review.
    assert with_goal.generated_by == 'claude-opus-5' and with_goal.developer == ''


def test_goals_are_set_by_the_person_or_a_lead_and_nobody_else() -> None:
    client = TestClient(app)
    project, ada, grace, grace_id = team(client)
    ada_id = project['owner_id']
    base = f"/projects/{project['id']}/members"

    mine = client.post(f'{base}/{grace_id}/goals', headers=grace,
                       json={'period': '2026-Q4', 'text': 'Own the billing service'})
    set_by_lead = client.post(f'{base}/{grace_id}/goals', headers=ada,
                              json={'period': '2026-Q4', 'text': 'Mentor Sam'})
    on_a_peer = client.post(f'{base}/{ada_id}/goals', headers=grace,
                            json={'period': '2026-Q4', 'text': 'x'})

    assert (mine.status_code, set_by_lead.status_code, on_a_peer.status_code) == (201, 201, 403)
    assert [g['text'] for g in client.get(f'{base}/{grace_id}/goals', headers=grace).json()] == [
        'Own the billing service', 'Mentor Sam',
    ]
    assert client.post(f'{base}/{grace_id}/goals', headers=grace,
                       json={'period': 'soon', 'text': 'x'}).status_code == 422


def test_a_saved_review_keeps_its_numbers_and_each_side_writes_only_its_own_part() -> None:
    client = TestClient(app)
    project, ada, grace, grace_id = team(client)
    year = datetime.now(UTC).year
    reviews = f"/projects/{project['id']}/members/{grace_id}/reviews"
    journal = f"/projects/{project['id']}/work-entries"
    today = datetime.now(UTC).date().isoformat()
    client.post(journal, headers=grace, json=[{'day': today, 'text': 'Shipped search'}])

    assert client.patch(f'{reviews}/{year}', headers=grace,
                        json={'self_review': 'too soon'}).status_code == 404
    saved = client.post(f'{reviews}/{year}', headers=ada).json()
    client.post(journal, headers=grace, json=[{'day': today, 'text': 'Written after'}])

    assert client.patch(f'{reviews}/{year}', headers=grace,
                        json={'self_review': 'A good year'}).status_code == 200
    assert client.patch(f'{reviews}/{year}', headers=ada,
                        json={'lead_comment': 'Agreed'}).status_code == 200
    # Manager feedback stays private until it is explicitly published.
    assert client.get(reviews, headers=grace).json()[0]['lead_comment'] == ''
    assert client.post(f'{reviews}/{year}/publish', headers=ada).status_code == 200
    assert client.patch(f'{reviews}/{year}', headers=ada,
                        json={'self_review': 'Words in her mouth'}).status_code == 403
    assert client.patch(f'{reviews}/{year}', headers=grace,
                        json={'lead_comment': 'Praise myself'}).status_code == 403

    [kept] = client.get(reviews, headers=grace).json()
    assert kept['review']['entries_logged'] == saved['review']['entries_logged'] == 1
    assert (kept['self_review'], kept['lead_comment']) == ('A good year', 'Agreed')
    # Saving again takes the new numbers and keeps what was written.
    again = client.post(f'{reviews}/{year}', headers=grace).json()
    assert again['review']['entries_logged'] == 2
    assert (again['self_review'], again['lead_comment']) == ('A good year', 'Agreed')
    assert len(client.get(reviews, headers=ada).json()) == 1


def test_a_lead_does_not_write_the_leads_comment_on_their_own_review() -> None:
    client = TestClient(app)
    project, ada, grace, _ = team(client)
    base = f"/projects/{project['id']}/members/{project['owner_id']}"
    reviews = f"{base}/reviews/{datetime.now(UTC).year}"
    client.post(reviews, headers=ada)

    response = client.patch(reviews, headers=ada, json={'lead_comment': 'Great job, me'})
    assert response.status_code == 403


def test_publishing_review_rechecks_live_manager_identity_inside_transaction(monkeypatch):
    client = TestClient(app)
    project, ada, grace, grace_id = team(client)
    year = datetime.now(UTC).year
    reviews = f"/projects/{project['id']}/members/{grace_id}/reviews/{year}"
    assert client.post(reviews, headers=ada).status_code == 200
    assert (
        client.patch(reviews, headers=ada, json={"lead_comment": "Private draft"}).status_code
        == 200
    )
    original_atomic = store.atomic
    revoked = False

    def revoke_then_run(callback):
        nonlocal revoked
        if not revoked:
            revoked = True
            current = store.get_user(UUID(project["owner_id"]))
            current["token_version"] = str(int(current.get("token_version", "1")) + 1)
            store.add_user(current)
        return original_atomic(callback)

    monkeypatch.setattr(store, "atomic", revoke_then_run)
    response = client.post(f"{reviews}/publish", headers=ada)

    assert response.status_code == 401
    [saved] = store.get_saved_reviews(UUID(project["id"]), UUID(grace_id))
    assert saved.manager_draft == "Private draft"
    assert saved.lead_comment == ""
