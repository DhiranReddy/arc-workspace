import base64
import hashlib

from app.auth import LEGACY_ITERATIONS, PBKDF2_ITERATIONS, hash_password, verify_password


def test_round_trip_and_rejection() -> None:
    stored = hash_password('correct horse battery staple')
    assert verify_password('correct horse battery staple', stored)
    assert not verify_password('wrong password', stored)
    assert stored.startswith(f'{PBKDF2_ITERATIONS}$')


def test_hashes_written_before_the_cost_was_recorded_still_verify() -> None:
    salt = b'sixteen-byte-slt'
    digest = hashlib.pbkdf2_hmac('sha256', b'old password', salt, LEGACY_ITERATIONS)
    legacy = (
        f'{base64.urlsafe_b64encode(salt).decode()}$'
        f'{base64.urlsafe_b64encode(digest).decode()}'
    )

    assert verify_password('old password', legacy)
    assert not verify_password('wrong password', legacy)


def test_malformed_hash_is_rejected_rather_than_raising() -> None:
    assert not verify_password('anything', 'not-a-hash')
