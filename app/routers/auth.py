import secrets
from uuid import UUID, uuid4

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request

from .. import emailer, ratelimit
from ..auth import (
    create_access_token,
    create_reset_token,
    create_verify_token,
    decode_access_token,
    decode_reset_token,
    decode_verify_token,
    hash_password,
    verify_password,
)
from ..dependencies import current_user, oauth2_scheme, revoked_session
from ..emailer import send_password_reset, send_verification
from ..models import (
    AuthResponse,
    EmailVerification,
    LoginRequest,
    PasswordReset,
    PasswordResetRequest,
    UserCreate,
    UserPublic,
    UserUpdate,
)
from ..store import store

router = APIRouter(prefix="/auth", tags=["auth"])


def _token_for(user: dict[str, str]) -> str:
    # A new session id per sign-in, so this device can later be signed out alone.
    return create_access_token(
        UUID(user["id"]), user.get("token_version", "1"), secrets.token_urlsafe(16)
    )


def public_user(user: dict[str, str]) -> UserPublic:
    return UserPublic(
        id=user["id"],
        name=user["name"],
        email=user["email"],
        email_notifications=user.get("email_notifications", "1") == "1",
        digest=user.get("digest", "off"),
        email_verified=user.get("email_verified", "1") == "1",
        confirmation_pending=user.get("email_verified", "1") != "1" and emailer.delivers(),
    )


def _send_verification(user: dict[str, str], background_tasks: BackgroundTasks) -> None:
    token = create_verify_token(user)
    background_tasks.add_task(
        send_verification, user["email"], user["name"], f"/verify-email?token={token}"
    )


@router.post("/signup", response_model=AuthResponse, status_code=201)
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
    store.add_user(user)
    _send_verification(user, background_tasks)
    return AuthResponse(access_token=_token_for(user), user=public_user(user))


@router.post("/login", response_model=AuthResponse)
def login(payload: LoginRequest, request: Request) -> AuthResponse:
    email = payload.email.lower().strip()
    # Keyed on the account as well as the address, so one attacker on a shared
    # network cannot lock everyone else out of their own account.
    ratelimit.check(ratelimit.client_key(request, "login", email), limit=10, window_seconds=900)
    user = store.find_user_by_email(email)
    if not user or not verify_password(payload.password, user["password_hash"]):
        raise HTTPException(status_code=401, detail="Invalid email or password")
    return AuthResponse(access_token=_token_for(user), user=public_user(user))


@router.post("/forgot-password", status_code=202)
def forgot_password(
    payload: PasswordResetRequest, request: Request, background_tasks: BackgroundTasks
) -> dict[str, str]:
    """Send a reset link, if that address has an account.

    Always answers the same way. Saying whether an address is registered turns
    this into a way to enumerate a customer list.
    """
    email = payload.email.lower().strip()
    ratelimit.check(ratelimit.client_key(request, "forgot", email), limit=5, window_seconds=3600)
    user = store.find_user_by_email(email)
    if user:
        token = create_reset_token(user)
        background_tasks.add_task(
            send_password_reset, user["email"], user["name"], f"/reset-password?token={token}"
        )
    return {"status": "If that address has an account, a reset link is on its way."}


@router.post("/reset-password", response_model=AuthResponse)
def reset_password(payload: PasswordReset, request: Request) -> AuthResponse:
    """Set a new password and sign every existing session out.

    Bumping the token version is the point: whoever prompted the reset should
    not still be holding a working session afterwards.
    """
    ratelimit.check(ratelimit.client_key(request, "reset"), limit=10, window_seconds=900)
    user = decode_reset_token(payload.token, store.get_user)
    if not user:
        raise HTTPException(status_code=400, detail="That reset link is invalid or has expired")
    user["password_hash"] = hash_password(payload.password)
    user["token_version"] = str(int(user.get("token_version", "1")) + 1)
    # The link arrived at this address, which is all confirming it would prove.
    # It is also how the real owner takes back an address someone signed up
    # with before them.
    user["email_verified"] = "1"
    store.add_user(user)
    return AuthResponse(access_token=_token_for(user), user=public_user(user))


@router.post("/verify-email", response_model=UserPublic)
def verify_email(payload: EmailVerification, request: Request) -> UserPublic:
    """Confirm an address from the link sent to it. Needs no session: the link
    is often opened on a phone that was never signed in."""
    ratelimit.check(ratelimit.client_key(request, "verify"), limit=20, window_seconds=900)
    user = decode_verify_token(payload.token, store.get_user)
    if not user:
        raise HTTPException(status_code=400, detail="That link is invalid or has expired")
    user["email_verified"] = "1"
    store.add_user(user)
    return public_user(user)


@router.post("/verify-email/resend", status_code=202)
def resend_verification(
    request: Request,
    background_tasks: BackgroundTasks,
    user: dict[str, str] = Depends(current_user),
) -> dict[str, str]:
    ratelimit.check(
        ratelimit.client_key(request, "resend", user["email"]), limit=3, window_seconds=3600
    )
    if user.get("email_verified", "1") == "1":
        return {"status": "That address is already confirmed."}
    if not emailer.delivers():
        return {"status": "This server does not send email yet, so there is no link to send."}
    _send_verification(user, background_tasks)
    return {"status": f"A new link is on its way to {user['email']}."}


@router.post("/logout", status_code=204)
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
    session = decode_access_token(token)[2]
    if everywhere or not session:
        # A token from before sessions had ids cannot be ended on its own.
        user["token_version"] = str(int(user.get("token_version", "1")) + 1)
        store.add_user(user)
    else:
        store.claim(revoked_session(session))


@router.get("/me", response_model=UserPublic)
def me(user: dict[str, str] = Depends(current_user)) -> UserPublic:
    return public_user(user)


@router.patch("/me", response_model=UserPublic)
def update_me(payload: UserUpdate, user: dict[str, str] = Depends(current_user)) -> UserPublic:
    if payload.email_notifications is not None:
        user["email_notifications"] = "1" if payload.email_notifications else "0"
    if payload.digest is not None:
        user["digest"] = payload.digest
    store.add_user(user)
    return public_user(user)
