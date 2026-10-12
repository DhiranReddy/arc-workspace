from pathlib import Path

import pytest

from ops.backup import backup, connection_environment, restore_rehearsal


def test_backup_credentials_are_environment_only():
    env = connection_environment(
        "postgresql://arc_runtime:secret@localhost:5432/arc?sslmode=require"
    )
    assert env["PGPASSWORD"] == "secret"
    assert env["PGDATABASE"] == "arc" and env["PGSSLMODE"] == "require"
    assert "DATABASE_URL" not in env
    with pytest.raises(ValueError):
        connection_environment("https://example.com/database")


def test_backup_refuses_overwrite_and_restore_refuses_live_database(tmp_path):
    destination = tmp_path / "existing.dump"
    destination.touch()
    with pytest.raises(ValueError):
        backup("postgresql://postgres@localhost/arc", destination, "/unused")
    with pytest.raises(ValueError, match="arc_restore_test"):
        restore_rehearsal("postgresql://postgres@localhost/arc", destination, "/unused")
    assert destination.read_bytes() == b""


def test_backup_dump_is_private_and_password_not_in_arguments(tmp_path, monkeypatch):
    import ops.backup as module

    calls = []

    def run(args, environment):
        calls.append((args, environment))
        if "--file" in args:
            Path(args[args.index("--file") + 1]).write_bytes(b"test-dump")
        return b"archive listing"

    monkeypatch.setattr(module, "run", run)
    destination = tmp_path / "arc.dump"
    backup("postgresql://postgres:secret@localhost/arc", destination, "/tools")
    assert destination.stat().st_mode & 0o777 == 0o600
    assert "secret" not in str([args for args, _ in calls])
    assert calls[0][1]["PGPASSWORD"] == "secret"
    assert not list(tmp_path.glob(".arc-backup-*"))
