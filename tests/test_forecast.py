"""Forecasting, and the cases where the honest answer is "not enough to say"."""

from datetime import date, datetime
from uuid import uuid4

from app.forecast import build_forecast, sprint_velocity
from app.models import Confidence, Issue, Sprint, WorkStatus

PROJECT = uuid4()
TODAY = date(2026, 9, 21)


def sprint(name, start, closed=True) -> Sprint:
    return Sprint(
        project_id=PROJECT,
        name=name,
        start_date=start,
        end_date=start,
        committed_story_points=20,
        closed_at=datetime(2026, 9, 1) if closed else None,
    )


def story(points, sprint_id=None, done=False) -> Issue:
    return Issue(
        project_id=PROJECT,
        sprint_id=sprint_id,
        title='s',
        story_points=points,
        status=WorkStatus.DONE if done else WorkStatus.TODO,
    )


def history(*deliveries):
    """Finished sprints, each having delivered the given number of points."""
    sprints, issues = [], []
    for index, delivered in enumerate(deliveries):
        run = sprint(f'S{index}', date(2026, 7, 6 + index))
        sprints.append(run)
        if delivered:
            issues.append(story(delivered, run.id, done=True))
    return sprints, issues


# --- refusing to answer --------------------------------------------------

def test_a_team_with_no_history_is_told_so_rather_than_given_a_number() -> None:
    result = build_forecast([], [story(5), story(8)], TODAY)

    assert result.confidence is Confidence.NONE
    assert result.sprints_if_typical is None
    assert result.finish_if_typical is None
    assert 'No finished sprints yet.' in result.caveats


def test_sprints_that_delivered_nothing_do_not_produce_an_infinite_forecast() -> None:
    sprints, issues = history(0, 0)
    result = build_forecast(sprints, [*issues, story(13)], TODAY)

    assert result.confidence is Confidence.NONE
    assert result.sprints_if_typical is None
    assert 'No sprint has delivered anything yet.' in result.caveats


def test_one_sprint_answers_but_says_the_sample_is_thin() -> None:
    sprints, issues = history(20)
    result = build_forecast(sprints, [*issues, story(40)], TODAY)

    assert result.confidence is Confidence.LOW
    assert result.sprints_if_typical == 2.0
    assert 'Only 1 finished sprint to go on.' in result.caveats


# --- unestimated work ----------------------------------------------------

def test_a_story_with_no_estimate_is_counted_as_unknown_not_as_zero() -> None:
    """Averaging a zero in would quietly shorten the forecast."""
    sprints, issues = history(20, 20, 20)
    result = build_forecast(sprints, [*issues, story(10), story(0), story(0)], TODAY)

    assert result.backlog_points == 10
    assert result.unestimated == 2
    assert any('no estimate' in caveat for caveat in result.caveats)


def test_the_unestimated_caveat_reads_as_english() -> None:
    """The plural belongs to the set, the verb to the count of unknowns.

    Sizes chosen to stay under the "mostly unmeasured" threshold, which appends
    its own clause.
    """
    sprints, issues = history(20, 20, 20)

    one = build_forecast(sprints, [*issues, *[story(5)] * 4, story(0)], TODAY)
    assert '1 of 5 outstanding stories has no estimate.' in one.caveats

    many = build_forecast(sprints, [*issues, *[story(5)] * 8, story(0), story(0)], TODAY)
    assert '2 of 10 outstanding stories have no estimate.' in many.caveats

    only = build_forecast(sprints, [*issues, story(0)], TODAY)
    assert any('1 of 1 outstanding story has no estimate' in c for c in only.caveats)


def test_a_mostly_unestimated_backlog_lowers_the_confidence() -> None:
    sprints, issues = history(20, 20, 20)
    mostly_unknown = [story(5), story(0), story(0), story(0)]
    result = build_forecast(sprints, [*issues, *mostly_unknown], TODAY)

    assert result.confidence is Confidence.LOW
    assert any('most of the work is unmeasured' in caveat for caveat in result.caveats)


# --- the forecast itself -------------------------------------------------

def test_the_range_runs_from_the_slowest_sprint_to_the_fastest() -> None:
    sprints, issues = history(10, 20, 30)
    result = build_forecast(sprints, [*issues, story(60)], TODAY)

    assert result.slowest == 10
    assert result.fastest == 30
    assert result.average_velocity == 20.0
    # Delivering slowly takes longer, so the slow figure is the larger one.
    assert result.sprints_if_slow == 6.0
    assert result.sprints_if_typical == 3.0
    assert result.sprints_if_fast == 2.0
    assert result.sprints_if_slow > result.sprints_if_fast
    assert result.confidence is Confidence.FAIR


def test_a_steady_team_gets_a_date() -> None:
    sprints, issues = history(20, 20, 20)
    result = build_forecast(sprints, [*issues, story(40)], TODAY, horizon_days=14)

    assert result.sprints_if_typical == 2.0
    assert result.finish_if_typical == date(2026, 10, 19)   # two fortnights on


def test_only_outstanding_work_counts_toward_the_backlog() -> None:
    sprints, issues = history(20, 20, 20)
    open_sprint = sprint('current', date(2026, 9, 7), closed=False)
    result = build_forecast(
        [*sprints, open_sprint],
        [*issues, story(8, open_sprint.id), story(5, open_sprint.id, done=True), story(3)],
        TODAY,
    )

    # The finished story is excluded; the open sprint's work and the backlog count.
    assert result.backlog_points == 11


def test_velocity_is_measured_per_sprint() -> None:
    run = sprint('S1', date(2026, 7, 6))
    issues = [story(5, run.id, done=True), story(8, run.id, done=True), story(3, run.id)]
    assert sprint_velocity(run, issues) == 13


def test_the_endpoint_uses_the_teams_own_sprint_length() -> None:
    """A three week team should not be told a fortnightly date."""
    from fastapi.testclient import TestClient

    from app.main import app

    client = TestClient(app)
    signup = client.post(
        '/auth/signup',
        json={'name': 'Ada', 'email': 'ada@example.com', 'password': 'correct horse staple'},
    ).json()
    headers = {'Authorization': f"Bearer {signup['access_token']}"}
    project = client.post('/projects', headers=headers, json={'name': 'A', 'key': 'ATL'}).json()

    # Three sprints of three weeks each, delivering 20 points apiece.
    for index, start in enumerate(['2026-06-01', '2026-06-22', '2026-07-13']):
        end = {'2026-06-01': '2026-06-19', '2026-06-22': '2026-07-10', '2026-07-13': '2026-07-31'}
        run = client.post(
            f"/projects/{project['id']}/sprints",
            headers=headers,
            json={
                'name': f'S{index}',
                'start_date': start,
                'end_date': end[start],
                'committed_story_points': 20,
            },
        ).json()
        issue = client.post(
            f"/projects/{project['id']}/issues",
            headers=headers,
            json={'sprint_id': run['id'], 'title': 'done', 'story_points': 20},
        ).json()
        client.patch(
            f"/projects/{project['id']}/issues/{issue['id']}", headers=headers,
            json={'status': 'done'},
        )
        client.post(
            f"/projects/{project['id']}/sprints/{run['id']}/close", headers=headers, json={}
        )

    client.post(
        f"/projects/{project['id']}/issues",
        headers=headers,
        json={'title': 'Still to do', 'story_points': 40},
    )

    forecast = client.get(f"/projects/{project['id']}/forecast", headers=headers).json()
    assert forecast['confidence'] == 'fair'
    assert forecast['sprints_if_typical'] == 2.0
    assert forecast['backlog_points'] == 40
    # Two sprints of 21 days, not two of 14.
    assert forecast['finish_if_typical'] is not None
