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
            assert stream.headers['cache-control'] == 'no-store'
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


def test_saving_a_private_draft_announces_nothing() -> None:
    base = f'/projects/{uuid4()}'
    for path in (
        f'{base}/issues/{uuid4()}/comment-draft',
        f'{base}/work-entry-draft',
        f'{base}/review-drafts/split/{uuid4()}',
    ):
        assert live.ASKING.search(path), path
    assert not live.ASKING.search(f'{base}/issues/{uuid4()}/comments')
    assert not live.ASKING.search(f'{base}/review-drafts')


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


def test_live_streams_are_also_bounded_per_project_and_server() -> None:
    first_project, second_project = uuid4(), uuid4()
    async def bounded():
        with patch.object(live, 'MAX_STREAMS_PER_USER_PROJECT', 4), \
             patch.object(live, 'MAX_STREAMS_PER_PROJECT', 2), \
             patch.object(live, 'MAX_STREAMS_TOTAL', 2):
            first = live.watch(first_project, uuid4())
            second = live.watch(first_project, uuid4())
            try:
                assert await anext(first) == ': watching\n\n'
                assert await anext(second) == ': watching\n\n'
                with pytest.raises(Exception) as project_limit:
                    live.watch(first_project, uuid4())
                assert project_limit.value.status_code == 429
                with pytest.raises(Exception) as server_limit:
                    live.watch(second_project, uuid4())
                assert server_limit.value.status_code == 429
            finally:
                await first.aclose()
                await second.aclose()

    asyncio.run(bounded())


def test_stream_cleanup_is_safe_after_closed_loop_cleanup_removed_its_watchers():
    project_id, person_id = uuid4(), uuid4()
    async def cleanup():
        stream = live.watch(project_id, person_id)
        assert await anext(stream) == ': watching\n\n'
        # Relay recovery can clear stale in-memory watcher state while a
        # response is closing; its finally block must remain idempotent.
        live._watchers.pop(project_id, None)
        live._watcher_counts.pop((project_id, person_id), None)
        await stream.aclose()

    asyncio.run(cleanup())


def test_delivery_ignores_a_closed_event_loop() -> None:
    project_id = uuid4()
    person_id = uuid4()
    closed = asyncio.new_event_loop()
    closed.close()
    live._loop = closed
    live._watchers[project_id] = {asyncio.Queue(maxsize=1)}
    live._watcher_counts[(project_id, person_id)] = 2

    live._deliver(project_id)

    assert project_id not in live._watchers
    assert (project_id, person_id) not in live._watcher_counts
    live._loop = None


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
            assert live.stop_relay(stop)
    finally:
        MongoClient('mongodb://localhost:27017').drop_database(database)
