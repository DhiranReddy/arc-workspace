"""Run MongoDB acceptance against an authenticated, disposable replica set.

This creates a temporary root user only to bootstrap a local MongoDB 8 replica
set, then runs the product as a database-scoped readWrite user. All files and
records are removed with the temporary directory. It never reads `.env` or
connects to Atlas.

Run with: `.venv/bin/python ops/test_mongodb_restricted_runtime.py`
"""

from __future__ import annotations

import atexit
import os
import shutil
import socket
import subprocess
import tempfile
import time
from pathlib import Path
from urllib.parse import quote_plus

from pymongo import MongoClient
from pymongo.errors import OperationFailure, PyMongoError

ROOT = Path(__file__).resolve().parents[1]
MONGOD = shutil.which("mongod")
if not MONGOD:
    raise SystemExit("mongod is required (MongoDB 8 replica-set server).")


def available_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def stop_server(process: subprocess.Popen, log) -> None:
    if process.poll() is None:
        process.terminate()
        try:
            process.wait(timeout=15)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait(timeout=5)
    if not log.closed:
        log.close()


port = available_port()
uri = f"mongodb://127.0.0.1:{port}/?directConnection=true"
root_user = "arc_test_bootstrap"
root_password = "test-root-" + os.urandom(24).hex()
app_user = "arc_test_runtime"
app_password = "test-app-" + os.urandom(24).hex()
replica_name = "arc-test"

with tempfile.TemporaryDirectory(prefix="arc-restricted-mongo-") as temporary:
    folder = Path(temporary)
    data = folder / "data"
    data.mkdir()
    keyfile = folder / "replica.key"
    keyfile.write_text(os.urandom(48).hex(), encoding="ascii")
    keyfile.chmod(0o600)
    log = (folder / "mongod.log").open("w", encoding="utf-8")
    process = subprocess.Popen(
        [
            MONGOD,
            "--dbpath",
            str(data),
            "--bind_ip",
            "127.0.0.1",
            "--port",
            str(port),
            "--replSet",
            replica_name,
            "--auth",
            "--keyFile",
            str(keyfile),
        ],
        stdout=log,
        stderr=subprocess.STDOUT,
    )
    atexit.register(stop_server, process, log)
    client = MongoClient(uri, serverSelectionTimeoutMS=500, connectTimeoutMS=500)
    try:
        deadline = time.monotonic() + 30
        while True:
            try:
                client.admin.command("ping")
                break
            except PyMongoError:
                if process.poll() is not None or time.monotonic() >= deadline:
                    raise SystemExit(
                        f"Temporary MongoDB failed to start; inspect {folder / 'mongod.log'}"
                    )
                time.sleep(0.1)
        client.admin.command(
            "replSetInitiate",
            {
                "_id": replica_name,
                "members": [{"_id": 0, "host": f"127.0.0.1:{port}"}],
            },
        )
        while not client.admin.command("hello").get("isWritablePrimary"):
            if process.poll() is not None or time.monotonic() >= deadline:
                raise SystemExit("Temporary MongoDB replica set did not elect its primary.")
            time.sleep(0.1)

        version = client.admin.command("buildInfo")["version"]
        if not version.startswith("8.0."):
            raise SystemExit(f"Expected the supported MongoDB 8.0 line, found {version}.")

        client.admin.command(
            "createUser",
            root_user,
            pwd=root_password,
            roles=[{"role": "root", "db": "admin"}],
        )
        admin_client = MongoClient(
            uri,
            username=root_user,
            password=root_password,
            authSource="admin",
            serverSelectionTimeoutMS=2_000,
        )
        admin_client["arc_test"].command(
            "createUser",
            app_user,
            pwd=app_password,
            roles=[{"role": "readWrite", "db": "arc_test"}],
        )
        admin_client.close()
    finally:
        client.close()

    app_uri = (
        f"mongodb://{quote_plus(app_user)}:{quote_plus(app_password)}@127.0.0.1:{port}/arc_test"
        f"?authSource=arc_test&replicaSet={replica_name}"
    )
    restricted = MongoClient(app_uri, serverSelectionTimeoutMS=2_000)
    try:
        restricted.admin.command("ping")
        try:
            restricted["arc_forbidden"].list_collection_names()
        except OperationFailure:
            pass
        else:
            raise SystemExit("The runtime user can read outside its database scope.")
        indexes = restricted["arc_test"]["startup_probe"].create_index("value")
        if not indexes:
            raise SystemExit("The scoped runtime user could not create an index.")
    finally:
        restricted.close()

    env = os.environ.copy()
    env.update(
        {
            "MONGODB_URL": app_uri,
            "MONGODB_DATABASE": "arc_test",
            "DATABASE_URL": "",
            "ARC_TEST_MONGO_URL": app_uri,
            "ARC_TEST_MONGO_DATABASE": "arc_test",
            "ARC_TEST_MONGO_KEEP_DB": "1",
        }
    )
    chrome = Path("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
    if chrome.is_file():
        env["ARC_E2E_CHROMIUM_PATH"] = str(chrome)
    commands = [
        [
            str(ROOT / ".venv/bin/pytest"),
            "-q",
            "tests/test_batch_mutations.py",
            "tests/test_timer_triage_recovery.py",
        ],
        [
            "npx",
            "playwright",
            "test",
            "e2e/first-user-journey.e2e.js",
            "e2e/people-pagination.e2e.js",
            "e2e/session-recovery.e2e.js",
            "--workers=1",
        ],
    ]
    env["ARC_E2E_MONGODB_URL"] = app_uri
    env["ARC_E2E_PORT"] = str(available_port())
    for command in commands:
        result = subprocess.run(command, cwd=ROOT, env=env, check=False)
        if result.returncode:
            raise SystemExit(result.returncode)

    stop_server(process, log)

print(f"Restricted MongoDB {version} replica-set domain and browser acceptance passed.")
