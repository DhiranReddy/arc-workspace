"""Exercise graceful shutdown through a real local Uvicorn HTTP listener."""

import asyncio
import os
import signal
import socket
import subprocess
import sys
import threading
import time

import httpx
import uvicorn
from fastapi.testclient import TestClient

from app import live
from app.main import app
from app.store import store
from tests.test_sprint_lifecycle import workspace


def _port() -> int:
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        return listener.getsockname()[1]


async def _start(port: int) -> tuple[uvicorn.Server, asyncio.Task]:
    server = uvicorn.Server(
        uvicorn.Config(
            app,
            host="127.0.0.1",
            port=port,
            lifespan="on",
            log_level="error",
            timeout_graceful_shutdown=5,
        )
    )
    task = asyncio.create_task(server.serve())
    for _ in range(200):
        if server.started:
            return server, task
        if task.done():
            task.result()
        await asyncio.sleep(0.01)
    raise AssertionError("Uvicorn did not start")


def test_uvicorn_drains_inflight_write_closes_sse_and_restarts(monkeypatch):
    asyncio.run(_exercise_shutdown(monkeypatch))


async def _exercise_shutdown(monkeypatch):
    with TestClient(app) as client:
        headers, project = workspace(client)

    entered = threading.Event()
    release = threading.Event()
    original_add = store.add_project

    def delayed_add(item):
        entered.set()
        if not release.wait(4):
            raise TimeoutError("write was not released before test deadline")
        return original_add(item)

    monkeypatch.setattr(store, "add_project", delayed_add)
    port = _port()
    base = f"http://127.0.0.1:{port}"
    server, serving = await _start(port)
    client = httpx.AsyncClient(base_url=base, timeout=5)
    stream_context = client.stream(
        "GET", f"/projects/{project['id']}/events", headers=headers
    )
    stream = await stream_context.__aenter__()
    assert stream.status_code == 200
    lines = stream.aiter_lines()
    assert await asyncio.wait_for(anext(lines), timeout=2) == ": watching"

    write = asyncio.create_task(
        client.post("/projects", headers=headers, json={"name": "Drained", "key": "DRAIN"})
    )
    assert await asyncio.to_thread(entered.wait, 2)
    server.should_exit = True
    await asyncio.sleep(0.05)
    assert not serving.done(), "server exited before the in-flight write completed"
    release.set()

    await asyncio.wait_for(serving, timeout=6)
    response = await asyncio.wait_for(write, timeout=1)
    assert response.status_code == 201
    assert not live._watcher_counts
    await stream.aclose()
    await client.aclose()

    # A clean listener can recover immediately after its graceful termination.
    port = _port()
    base = f"http://127.0.0.1:{port}"
    restarted, restarted_task = await _start(port)
    async with httpx.AsyncClient(base_url=base, timeout=2) as recovered:
        assert (await recovered.get("/health/live")).status_code == 200
    restarted.should_exit = True
    await asyncio.wait_for(restarted_task, timeout=6)


def test_uvicorn_process_terminates_after_inflight_write_and_recovers():
    port = _port()
    process = _server_process(port, slow_write=True)
    try:
        base = f"http://127.0.0.1:{port}"
        with httpx.Client(base_url=base, timeout=3) as client:
            _wait_for_health(client, process)
            signup = client.post(
                "/auth/signup",
                json={
                    "name": "Shutdown Probe",
                    "email": "shutdown-probe@example.com",
                    "password": "a-long-test-password",
                },
            )
            assert signup.status_code == 201
            headers = {"Authorization": f"Bearer {signup.json()['access_token']}"}
            project = client.post(
                "/projects", headers=headers, json={"name": "Shutdown", "key": "SHUT"}
            ).json()
            with client.stream(
                "GET", f"/projects/{project['id']}/events", headers=headers
            ) as stream:
                assert stream.status_code == 200
                assert next(stream.iter_lines()) == ": watching"
                write_result = {}

                def send_write():
                    with httpx.Client(base_url=base, timeout=5) as writer_client:
                        write_result["response"] = writer_client.post(
                            "/projects",
                            headers=headers,
                            json={"name": "Drained write", "key": "DRAIN"},
                        )

                writer = threading.Thread(target=send_write)
                writer.start()
                deadline = time.monotonic() + 3
                line = ""
                while time.monotonic() < deadline and line != "WRITE_IN_FLIGHT":
                    line = process.stdout.readline().strip()
                assert line == "WRITE_IN_FLIGHT", line
                process.send_signal(signal.SIGINT)
                writer.join(timeout=5)
                assert not writer.is_alive(), "in-flight HTTP write did not drain"
                assert write_result["response"].status_code == 201
                assert process.wait(timeout=5) == 0

        recovered_port = _port()
        recovered_process = _server_process(recovered_port, slow_write=False)
        try:
            with httpx.Client(
                base_url=f"http://127.0.0.1:{recovered_port}", timeout=3
            ) as recovered:
                _wait_for_health(recovered, recovered_process)
                assert recovered.get("/health/live").status_code == 200
        finally:
            recovered_process.send_signal(signal.SIGINT)
            assert recovered_process.wait(timeout=5) == 0
    finally:
        if process.poll() is None:
            process.kill()
            process.wait(timeout=5)


def _server_process(port: int, *, slow_write: bool) -> subprocess.Popen:
    delay = (
        """
from app.store import store
original_add = store.add_project
def delayed_add(project):
    if project.key == 'DRAIN':
        print('WRITE_IN_FLIGHT', flush=True)
        time.sleep(0.6)
    return original_add(project)
store.add_project = delayed_add
"""
        if slow_write
        else ""
    )
    program = f"""
import time
{delay}
import uvicorn
uvicorn.run(
    'app.main:app', host='127.0.0.1', port={port}, log_level='critical',
    timeout_graceful_shutdown=3
)
"""
    environment = os.environ.copy()
    environment.update(
        {
            "AUTH_SECRET": "shutdown-test-secret-that-is-never-used-outside-this-test",
            "DATABASE_URL": "",
            "MONGODB_URL": "",
            "ENVIRONMENT": "test",
            "SCHEDULER_ENABLED": "false",
        }
    )
    return subprocess.Popen(
        [sys.executable, "-c", program],
        env=environment,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
    )


def _wait_for_health(client: httpx.Client, process: subprocess.Popen) -> None:
    deadline = time.monotonic() + 8
    while time.monotonic() < deadline:
        if process.poll() is not None:
            raise AssertionError(f"server exited during startup: {process.stdout.read()}")
        try:
            if client.get("/health/live").status_code == 200:
                return
        except httpx.HTTPError:
            time.sleep(0.05)
    raise AssertionError("Uvicorn did not become healthy")
