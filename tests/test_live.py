"""Pages watching a project hear when it changes -- and only then.

A teammate's change reached nobody else until they changed something
themselves. The stream says "changed" and nothing more, so what each page then
reads is still only what it may see.
"""

import asyncio
import threading
import time
from unittest.mock import patch
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from app import live
from app.main import app
from tests.test_review import team


def heard(client, headers, base, meanwhile, seconds=1.5) -> list[str]:
    """What a watcher receives while `meanwhile` runs on another connection.

    The test client does not stream: it runs a response to its end before
    returning any of it. So the change is set off first, on a delay, to land
    while the stream is open.
    """
    events = []
    with patch.object(live, 'STREAM_SECONDS', seconds):
        worker = threading.Thread(target=lambda: (time.sleep(0.4), meanwhile()))
        worker.start()
        with client.stream('GET', f'{base}/events', headers=headers) as stream:
            assert stream.headers['content-type'].startswith('text/event-stream')
            events = [line for line in stream.iter_lines() if line.startswith('data:')]
        worker.join()
    return events


def test_a_change_made_by_a_teammate_reaches_a_watching_page() -> None:
    client = TestClient(app)
    project, ada, grace, _ = team(client)
    base = f"/projects/{project['id']}"
    other = TestClient(app)

    def add_story():
        other.post(f'{base}/issues', headers=grace, json={'title': 'New'})

    events = heard(client, ada, base, add_story)

    assert events == ['data: changed']


def test_reading_asking_the_model_or_a_refused_change_announce_nothing() -> None:
    client = TestClient(app)
    project, ada, grace, _ = team(client)
    base = f"/projects/{project['id']}"
    other = TestClient(app)

    def quiet():
        other.get(f'{base}/backlog', headers=grace)
        with patch('app.model.ask', return_value='Nothing to report.'):
            other.post(f'{base}/assistant', headers=grace, json={'question': 'Anything?'})
        with patch('app.model.stream', return_value=iter(['Nothing.'])):
            other.post(f'{base}/assistant/stream', headers=grace, json={'question': 'Any?'})
        other.post(f'{base}/issues', headers=grace, json={'title': ''})  # 422

    assert heard(client, ada, base, quiet) == []


def test_a_change_in_another_project_is_not_this_ones_news() -> None:
    client = TestClient(app)
    project, ada, _, _ = team(client)
    mine = f"/projects/{project['id']}"
    elsewhere = client.post('/projects', headers=ada, json={'name': 'B', 'key': 'BEE'}).json()
    other = TestClient(app)

    events = heard(
        client, ada, mine,
        lambda: other.post(f"/projects/{elsewhere['id']}/issues", headers=ada, json={'title': 'x'}),
    )

    assert events == []


def test_only_the_team_may_watch() -> None:
    client = TestClient(app)
    project, *_ = team(client)
    outsider = client.post('/auth/signup', json={
        'name': 'Eve', 'email': 'eve@elsewhere.com', 'password': 'correct horse battery',
    }).json()
    eve = {'Authorization': f"Bearer {outsider['access_token']}"}

    assert client.get(f"/projects/{project['id']}/events", headers=eve).status_code == 404


def test_live_streams_are_limited_per_person_and_bursts_are_coalesced() -> None:
    project_id, person = uuid4(), uuid4()
    async def burst():
        with patch.object(live, 'MAX_STREAMS_PER_USER_PROJECT', 2):
            first = live.watch(project_id, person)
            second = live.watch(project_id, person)
            try:
                assert await anext(first) == ': watching\n\n'
                assert await anext(second) == ': watching\n\n'
                with pytest.raises(Exception) as blocked:
                    live.watch(project_id, person)
                assert blocked.value.status_code == 429
                live._deliver(project_id)
                live._deliver(project_id)
                assert await anext(first) == 'data: changed\n\n'
                assert all(queue.qsize() <= 1 for queue in live._watchers[project_id])
            finally:
                await first.aclose()
                await second.aclose()

    asyncio.run(burst())


def test_a_change_made_in_one_process_reaches_pages_watching_another() -> None:
    """Two workers, one MongoDB: what one announces, the other's pages hear.

    Needs a real MongoDB on localhost -- a tailable cursor is not something a
    stand-in can do -- so it is skipped where there is none.
    """
    import os
    import subprocess
    import sys
    from uuid import uuid4

    import pytest
    from pymongo import MongoClient

    try:
        MongoClient('mongodb://localhost:27017', serverSelectionTimeoutMS=300).admin.command('ping')
    except Exception:
        pytest.skip('no MongoDB on localhost')
    database = f'aas_live_{uuid4().hex[:8]}'
    project_id = uuid4()
    other_worker = (
        'import time; from uuid import UUID; from pymongo import MongoClient; '
        'from app import live; '
        f"live.relay_through(MongoClient('mongodb://localhost:27017')['{database}']); "
        f"time.sleep(0.5); live.publish(UUID('{project_id}'))"
    )
    try:
        with patch.object(live, '_changes', None):
            stop = live.relay_through(MongoClient('mongodb://localhost:27017')[database])

            async def watch():
                heard = []
                stream = live.watch(project_id)
                await anext(stream)  # ": watching"
                subprocess.Popen([sys.executable, '-c', other_worker], env=os.environ)
                heard.append(await asyncio.wait_for(anext(stream), timeout=10))
                await stream.aclose()
                return heard

            assert asyncio.run(watch()) == ['data: changed\n\n']
            stop.set()
            time.sleep(1.2)  # its last wait on the server runs out
    finally:
        MongoClient('mongodb://localhost:27017').drop_database(database)
