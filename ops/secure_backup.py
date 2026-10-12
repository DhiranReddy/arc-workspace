"""Authenticated encrypted backups. ARC_BACKUP_KEY is supplied by a secret manager.

Run with python -m ops.secure_backup. No overwrite, no key generation/logging,
and restore remains restricted to an empty disposable arc_restore_test database.
"""

import argparse
import os
import tempfile
from pathlib import Path

from cryptography.fernet import Fernet, InvalidToken

from .backup import backup, connection_environment, restore_rehearsal

MAGIC = b"ARC-BACKUP-v1\n"


def cipher():
    try:
        return Fernet(os.environ["ARC_BACKUP_KEY"].encode())
    except (KeyError, ValueError) as error:
        raise ValueError(
            "Supply ARC_BACKUP_KEY securely; no encryption key was configured"
        ) from error


def encrypted_backup(url, output, binary_directory):
    destination = Path(output)
    if not destination.is_absolute() or not destination.parent.is_dir() or destination.exists():
        raise ValueError("Choose a new absolute filename in a private directory")
    encryption = cipher()
    with tempfile.TemporaryDirectory(prefix=".arc-encrypt-", dir=destination.parent) as directory:
        source = backup(url, Path(directory) / "source.dump", binary_directory)
        payload = MAGIC + encryption.encrypt(source.read_bytes())
        encrypted = Path(directory) / "encrypted.dump"
        encrypted.write_bytes(payload)
        encrypted.chmod(0o600)
        os.link(encrypted, destination)
    return destination


def encrypted_rehearsal(url, source, binary_directory):
    if connection_environment(url)["PGDATABASE"] != "arc_restore_test":
        raise ValueError("Restore is restricted to arc_restore_test")
    source = Path(source)
    if not source.is_absolute() or not source.is_file():
        raise ValueError("Choose an existing absolute encrypted backup file")
    content = source.read_bytes()
    if not content.startswith(MAGIC):
        raise ValueError("Not an Arc encrypted backup")
    try:
        plaintext = cipher().decrypt(content[len(MAGIC) :])
    except InvalidToken as error:
        raise ValueError("Backup authentication failed; wrong key or damaged archive") from error
    with tempfile.TemporaryDirectory(prefix="arc-restore-") as directory:
        dump = Path(directory) / "source.dump"
        dump.write_bytes(plaintext)
        dump.chmod(0o600)
        restore_rehearsal(url, dump, binary_directory)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["backup", "restore-rehearsal"])
    parser.add_argument("file")
    parser.add_argument("--bin", default="/Library/PostgreSQL/18/bin")
    arguments = parser.parse_args()
    try:
        function = encrypted_backup if arguments.action == "backup" else encrypted_rehearsal
        function(os.environ.get("DATABASE_URL", ""), arguments.file, arguments.bin)
        print("Arc encrypted backup operation completed.")
    except (ValueError, RuntimeError) as error:
        parser.exit(1, f"{error}\n")
