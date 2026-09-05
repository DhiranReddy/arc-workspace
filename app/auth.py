import base64
import hashlib
import hmac
import json
import secrets
from datetime import UTC, datetime, timedelta
from uuid import UUID

from .config import settings

# OWASP's floor for PBKDF2-HMAC-SHA256. Stored in the hash so it can be raised
# again later without invalidating every existing password.
PBKDF2_ITERATIONS = 600_000
# Hashes written before the count was recorded were all made at this cost.
LEGACY_ITERATIONS = 120_000


def hash_password(password: str, salt: bytes | None = None) -> str:
    salt = salt or secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, PBKDF2_ITERATIONS)
    return "$".join(
        (
            str(PBKDF2_ITERATIONS),
            base64.urlsafe_b64encode(salt).decode(),
            base64.urlsafe_b64encode(digest).decode(),
        )
    )


def verify_password(password: str, stored_hash: str) -> bool:
    parts = stored_hash.split("$")
    if len(parts) == 3:
        iterations, salt_text, digest_text = int(parts[0]), parts[1], parts[2]
    elif len(parts) == 2:
        iterations, (salt_text, digest_text) = LEGACY_ITERATIONS, parts
    else:
        return False
    salt = base64.urlsafe_b64decode(salt_text.encode())
    expected = base64.urlsafe_b64decode(digest_text.encode())
    actual = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, iterations)
    return hmac.compare_digest(actual, expected)


def _encode(value: dict[str, str]) -> str:
    encoded = json.dumps(value, separators=(",", ":")).encode()
    payload = base64.urlsafe_b64encode(encoded).rstrip(b"=")
    signature = hmac.new(settings.auth_secret.encode(), payload, hashlib.sha256).digest()
    return f"{payload.decode()}.{base64.urlsafe_b64encode(signature).decode().rstrip('=')}"


def create_access_token(user_id: UUID, token_version: str = "1") -> str:
    expires = datetime.now(UTC) + timedelta(days=7)
    return _encode(
        {"sub": str(user_id), "exp": str(int(expires.timestamp())), "ver": token_version}
    )


def decode_access_token(token: str) -> tuple[UUID, str] | None:
    """Returns the user id and the token version it was signed with, or None.

    The version is what makes revocation possible: bumping a user's stored
    version invalidates every token already issued to them.
    """
    try:
        payload_text, signature_text = token.split(".", 1)
        payload = payload_text.encode()
        expected = hmac.new(settings.auth_secret.encode(), payload, hashlib.sha256).digest()
        supplied = base64.urlsafe_b64decode(signature_text + "===")
        if not hmac.compare_digest(expected, supplied):
            return None
        data = json.loads(base64.urlsafe_b64decode(payload + b"===").decode())
        if int(data["exp"]) < int(datetime.now(UTC).timestamp()):
            return None
        return UUID(data["sub"]), data.get("ver", "1")
    except (KeyError, ValueError, TypeError, json.JSONDecodeError):
        return None
