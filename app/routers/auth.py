import secrets
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request

from .. import emailer, ratelimit, totp
from ..audit_context import identify
from ..auth import (
    create_access_token,
    create_reset_token,
    create_two_factor_challenge,
    create_verify_token,
    decode_access_token,
    decode_reset_token,
    decode_two_factor_challenge,
    decode_verify_token,
    hash_password,
    password_hash_needs_upgrade,
    verify_password,
)
from ..dependencies import current_user, no_guest, oauth2_scheme, revoked_session
from ..emailer import send_password_reset, send_verification
from ..models import (
    AuthResponse,
    EmailVerification,
    LoginRequest,
    PasswordReset,
    PasswordResetRequest,
    Session,
    TwoFactorAnswer,
    TwoFactorChallenge,
    TwoFactorDisable,
    TwoFactorEnable,
    TwoFactorSetup,
    UserCreate,
    UserPublic,
    UserUpdate,
)
from ..store import store
from ..transactions import atomic_write

router = APIRouter(prefix="/auth", tags=["auth"])


def _fresh_user(user: dict[str, str], token: str) -> dict[str, str]:
    fresh = current_user(token)
    if fresh["id"] != user["id"]:
        raise HTTPException(status_code=401, detail="Invalid or expired token")
    return fresh


def _device(request: Request | None) -> str:
    """ "Chrome on macOS": enough to tell one's own devices apart, no more."""
    agent = request.headers.get("user-agent", "") if request else ""
    browser = next(
        (
            name
            for mark, name in (
                ("Edg/", "Edge"),
                ("Firefox/", "Firefox"),
                ("Chrome/", "Chrome"),
                ("Safari/", "Safari"),
            )
            if mark in agent
        ),
        "A browser",
    )
    system = next(
        (
            name
            for mark, name in (
                ("iPhone", "iPhone"),
                ("iPad", "iPad"),
                ("Android", "Android"),
                ("Mac OS X", "macOS"),
                ("Windows", "Windows"),
                ("Linux", "Linux"),
            )
            if mark in agent
        ),
        "",
    )
    return f"{browser} on {system}" if system else browser


def _token_for(user: dict[str, str], request: Request | None = None) -> str:
    identify(user)
    # A new session id per sign-in, so this device can later be signed out alone,
    # and a record of it, so it can be seen in the list of signed-in devices.
    sid = secrets.token_urlsafe(16)
    store.save_session(
        Session(
            sid=sid,
            user_id=UUID(user["id"]),
            device=_device(request),
            version=user.get("token_version", "1"),
        )
    )
    return create_access_token(UUID(user["id"]), user.get("token_version", "1"), sid)


def public_user(user: dict[str, str]) -> UserPublic:
    return UserPublic(
        id=user["id"],
        name=user["name"],
        email=user["email"],
        email_notifications=user.get("email_notifications", "1") == "1",
        digest=user.get("digest", "off"),
        two_factor=bool(user.get("totp_secret")),
        email_verified=user.get("email_verified", "1") == "1",
        confirmation_pending=user.get("email_verified", "1") != "1"
        and emailer.delivers()
        and user.get("guest") != "1",
        guest=user.get("guest") == "1",
    )


def _send_verification(user: dict[str, str], background_tasks: BackgroundTasks) -> None:
    token = create_verify_token(user)
    background_tasks.add_task(
        send_verification, user["email"], user["name"], f"/verify-email?token={token}"
    )


def signed_in(
    user: dict[str, str], request: Request | None = None
) -> AuthResponse | TwoFactorChallenge:
    """A session -- or, with two-step sign-in on, the challenge for its code."""
    if user.get("totp_secret"):
        return TwoFactorChallenge(challenge=create_two_factor_challenge(user))
    return AuthResponse(access_token=_token_for(user, request), user=public_user(user))


def _second_step(user: dict[str, str], code: str) -> bool:
    """Whether a code from the app, or an unused recovery code, is right. Either
    is spent once used."""
    step = totp.accepted_step(user["totp_secret"], code, int(user.get("totp_last_step", "0")))
    if step is not None:
        identify(user)
        user["totp_last_step"] = str(step)
        store.add_user(user)
        return True
    left = [h for h in user.get("totp_recovery", "").split(",") if h]
    if totp.hashed(code) in left:
        identify(user)
        left.remove(totp.hashed(code))
        user["totp_recovery"] = ",".join(left)
        store.add_user(user)
        return True
    return False


def _end_other_sessions(user: dict[str, str], current_token: str) -> None:
    """A factor change is a security boundary: retain only the device proving it."""
    decoded = decode_access_token(current_token)
    current_sid = decoded[2] if decoded else ""
    for session in store.get_user_sessions(UUID(user["id"])):
        if not current_sid or session.sid != current_sid:
            store.claim(revoked_session(session.sid))
            store.delete_where("sessions", id=session.id)


@router.post("/signup", response_model=AuthResponse, status_code=201)
@atomic_write(lambda: store)
def signup(
    payload: UserCreate, request: Request, background_tasks: BackgroundTasks
) -> AuthResponse:
    """Make an account, and send a link to confirm the address is theirs.

    The account works straight away. What waits for confirmation is the
    product emailing them -- assignments and reminders -- because nothing
    stops someone signing up with an address that is not theirs.
    """
    ratelimit.check(ratelimit.client_key(request, "signup"), limit=5, window_seconds=3600)
    email = payload.email.lower().strip()
    if store.find_user_by_email(email):
        raise HTTPException(status_code=409, detail="An account with this email already exists")
    user = {
        "id": str(uuid4()),
        "name": payload.name.strip(),
        "email": email,
        "password_hash": hash_password(payload.password),
        "token_version": "1",
        "email_verified": "0",
    }
    identify(user)
    store.add_user(user)
    _send_verification(user, background_tasks)
    return AuthResponse(access_token=_token_for(user, request), user=public_user(user))


@router.post("/demo", response_model=AuthResponse, status_code=201)
def demo(request: Request) -> AuthResponse:
    """A filled-in workspace to look around, with no sign-up. Erased after a day.

    The guest has no password anyone knows and an address nobody reads, and it
    can't invite, email or connect anything (see `no_guest`). Not one
    transaction: the workspace is hundreds of writes, past Mongo's 20-second
    transaction limit on a remote cluster. The guest record is written first,
    so a half-built demo is still swept.
    """
    ratelimit.check(ratelimit.client_key(request, "demo"), limit=5, window_seconds=3600)
    from ..demo import create_demo
    from ..workspace_models import GuestAccount

    user_id = uuid4()
    user = {
        "id": str(user_id),
        "name": "Demo Guest",
        "email": f"guest-{user_id.hex[:12]}@example.com",
        "password_hash": hash_password(secrets.token_urlsafe(32)),
        "token_version": "1",
        "email_verified": "0",
        "email_notifications": "0",
        "guest": "1",
    }
    identify(user)
    store.add_user(user)
    store.save_workspace_record(
        "guest_accounts",
        GuestAccount(id=user_id, user_id=user_id, expires_at=datetime.now(UTC) + timedelta(days=1)),
    )
    create_demo(user, datetime.now(UTC).date())
    return AuthResponse(access_token=_token_for(user, request), user=public_user(user))


@router.post("/login", response_model=AuthResponse | TwoFactorChallenge)
def login(payload: LoginRequest, request: Request) -> AuthResponse | TwoFactorChallenge:
    email = payload.email.lower().strip()
    ratelimit.authentication_attempt(
        request,
        "login",
        email,
        limit=10,
        identity_limit=30,
        ip_limit=200,
        window_seconds=900,
    )
    user = store.find_user_by_email(email)
    if not user or not verify_password(payload.password, user["password_hash"]):
        raise HTTPException(status_code=401, detail="Invalid email or password")
    if password_hash_needs_upgrade(user["password_hash"]):
        previous = user["password_hash"]
        upgraded = hash_password(payload.password)

        def apply_upgrade() -> None:
            current = store.get_user(UUID(user["id"]))
            if current and current.get("password_hash") == previous:
                identify(current)
                current["password_hash"] = upgraded
                store.add_user(current)

        store.atomic(apply_upgrade)
        user = store.get_user(UUID(user["id"])) or user
    return signed_in(user, request)


@router.post("/forgot-password", status_code=202)
def forgot_password(
    payload: PasswordResetRequest, request: Request, background_tasks: BackgroundTasks
) -> dict[str, str]:
    """Send a reset link, if that address has an account.

    Always answers the same way. Saying whether an address is registered turns
    this into a way to enumerate a customer list.
    """
    email = payload.email.lower().strip()
    ratelimit.authentication_attempt(
        request,
        "forgot",
        email,
        limit=5,
        identity_limit=15,
        ip_limit=100,
        window_seconds=3600,
    )
    user = store.find_user_by_email(email)
    if user:
        token = create_reset_token(user)
        background_tasks.add_task(
            send_password_reset, user["email"], user["name"], f"/reset-password?token={token}"
        )
    return {"status": "If that address has an account, a reset link is on its way."}


@router.post("/reset-password", response_model=AuthResponse | TwoFactorChallenge)
@atomic_write(lambda: store)
def reset_password(payload: PasswordReset, request: Request) -> AuthResponse | TwoFactorChallenge:
    """Set a new password and sign every existing session out.

    Bumping the token version is the point: whoever prompted the reset should
    not still be holding a working session afterwards.
    """
    ratelimit.check(ratelimit.client_key(request, "reset"), limit=10, window_seconds=900)
    user = decode_reset_token(payload.token, store.get_user)
    if not user:
        raise HTTPException(status_code=400, detail="That reset link is invalid or has expired")
    identify(user)
    user["password_hash"] = hash_password(payload.password)
    user["token_version"] = str(int(user.get("token_version", "1")) + 1)
    # The link arrived at this address, which is all confirming it would prove.
    # It is also how the real owner takes back an address someone signed up
    # with before them.
    user["email_verified"] = "1"
    store.add_user(user)
    # A reset link proves the inbox, not the phone: the code is still asked for.
    return signed_in(user, request)


@router.post("/2fa/verify", response_model=AuthResponse)
@atomic_write(lambda: store)
def verify_second_step(payload: TwoFactorAnswer, request: Request) -> AuthResponse:
    """The code that completes a sign-in the first step started."""
    user = decode_two_factor_challenge(payload.challenge, store.get_user)
    if not user or not user.get("totp_secret"):
        raise HTTPException(status_code=401, detail="That sign-in expired. Start again.")
    # Per account: six digits must not be guessable a few thousand times over.
    ratelimit.authentication_attempt(
        request,
        "2fa-verify",
        user["id"],
        limit=5,
        identity_limit=15,
        ip_limit=100,
        window_seconds=600,
    )
    if not _second_step(user, payload.code):
        raise HTTPException(status_code=401, detail="That code is not right. Try the current one.")
    return AuthResponse(access_token=_token_for(user, request), user=public_user(user))


@router.post("/2fa/setup", response_model=TwoFactorSetup)
@atomic_write(lambda: store)
def start_two_factor(
    token: str = Depends(oauth2_scheme), user: dict[str, str] = Depends(current_user)
) -> TwoFactorSetup:
    """A new secret for the authenticator app. Nothing changes until a code
    from it is confirmed."""
    user = _fresh_user(user, token)
    secret = totp.new_secret()
    user["totp_pending"] = secret
    store.add_user(user)
    link = totp.setup_link(secret, user["email"], "Arc")
    return TwoFactorSetup(secret=secret, link=link)


@router.post("/2fa/enable")
@atomic_write(lambda: store)
def enable_two_factor(
    payload: TwoFactorEnable,
    request: Request,
    token: str = Depends(oauth2_scheme),
    user: dict[str, str] = Depends(current_user),
) -> dict[str, list[str]]:
    """Turn it on with a code proving the app has the secret. The recovery
    codes come back this once, and are kept only as hashes."""
    user = _fresh_user(user, token)
    ratelimit.authentication_attempt(
        request,
        "2fa-manage",
        user["id"],
        limit=5,
        identity_limit=15,
        ip_limit=100,
        window_seconds=600,
    )
    pending = user.get("totp_pending")
    if not verify_password(payload.password, user["password_hash"]):
        raise HTTPException(status_code=401, detail="The password is not right")
    step = totp.accepted_step(pending, payload.code, 0) if pending else None
    if step is None:
        raise HTTPException(status_code=400, detail="That code is not right. Try the current one.")
    codes = totp.recovery_codes()
    user.update(
        totp_secret=pending,
        totp_last_step=str(step),
        totp_recovery=",".join(totp.hashed(code) for code in codes),
    )
    user.pop("totp_pending", None)
    store.add_user(user)
    _end_other_sessions(user, token)
    return {"recovery_codes": codes}


@router.post("/2fa/disable", response_model=UserPublic)
@atomic_write(lambda: store)
def disable_two_factor(
    payload: TwoFactorDisable,
    request: Request,
    token: str = Depends(oauth2_scheme),
    user: dict[str, str] = Depends(current_user),
) -> UserPublic:
    """Turn it off: the password and a current code, both."""
    user = _fresh_user(user, token)
    ratelimit.authentication_attempt(
        request,
        "2fa-manage",
        user["id"],
        limit=5,
        identity_limit=15,
        ip_limit=100,
        window_seconds=600,
    )
    if not user.get("totp_secret"):
        return public_user(user)
    if not verify_password(payload.password, user["password_hash"]) or not _second_step(
        user, payload.code
    ):
        raise HTTPException(status_code=401, detail="The password or the code is not right")
    for field in ("totp_secret", "totp_last_step", "totp_recovery"):
        user.pop(field, None)
    store.add_user(user)
    _end_other_sessions(user, token)
    return public_user(user)


@router.post("/verify-email", response_model=UserPublic)
@atomic_write(lambda: store)
def verify_email(payload: EmailVerification, request: Request) -> UserPublic:
    """Confirm an address from the link sent to it. Needs no session: the link
    is often opened on a phone that was never signed in."""
    ratelimit.check(ratelimit.client_key(request, "verify"), limit=20, window_seconds=900)
    user = decode_verify_token(payload.token, store.get_user)
    if not user:
        raise HTTPException(status_code=400, detail="That link is invalid or has expired")
    identify(user)
    user["email_verified"] = "1"
    store.add_user(user)
    return public_user(user)


@router.post("/verify-email/resend", status_code=202)
def resend_verification(
    request: Request,
    background_tasks: BackgroundTasks,
    user: dict[str, str] = Depends(no_guest),
) -> dict[str, str]:
    ratelimit.authentication_attempt(
        request,
        "resend",
        user["email"],
        limit=3,
        identity_limit=10,
        ip_limit=100,
        window_seconds=3600,
    )
    if user.get("email_verified", "1") == "1":
        return {"status": "That address is already confirmed."}
    if not emailer.delivers():
        return {"status": "This server does not send email yet, so there is no link to send."}
    _send_verification(user, background_tasks)
    return {"status": f"A new link is on its way to {user['email']}."}


@router.post("/logout", status_code=204)
@atomic_write(lambda: store)
def logout(
    everywhere: bool = False,
    token: str = Depends(oauth2_scheme),
    user: dict[str, str] = Depends(current_user),
) -> None:
    """Signs this device out -- or, with `?everywhere=true`, every device.

    It used to be every device, always: signing out on a phone signed the laptop
    out too. One device is ended by recording its session id as revoked. Every
    device is ended by bumping the account's token version, which is what you
    want after a lost device or a shared password, and what a reset does.
    """
    user = _fresh_user(user, token)
    session = decode_access_token(token)[2]
    if everywhere or not session:
        # A token from before sessions had ids cannot be ended on its own.
        user["token_version"] = str(int(user.get("token_version", "1")) + 1)
        store.add_user(user)
        store.delete_where("sessions", user_id=UUID(user["id"]))
    else:
        store.claim(revoked_session(session))
        store.delete_where("sessions", sid=session)


@router.get("/me", response_model=UserPublic)
def me(user: dict[str, str] = Depends(current_user)) -> UserPublic:
    return public_user(user)


@router.patch("/me", response_model=UserPublic)
@atomic_write(lambda: store)
def update_me(
    payload: UserUpdate,
    token: str = Depends(oauth2_scheme),
    user: dict[str, str] = Depends(current_user),
) -> UserPublic:
    user = _fresh_user(user, token)
    if payload.email_notifications is not None:
        user["email_notifications"] = "1" if payload.email_notifications else "0"
    if payload.digest is not None:
        user["digest"] = payload.digest
    store.add_user(user)
    return public_user(user)
