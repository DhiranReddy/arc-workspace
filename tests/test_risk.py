"""Stories that have run long, judged by the team's own pace.

A story stuck in progress read the same as one started this morning. Now the
board says when one has run half as long again as its size usually takes this
team, and why.
"""

from datetime import date, timedelta
from uuid import UUID, uuid4

from fastapi.testclient import TestClient

from app.insights import story_risks
from app.main import app
from app.models import Issue, WorkStatus
from app.store import store
from tests.test_review import team
from tests.test_sprint_lifecycle import make_issue, make_sprint

MONDAY = date(2026, 9, 7)


def running(points, started, owner=None) -> Issue:
    return Issue(project_id=uuid4(), title='Payment intents', story_points=points,
                 status=WorkStatus.IN_PROGRESS, started_on=started, assignee_id=owner)


def test_a_story_is_flagged_once_it_runs_half_as_long_again_as_its_size_takes() -> None:
    # 3 points at 6 hours a point, on 8 hours a day: about 3 working days.
    owner = uuid4()
    story = running(3, MONDAY, owner)
    daily = {owner: 8.0}

    four_in = story_risks([story], daily, 6.0, MONDAY + timedelta(days=4))  # Friday
    five_in = story_risks([story], daily, 6.0, MONDAY + timedelta(days=7))  # next Monday

    assert four_in == {}
    assert five_in == {
        story.id: 'In progress 5 working days; '
        'a 3-point story usually takes this team about 3 working days.'
    }


def test_the_owners_hours_are_what_the_pace_is_measured_against() -> None:
    part_timer = uuid4()
    story = running(3, MONDAY, part_timer)

    # On 4 hours a day the same story takes about 5 days, so 5 in is on pace.
    assert story_risks([story], {part_timer: 4.0}, 6.0, MONDAY + timedelta(days=7)) == {}


def test_nothing_is_said_about_what_there_is_nothing_honest_to_say_about() -> None:
    today = MONDAY + timedelta(days=21)
    undated = running(3, None)
    waiting = running(3, MONDAY)
    waiting.status = WorkStatus.TODO
    unestimated = running(0, MONDAY + timedelta(days=14))  # 5 working days in

    assert story_risks([undated, waiting, unestimated], {}, 6.0, today) == {}
    unestimated.started_on = MONDAY
    assert 'no estimate' in story_risks([unestimated], {}, 6.0, today)[unestimated.id]


def test_starting_work_starts_the_clock_and_stopping_it_resets_it() -> None:
    client = TestClient(app)
    project, ada, _, _ = team(client)
    sprint = make_sprint(client, ada, project, 'Sprint 5', '2026-09-14', '2026-10-02')
    issue = make_issue(client, ada, project, sprint, 'Refund webhooks', 3)
    path = f"/projects/{project['id']}/issues/{issue['id']}"

    started = client.patch(path, headers=ada, json={'status': 'in_progress'}).json()
    assert started['started_on'] is not None
    finished = client.patch(path, headers=ada, json={'status': 'done'}).json()
    assert finished['started_on'] == started['started_on']
    reopened = client.patch(path, headers=ada, json={'status': 'todo'}).json()
    assert reopened['started_on'] is None


def test_a_long_running_story_is_marked_on_the_board_and_in_the_summary() -> None:
    client = TestClient(app)
    project, ada, _, _ = team(client)
    sprint = make_sprint(client, ada, project, 'Sprint 5', '2026-09-14', '2026-10-02')
    issue = make_issue(client, ada, project, sprint, 'Payment intents', 3, status='in_progress')
    make_issue(client, ada, project, sprint, 'Fresh', 3, status='in_progress')
    stored = store.get_issue(UUID(issue['id']))
    stored.started_on = stored.started_on - timedelta(days=21)
    store.save_issue(stored)
    base = f"/projects/{project['id']}/sprints/{sprint['id']}"

    board = {row['title']: row['risk'] for row in client.get(f'{base}/issues', headers=ada).json()}
    signals = client.get(f'{base}/summary', headers=ada).json()['signals']

    assert board['Fresh'] is None
    # Three weeks back: 14 or 15 working days, depending on the weekday today.
    assert board['Payment intents'].startswith('In progress 1')
    assert 'working days; a 3-point story' in board['Payment intents']
    flagged = [s['message'] for s in signals if s['code'] == 'at_risk']
    assert [message.split(':')[0] for message in flagged] == ['Payment intents']
