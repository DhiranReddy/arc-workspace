import base64
import hashlib
import hmac
import json
import secrets
from datetime import UTC, datetime, timedelta
from uuid import UUID

from .config import settings


def hash_password(password: str, salt: bytes | None = None) -> str:
    salt = salt or secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, 120_000)
    return f"{base64.urlsafe_b64encode(salt).decode()}${base64.urlsafe_b64encode(digest).decode()}"


def verify_password(password: str, stored_hash: str) -> bool:
    salt_text, digest_text = stored_hash.split("$", 1)
    salt = base64.urlsafe_b64decode(salt_text.encode())
    expected = base64.urlsafe_b64decode(digest_text.encode())
    actual = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, 120_000)
    return hmac.compare_digest(actual, expected)


def _encode(value: dict[str, str]) -> str:
    encoded = json.dumps(value, separators=(",", ":")).encode()
    payload = base64.urlsafe_b64encode(encoded).rstrip(b"=")
    signature = hmac.new(settings.auth_secret.encode(), payload, hashlib.sha256).digest()
    return f"{payload.decode()}.{base64.urlsafe_b64encode(signature).decode().rstrip('=')}"


def create_access_token(user_id: UUID) -> str:
    expires = datetime.now(UTC) + timedelta(days=7)
    return _encode({"sub": str(user_id), "exp": str(int(expires.timestamp()))})


def decode_access_token(token: str) -> UUID | None:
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
        return UUID(data["sub"])
    except (KeyError, ValueError, TypeError, json.JSONDecodeError):
        return None
