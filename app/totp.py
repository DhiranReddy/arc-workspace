"""Codes from an authenticator app (RFC 6238): the second step of signing in.

A shared secret, the current thirty-second step, and HMAC-SHA1 -- the same
arithmetic Google Authenticator, 1Password and every other app does, so any of
them works. A step once used is not accepted again, and recovery codes are
kept only as hashes.
"""

import base64
import hashlib
import hmac
import secrets
import struct
import time

STEP = 30
DIGITS = 6


def new_secret() -> str:
    return base64.b32encode(secrets.token_bytes(20)).decode()


def _code(secret: str, step: int) -> str:
    digest = hmac.new(base64.b32decode(secret), struct.pack(">Q", step), hashlib.sha1).digest()
    offset = digest[-1] & 0x0F
    number = struct.unpack(">I", digest[offset : offset + 4])[0] & 0x7FFFFFFF
    return str(number % 10**DIGITS).zfill(DIGITS)


def accepted_step(secret: str, code: str, last_step: int, now: float | None = None) -> int | None:
    """The step a code belongs to, if it is right and newer than the last used.
    One step either side is allowed for a phone's clock being off."""
    code = "".join(code.split())
    current = int((time.time() if now is None else now) // STEP)
    for step in (current - 1, current, current + 1):
        if step > last_step and hmac.compare_digest(_code(secret, step), code):
            return step
    return None


def setup_link(secret: str, email: str, issuer: str) -> str:
    from urllib.parse import quote

    # A slash in an account label must be percent-encoded, not interpreted as
    # a new URI path segment by a password manager or authenticator.
    label = quote(f"{issuer}:{email}", safe="")
    return f"otpauth://totp/{label}?secret={secret}&issuer={quote(issuer, safe='')}"


def recovery_codes(count: int = 8) -> list[str]:
    return [f"{secrets.token_hex(4)}-{secrets.token_hex(4)}" for _ in range(count)]


def hashed(code: str) -> str:
    return hashlib.sha256(code.strip().lower().encode()).hexdigest()
