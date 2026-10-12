from pathlib import Path

import pytest
from cryptography.fernet import Fernet

from ops import secure_backup as module


def test_authenticated_encrypted_backup_and_guarded_restore(tmp_path, monkeypatch):
    monkeypatch.setenv("ARC_BACKUP_KEY", Fernet.generate_key().decode())

    def backup(url, path, binary):
        Path(path).write_bytes(b"private synthetic record")
        return Path(path)

    monkeypatch.setattr(module, "backup", backup)
    saved = module.encrypted_backup(
        "postgresql://postgres@localhost/arc", tmp_path / "safe.arc", "/tools"
    )
    assert b"private synthetic" not in saved.read_bytes()
    assert saved.stat().st_mode & 0o777 == 0o600
    called = []
    monkeypatch.setattr(
        module, "restore_rehearsal", lambda url, path, binary: called.append(path.read_bytes())
    )
    with pytest.raises(ValueError):
        module.encrypted_rehearsal("postgresql://postgres@localhost/arc", saved, "/tools")
    assert not called
    module.encrypted_rehearsal("postgresql://postgres@localhost/arc_restore_test", saved, "/tools")
    assert called == [b"private synthetic record"]
    with pytest.raises(ValueError):
        module.encrypted_backup("postgresql://postgres@localhost/arc", saved, "/tools")
    monkeypatch.setenv("ARC_BACKUP_KEY", Fernet.generate_key().decode())
    with pytest.raises(ValueError, match="authentication failed"):
        module.encrypted_rehearsal(
            "postgresql://postgres@localhost/arc_restore_test", saved, "/tools"
        )
    assert len(called) == 1


def test_encryption_requires_explicit_key_before_dump(tmp_path, monkeypatch):
    monkeypatch.delenv("ARC_BACKUP_KEY", raising=False)
    with pytest.raises(ValueError, match="ARC_BACKUP_KEY"):
        module.encrypted_backup(
            "postgresql://postgres@localhost/arc", tmp_path / "safe.arc", "/unused"
        )
    assert not list(tmp_path.iterdir())
