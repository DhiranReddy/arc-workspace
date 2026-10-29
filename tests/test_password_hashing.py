import base64
import hashlib

from app.auth import (
    LEGACY_ITERATIONS,
    PBKDF2_ITERATIONS,
    hash_password,
    password_hash_needs_upgrade,
    verify_password,
)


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
    assert password_hash_needs_upgrade(legacy)


def test_malformed_hash_is_rejected_rather_than_raising() -> None:
    malformed = (
        'not-a-hash',
        'not-a-number$YWJj$YWJj',
        '999999999999999999999999$YWJj$YWJj',
        '1$YWJj$YWJj',
        '600000$not!base64$still!not',
    )
    assert all(not verify_password('anything', value) for value in malformed)
    assert all(not password_hash_needs_upgrade(value) for value in malformed)
