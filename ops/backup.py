"""Explicit PostgreSQL backup and guarded restore rehearsal; no live DB deletion.

DATABASE_URL is read from the environment, never arguments or stdout. A backup
contains private records: store outside the repo, with disk encryption and a
retention policy. This script creates a custom-format, mode-0600 dump atomically.
"""

import argparse
import os
import subprocess
import tempfile
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse


def connection_environment(url):
    parsed = urlparse(url)
    if parsed.scheme not in ("postgres", "postgresql") or not parsed.path.strip("/"):
        raise ValueError("Set a PostgreSQL DATABASE_URL")
    query = parse_qs(parsed.query)
    allowed = {"host", "port", "sslmode", "sslrootcert"}
    if set(query) - allowed:
        raise ValueError("Unsupported connection option")
    environment = dict(os.environ)
    environment.pop("DATABASE_URL", None)
    environment.update(
        PGDATABASE=unquote(parsed.path.strip("/")),
        PGUSER=unquote(parsed.username or "postgres"),
        PGHOST=query.get("host", [parsed.hostname or "localhost"])[0],
        PGPORT=query.get("port", [str(parsed.port or 5432)])[0],
    )
    if parsed.password:
        environment["PGPASSWORD"] = unquote(parsed.password)
    for field in ("sslmode", "sslrootcert"):
        if field in query:
            environment[f"PG{field.upper()}"] = query[field][0]
    return environment


def run(args, environment):
    # Provider errors can include host/account info: keep them off stdout.
    result = subprocess.run(args, env=environment, capture_output=True, check=False)
    if result.returncode:
        raise RuntimeError(f"{Path(args[0]).name} failed; check access and PostgreSQL tooling")
    return result.stdout


def backup(url, output, binary_directory):
    destination = Path(output)
    if not destination.is_absolute() or not destination.parent.is_dir() or destination.exists():
        raise ValueError("Choose a new absolute filename in an existing private backup directory")
    environment = connection_environment(url)
    descriptor, temporary = tempfile.mkstemp(prefix=".arc-backup-", dir=destination.parent)
    os.close(descriptor)
    try:
        run(
            [
                str(Path(binary_directory) / "pg_dump"),
                "--no-owner",
                "--no-acl",
                "--format=custom",
                "--file",
                temporary,
            ],
            environment,
        )
        run([str(Path(binary_directory) / "pg_restore"), "--list", temporary], environment)
        os.chmod(temporary, 0o600)
        # link fails rather than overwriting if another writer creates the target.
        os.link(temporary, destination)
    finally:
        Path(temporary).unlink(missing_ok=True)
    return destination


def restore_rehearsal(url, source, binary_directory):
    environment = connection_environment(url)
    if environment["PGDATABASE"] != "arc_restore_test":
        raise ValueError("Restore rehearsals are restricted to an empty arc_restore_test database")
    source = Path(source)
    if not source.is_absolute() or not source.is_file():
        raise ValueError("Choose an existing absolute backup filename")
    count = run(
        [
            str(Path(binary_directory) / "psql"),
            "-X",
            "-At",
            "-c",
            "SELECT count(*) FROM information_schema.tables WHERE table_schema='public'",
        ],
        environment,
    ).strip()
    if count != b"0":
        raise ValueError("arc_restore_test is not empty; nothing was restored")
    run(
        [
            str(Path(binary_directory) / "pg_restore"),
            "--no-owner",
            "--no-acl",
            "--exit-on-error",
            "--dbname",
            "arc_restore_test",
            str(source),
        ],
        environment,
    )
    run(
        [
            str(Path(binary_directory) / "psql"),
            "-X",
            "-At",
            "-c",
            "SELECT count(*) FROM arc_records",
        ],
        environment,
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["backup", "restore-rehearsal"])
    parser.add_argument("file")
    parser.add_argument("--bin", default="/Library/PostgreSQL/18/bin")
    arguments = parser.parse_args()
    try:
        url = os.environ.get("DATABASE_URL", "")
        if arguments.action == "backup":
            backup(url, arguments.file, arguments.bin)
        else:
            restore_rehearsal(url, arguments.file, arguments.bin)
        print("Arc backup operation completed.")
    except (ValueError, RuntimeError) as error:
        parser.exit(1, f"{error}\n")
