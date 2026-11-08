import base64
import binascii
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
# A stored hash is data, not permission to spend arbitrary CPU. This comfortably
# allows a future cost increase while rejecting corrupt or attacker-planted values.
MAX_PBKDF2_ITERATIONS = 2_000_000
# How long a sign-in lasts. Anything kept to revoke one outlives it by no more.
ACCESS_TOKEN_DAYS = 7
MAX_SIGNED_TOKEN_LENGTH = 4096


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


def _password_hash_parts(stored_hash: str) -> tuple[int, bytes, bytes] | None:
    parts = stored_hash.split("$")
    try:
        if len(parts) == 3:
            iterations, salt_text, digest_text = int(parts[0]), parts[1], parts[2]
        elif len(parts) == 2:
            iterations, (salt_text, digest_text) = LEGACY_ITERATIONS, parts
        else:
            return None
        if not LEGACY_ITERATIONS <= iterations <= MAX_PBKDF2_ITERATIONS:
            return None
        salt = base64.b64decode(salt_text, altchars=b"-_", validate=True)
        expected = base64.b64decode(digest_text, altchars=b"-_", validate=True)
    except (ValueError, TypeError):
        return None
    if len(salt) != 16 or len(expected) != hashlib.sha256().digest_size:
        return None
    return iterations, salt, expected


def verify_password(password: str, stored_hash: str) -> bool:
    parsed = _password_hash_parts(stored_hash)
    if not parsed:
        return False
    iterations, salt, expected = parsed
    actual = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, iterations)
    return hmac.compare_digest(actual, expected)


def password_hash_needs_upgrade(stored_hash: str) -> bool:
    parsed = _password_hash_parts(stored_hash)
    return bool(parsed and parsed[0] < PBKDF2_ITERATIONS)


def _encode(value: dict[str, str]) -> str:
    encoded = json.dumps(value, separators=(",", ":")).encode()
    payload = base64.urlsafe_b64encode(encoded).rstrip(b"=")
    signature = hmac.new(settings.auth_secret.encode(), payload, hashlib.sha256).digest()
    return f"{payload.decode()}.{base64.urlsafe_b64encode(signature).decode().rstrip('=')}"


def _fingerprint(password_hash: str) -> str:
    """A short digest of the stored password hash.

    Binding a reset token to this makes it single-use for free: the moment the
    password changes the hash changes, the fingerprint stops matching, and the
    token is dead. No table of spent tokens to store or expire.
    """
    return hashlib.sha256(password_hash.encode()).hexdigest()[:16]


def create_reset_token(user: dict[str, str], minutes: int = 60) -> str:
    expires = datetime.now(UTC) + timedelta(minutes=minutes)
    return _encode(
        {
            "sub": user["id"],
            "exp": str(int(expires.timestamp())),
            "purpose": "reset",
            "fp": _fingerprint(user["password_hash"]),
        }
    )


def decode_reset_token(token: str, lookup) -> dict[str, str] | None:
    """The user this token resets, or None if it is invalid, expired or spent.

    `lookup` takes a UUID and returns the stored user, so this stays unaware of
    the store.
    """
    data = _verified_payload(token)
    if not data or data.get("purpose") != "reset":
        return None
    try:
        user = lookup(UUID(data["sub"]))
    except (KeyError, ValueError):
        return None
    if not user or data.get("fp") != _fingerprint(user["password_hash"]):
        return None
    return user


def create_verify_token(user: dict[str, str], days: int = 3) -> str:
    """A link proving an address is the account's. Bound to the address itself,
    so it cannot confirm a different one the account might later have."""
    expires = datetime.now(UTC) + timedelta(days=days)
    return _encode(
        {
            "sub": user["id"],
            "exp": str(int(expires.timestamp())),
            "purpose": "verify",
            "email": user["email"],
        }
    )


def decode_verify_token(token: str, lookup) -> dict[str, str] | None:
    """The user this token confirms, or None if it is invalid, expired or stale."""
    data = _verified_payload(token)
    if not data or data.get("purpose") != "verify":
        return None
    try:
        user = lookup(UUID(data["sub"]))
    except (KeyError, ValueError):
        return None
    if not user or data.get("email") != user["email"]:
        return None
    return user


def create_two_factor_challenge(user: dict[str, str], minutes: int = 5) -> str:
    """Proof the first step was passed, good for a few minutes, for the second."""
    expires = datetime.now(UTC) + timedelta(minutes=minutes)
    return _encode(
        {
            "purpose": "2fa",
            "sub": user["id"],
            "ver": user.get("token_version", "1"),
            "exp": str(int(expires.timestamp())),
        }
    )


def decode_two_factor_challenge(token: str, lookup) -> dict[str, str] | None:
    data = _verified_payload(token)
    if not data or data.get("purpose") != "2fa":
        return None
    try:
        user = lookup(UUID(data["sub"]))
    except (KeyError, ValueError):
        return None
    if not user or data.get("ver") != user.get("token_version", "1"):
        return None
    return user


def create_slack_link(project_id: UUID, slack_user: str, hours: int = 24) -> str:
    """What /standup hands someone Slack does not know yet: opened while signed
    in, it says their Slack account is them."""
    expires = datetime.now(UTC) + timedelta(hours=hours)
    return _encode(
        {
            "purpose": "slack-link",
            "project": str(project_id),
            "slack": slack_user,
            "exp": str(int(expires.timestamp())),
        }
    )


def decode_slack_link(token: str) -> tuple[UUID, str] | None:
    data = _verified_payload(token)
    if not data or data.get("purpose") != "slack-link":
        return None
    try:
        return UUID(data["project"]), str(data["slack"])
    except (KeyError, ValueError):
        return None


def create_calendar_token(user: dict[str, str], project_id: UUID) -> str:
    """The key in a calendar subscription's address. Calendar apps fetch without
    signing in, so the address is the permission: bound to one person, one
    project, and a version that resetting the link moves on."""
    expires = datetime.now(UTC) + timedelta(days=3650)
    return _encode(
        {
            "purpose": "calendar",
            "sub": user["id"],
            "project": str(project_id),
            "ver": user.get("calendar_version", "1"),
            "exp": str(int(expires.timestamp())),
        }
    )


def decode_calendar_token(token: str, lookup) -> tuple[dict[str, str], UUID] | None:
    data = _verified_payload(token)
    if not data or data.get("purpose") != "calendar":
        return None
    try:
        user = lookup(UUID(data["sub"]))
        project_id = UUID(data["project"])
    except (KeyError, ValueError):
        return None
    if not user or data.get("ver") != user.get("calendar_version", "1"):
        return None
    return user, project_id


def create_oauth_state(provider: str, nonce: str, after: str, minutes: int = 10) -> str:
    """What a sign-in sends to the provider and gets back: which provider, where
    to go after, and a nonce that must match this browser's cookie."""
    expires = datetime.now(UTC) + timedelta(minutes=minutes)
    return _encode(
        {
            "purpose": "oauth",
            "provider": provider,
            "nonce": nonce,
            "next": after,
            "exp": str(int(expires.timestamp())),
        }
    )


def decode_oauth_state(token: str, provider: str) -> dict[str, str] | None:
    data = _verified_payload(token)
    if not data or data.get("purpose") != "oauth" or data.get("provider") != provider:
        return None
    return data


def create_access_token(user_id: UUID, token_version: str = "1", session: str = "") -> str:
    """A signed session. `session` names this one sign-in, so it can be ended alone."""
    expires = datetime.now(UTC) + timedelta(days=ACCESS_TOKEN_DAYS)
    claims = {"sub": str(user_id), "exp": str(int(expires.timestamp())), "ver": token_version}
    if session:
        claims["sid"] = session
    return _encode(claims)


def _verified_payload(token: str) -> dict[str, str] | None:
    """Signature and expiry check, shared by every kind of token we issue."""
    if not isinstance(token, str) or not 1 <= len(token) <= MAX_SIGNED_TOKEN_LENGTH:
        return None
    try:
        payload_text, signature_text = token.split(".", 1)
        if not payload_text or len(signature_text) != 43:
            return None
        payload = payload_text.encode()
        expected = hmac.new(settings.auth_secret.encode(), payload, hashlib.sha256).digest()
        supplied = base64.b64decode(
            signature_text + "=" * (-len(signature_text) % 4),
            altchars=b"-_",
            validate=True,
        )
        if not hmac.compare_digest(expected, supplied):
            return None
        decoded = base64.b64decode(
            payload_text + "=" * (-len(payload_text) % 4),
            altchars=b"-_",
            validate=True,
        )
        data = json.loads(decoded.decode())
        if not isinstance(data, dict):
            return None
        if int(data["exp"]) <= int(datetime.now(UTC).timestamp()):
            return None
        return data
    except (binascii.Error, KeyError, ValueError, TypeError, UnicodeDecodeError):
        return None


def decode_access_token(token: str) -> tuple[UUID, str, str] | None:
    """The user id, the token version it was signed with, and its session id.

    Bumping a user's stored version ends every session at once. The session id
    is what ends just one: it is recorded as revoked. Tokens issued before
    sessions had ids come back with an empty one, and can only end the first way.
    """
    data = _verified_payload(token)
    if not data or data.get("purpose"):
        return None  # A reset token is not a session.
    try:
        return UUID(data["sub"]), data.get("ver", "1"), data.get("sid", "")
    except (KeyError, ValueError):
        return None
