"""Signing in with Google or GitHub.

The provider vouches for the address, so an account with it is signed into, and
one without it is made -- confirmed from the start. An account whose address
was never confirmed is taken back by whoever the provider says owns it: its
other sessions end and its password stops working, as a reset link does, so
someone who registered another person's address first loses it.

The session comes back in the address's fragment (#oauth=...), which browsers
never send to a server, so it does not land in anyone's logs.
"""

import json
import secrets
import urllib.parse
import urllib.request
from dataclasses import dataclass
from time import monotonic
from uuid import uuid4

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import RedirectResponse

from .. import ratelimit
from ..audit_context import identify
from ..auth import (
    _verified_payload,
    create_oauth_state,
    create_two_factor_challenge,
    decode_oauth_state,
    hash_password,
)
from ..config import settings
from ..outbound_http import open_without_redirects, read_limited
from ..store import store
from .auth import _token_for

router = APIRouter(prefix="/auth", tags=["auth"])

COOKIE = "aas_oauth"


@dataclass(frozen=True)
class Provider:
    authorize: str
    token: str
    scope: str


PROVIDERS = {
    "google": Provider(
        authorize="https://accounts.google.com/o/oauth2/v2/auth",
        token="https://oauth2.googleapis.com/token",
        scope="openid email profile",
    ),
    "github": Provider(
        authorize="https://github.com/login/oauth/authorize",
        token="https://github.com/login/oauth/access_token",
        scope="read:user user:email",
    ),
}
OUTBOUND_HOSTS = {
    "accounts.google.com",
    "api.github.com",
    "github.com",
    "oauth2.googleapis.com",
    "openidconnect.googleapis.com",
}


def _credentials(name: str) -> tuple[str, str]:
    return getattr(settings, f"{name}_client_id"), getattr(settings, f"{name}_client_secret")


def configured() -> list[str]:
    return [name for name in PROVIDERS if all(_credentials(name))]


def _callback(request: Request, name: str) -> str:
    base = settings.public_url.rstrip("/") or str(request.base_url).rstrip("/")
    return f"{base}/auth/oauth/{name}/callback"


def _back(after: str, **fragment: str) -> RedirectResponse:
    target = f"{settings.frontend_url.rstrip('/')}{after}" if settings.frontend_url else after
    response = RedirectResponse(f"{target}#{urllib.parse.urlencode(fragment)}", status_code=303)
    response.headers["Cache-Control"] = "no-store"
    response.delete_cookie(COOKIE, path="/auth/oauth")
    return response


def _call(url: str, data: dict | None = None, token: str = "") -> dict | list:
    """One request to a provider, answered in JSON. Raises on anything else."""
    headers = {"Accept": "application/json", "User-Agent": settings.app_name}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    body = urllib.parse.urlencode(data).encode() if data is not None else None
    request = urllib.request.Request(url, body, headers)
    deadline_at = monotonic() + 10
    with open_without_redirects(
        request, timeout=10, allowed_hosts=OUTBOUND_HOSTS, deadline_at=deadline_at
    ) as reply:
        return json.loads(read_limited(reply, maximum_bytes=2_000_000, deadline_at=deadline_at))


def _who(name: str, access_token: str) -> tuple[str, str]:
    """The provider's verified address for this person, and their name."""
    if name == "google":
        me = _call("https://openidconnect.googleapis.com/v1/userinfo", token=access_token)
        if not me.get("email") or not me.get("email_verified"):
            raise ValueError("Google has not confirmed that address")
        return me["email"], me.get("name") or me["email"].split("@")[0]
    me = _call("https://api.github.com/user", token=access_token)
    emails = _call("https://api.github.com/user/emails", token=access_token)
    # The primary address only: falling back to another would sign someone into
    # an account they did not expect.
    primary = next((e["email"] for e in emails if e.get("primary") and e.get("verified")), None)
    if not primary:
        raise ValueError("GitHub has not confirmed this account's primary address")
    return primary, me.get("name") or me.get("login") or primary.split("@")[0]


@router.get("/providers")
def sign_in_providers() -> dict:
    """Which providers the sign-in page may offer -- those set up on this server
    -- and where the desktop app is downloaded, if anywhere."""
    return {
        "providers": configured(),
        "desktop_download_url": settings.desktop_download_url if settings.desktop_enabled else "",
    }


@router.get("/oauth/{name}/start")
def start(name: str, request: Request, next: str = "/") -> RedirectResponse:
    if name not in configured():
        raise HTTPException(status_code=404, detail="That sign-in is not set up here")
    # Back into this app only: a path, never another site.
    after = next if next.startswith("/") and not next.startswith(("//", "/\\")) else "/"
    nonce = secrets.token_urlsafe(24)
    provider = PROVIDERS[name]
    query = {
        "client_id": _credentials(name)[0],
        "redirect_uri": _callback(request, name),
        "response_type": "code",
        "scope": provider.scope,
        "state": create_oauth_state(name, nonce, after),
    }
    if name == "google":
        query["prompt"] = "select_account"
    response = RedirectResponse(f"{provider.authorize}?{urllib.parse.urlencode(query)}", 303)
    # Ties the answer to this browser: a sign-in started elsewhere and finished
    # here -- someone slipping their account into yours -- does not match.
    response.set_cookie(
        COOKIE,
        nonce,
        max_age=600,
        httponly=True,
        samesite="lax",
        # The application normally receives HTTP from a TLS-terminating proxy.
        # PUBLIC_URL is validated as HTTPS in production and reflects what the
        # browser actually uses; the internal ASGI scheme does not.
        secure=settings.public_url.startswith("https://") or request.url.scheme == "https",
        path="/auth/oauth",
    )
    return response


@router.get("/oauth/{name}/callback")
def callback(
    name: str, request: Request, code: str = "", state: str = "", error: str = ""
) -> RedirectResponse:
    ratelimit.check(ratelimit.client_key(request, "oauth"), limit=20, window_seconds=600)
    if name == "github" and (_verified_payload(state) or {}).get("purpose") == "connect":
        from .connect import _returned  # a repository connection, not a sign-in

        return _returned("github", code, state, error)
    data = decode_oauth_state(state, name) if name in configured() else None
    cookie = request.cookies.get(COOKIE, "")
    if not data or not cookie or not secrets.compare_digest(cookie, data.get("nonce", "")):
        return _back("/", **{"oauth-error": "That sign-in expired or was not started here."})
    after = data.get("next", "/")
    if error or not code:
        return _back(after, **{"oauth-error": "Signing in was cancelled."})
    if not store.claim(f"oauth-state:{name}:{data['nonce']}"):
        return _back(after, **{"oauth-error": "That sign-in was already completed."})
    client_id, client_secret = _credentials(name)
    try:
        granted = _call(
            PROVIDERS[name].token,
            {
                "client_id": client_id,
                "client_secret": client_secret,
                "code": code,
                "redirect_uri": _callback(request, name),
                "grant_type": "authorization_code",
            },
        )
        email, display = _who(name, granted["access_token"])
    except Exception:
        return _back(after, **{"oauth-error": f"{name.title()} did not confirm who you are."})

    email = email.lower().strip()

    def complete():
        user = store.find_user_by_email(email)
        if user is None:
            user = {
                "id": str(uuid4()),
                "name": display.strip()[:100] or email,
                "email": email,
                # No password until one is set with a reset link: this one is unknown.
                "password_hash": hash_password(secrets.token_urlsafe(32)),
                "token_version": "1",
                "email_verified": "1",
            }
        elif user.get("email_verified", "1") != "1":
            # Taken back by its owner: whoever registered it first loses it.
            user["password_hash"] = hash_password(secrets.token_urlsafe(32))
            user["token_version"] = str(int(user.get("token_version", "1")) + 1)
            user["email_verified"] = "1"
        identify(user)
        store.add_user(user)
        # The provider vouches for the address, not for the phone.
        if user.get("totp_secret"):
            return _back(after, **{"oauth-2fa": create_two_factor_challenge(user)})
        return _back(after, oauth=_token_for(user, request))

    return store.atomic(complete)
