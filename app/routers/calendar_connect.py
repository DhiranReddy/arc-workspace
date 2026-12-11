"""Explicit delegated calendar consent, encrypted refresh tokens and busy-only sync."""

import base64
import hashlib
import json
import secrets
import urllib.parse
import urllib.request
from datetime import UTC, datetime, timedelta
from time import monotonic
from uuid import UUID

from cryptography.fernet import Fernet, InvalidToken
from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import RedirectResponse
from pydantic import BaseModel, Field

from ..config import settings
from ..dependencies import current_user, oauth2_scheme
from ..outbound_http import open_without_redirects, read_limited
from ..store import store
from ..workspace import identity
from ..workspace_models import BusyInterval, CalendarConnection

router = APIRouter(prefix="/auth/me/calendars", tags=["calendar connections"])
PROVIDERS = {
    "google": (
        "https://accounts.google.com/o/oauth2/v2/auth",
        "https://oauth2.googleapis.com/token",
        "https://www.googleapis.com/auth/calendar.events.freebusy",
    ),
    "microsoft": (
        "https://login.microsoftonline.com/organizations/oauth2/v2.0/authorize",
        "https://login.microsoftonline.com/organizations/oauth2/v2.0/token",
        "offline_access User.Read Calendars.ReadBasic",
    ),
}
OUTBOUND_HOSTS = {
    "accounts.google.com",
    "login.microsoftonline.com",
    "oauth2.googleapis.com",
    "www.googleapis.com",
}


def live_actor(user, token):
    actor = current_user(token)
    if actor["id"] != user["id"]:
        raise HTTPException(401, "Invalid or expired token")
    return actor


def cipher():
    try:
        return Fernet(settings.calendar_encryption_key.encode())
    except (ValueError, TypeError) as error:
        raise HTTPException(
            503, "Calendar connections need a valid CALENDAR_ENCRYPTION_KEY"
        ) from error


def configured(provider):
    if provider not in PROVIDERS:
        return False
    try:
        cipher()
    except HTTPException:
        return False
    return bool(
        settings.public_url
        and getattr(settings, f"{provider}_client_id")
        and getattr(settings, f"{provider}_client_secret")
    )


def call(url, *, form=None, body=None, token=None):
    headers = {"Accept": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    data = None
    if form is not None:
        data = urllib.parse.urlencode(form).encode()
        headers["Content-Type"] = "application/x-www-form-urlencoded"
    elif body is not None:
        data = json.dumps(body).encode()
        headers["Content-Type"] = "application/json"
    request = urllib.request.Request(url, data=data, headers=headers)
    try:
        deadline_at = monotonic() + 15
        with open_without_redirects(
            request, timeout=15, allowed_hosts=OUTBOUND_HOSTS, deadline_at=deadline_at
        ) as result:
            return json.loads(
                read_limited(result, maximum_bytes=2_000_000, deadline_at=deadline_at)
            )
    except Exception as error:
        # Never log a URL, provider body or token; these can contain secrets.
        raise HTTPException(
            502, "Calendar provider did not respond. Try again or reconnect."
        ) from error


@router.get("")
def status(user=Depends(current_user)):
    found = {
        c.provider: c
        for c in store.workspace_records("calendar_connections", user_id=UUID(user["id"]))
    }
    return [
        {
            "provider": p,
            "configured": configured(p),
            "connected": p in found,
            "synced_at": found[p].synced_at if p in found else None,
            "window_end": found[p].window_end if p in found else None,
        }
        for p in PROVIDERS
    ]


@router.post("/{provider}/connect")
def connect(provider: str, user=Depends(current_user)):
    if not configured(provider):
        raise HTTPException(503, "Ask your workspace owner to configure this calendar provider")
    authorize, _, scope = PROVIDERS[provider]
    nonce, verifier = secrets.token_urlsafe(16), secrets.token_urlsafe(48)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=")
    # The state is sealed, so the PKCE verifier never shows in an address. No
    # cookie: the app and this server are different sites, and browsers drop a
    # cookie set by another site's request.
    state = cipher().encrypt(
        json.dumps(
            {"nonce": nonce, "verifier": verifier, "user": user["id"], "provider": provider}
        ).encode()
    )
    query = {
        "client_id": getattr(settings, f"{provider}_client_id"),
        "scope": scope,
        "redirect_uri": _redirect(provider),
        "response_type": "code",
        "state": state.decode(),
        "code_challenge": challenge.decode(),
        "code_challenge_method": "S256",
    }
    if provider == "google":
        query.update(access_type="offline", prompt="consent")
    return {"url": f"{authorize}?{urllib.parse.urlencode(query)}"}


def _redirect(provider):
    return f"{settings.public_url.rstrip('/')}/auth/me/calendars/{provider}/callback"


def _back(**fragment):
    target = f"{settings.frontend_url.rstrip('/')}/app" if settings.frontend_url else "/app"
    response = RedirectResponse(f"{target}#{urllib.parse.urlencode(fragment)}", 303)
    response.headers["Cache-Control"] = "no-store"
    return response


@router.get("/{provider}/callback")
def callback(provider: str, state: str = "", code: str = "", error: str = ""):
    try:
        data = json.loads(cipher().decrypt(state.encode(), ttl=600))
        if data["provider"] != provider:
            raise ValueError("Invalid state")
    except (InvalidToken, ValueError, KeyError, TypeError, HTTPException):
        return _back(**{"connect-error": "Calendar consent expired. Start again from Your rhythm."})
    if error or not code:
        return _back(**{"connect-error": "The calendar was not connected."})
    try:
        tokens = call(
            PROVIDERS[provider][1],
            form={
                "client_id": getattr(settings, f"{provider}_client_id"),
                "client_secret": getattr(settings, f"{provider}_client_secret"),
                "redirect_uri": _redirect(provider),
                "grant_type": "authorization_code",
                "code": code,
                "code_verifier": data["verifier"],
            },
        )
    except HTTPException:
        tokens = {}
    if not tokens.get("refresh_token"):
        return _back(**{"connect-error": "Offline calendar access was not granted. Try again."})
    # Saved only once the signed-in app confirms who it is: a consent link
    # someone else started cannot pull your calendar into their account.
    sealed = cipher().encrypt(
        json.dumps({**data, "verifier": "", "refresh": tokens["refresh_token"]}).encode()
    )
    return _back(**{"calendar-connect": sealed.decode()})


class Finish(BaseModel):
    sealed: str = Field(min_length=1, max_length=4000)


@router.post("/complete")
def complete(payload: Finish, token=Depends(oauth2_scheme), user=Depends(current_user)):
    try:
        data = json.loads(cipher().decrypt(payload.sealed.encode(), ttl=900))
    except (InvalidToken, ValueError):
        raise HTTPException(
            400, "Calendar consent expired. Start again from Your rhythm."
        ) from None
    if data.get("user") != user["id"]:
        raise HTTPException(403, "This calendar consent was started by someone else")
    if not store.claim(f"calendar-consent:{data['nonce']}"):
        raise HTTPException(409, "This calendar consent has already been used")
    actor = UUID(user["id"])
    connection = CalendarConnection(
        id=identity(actor, f"calendar:{data['provider']}"),
        user_id=actor,
        provider=data["provider"],
        encrypted_refresh=cipher().encrypt(data["refresh"].encode()).decode(),
    )

    def save_connection():
        live_actor(user, token)
        store.save_workspace_record("calendar_connections", connection)

    store.atomic(save_connection)
    return status(user)


def read_busy(provider, token, start, end):
    if provider == "google":
        result = call(
            "https://www.googleapis.com/calendar/v3/freeBusy",
            token=token,
            body={
                "timeMin": start.isoformat(),
                "timeMax": end.isoformat(),
                "items": [{"id": "primary"}],
            },
        )
        calendar = result.get("calendars", {}).get("primary", {})
        if calendar.get("errors") or "busy" not in calendar:
            raise HTTPException(502, "Google did not return availability. Nothing was replaced.")
        return [BusyInterval(starts_at=b["start"], ends_at=b["end"]) for b in calendar["busy"]]
    profile = call(
        "https://graph.microsoft.com/v1.0/me?$select=mail,userPrincipalName", token=token
    )
    address = profile.get("mail") or profile.get("userPrincipalName")
    if not address:
        raise HTTPException(502, "Microsoft did not identify your work calendar")
    result = call(
        "https://graph.microsoft.com/v1.0/me/calendar/getSchedule",
        token=token,
        body={
            "schedules": [address],
            "availabilityViewInterval": 30,
            "startTime": {"dateTime": start.strftime("%Y-%m-%dT%H:%M:%S"), "timeZone": "UTC"},
            "endTime": {"dateTime": end.strftime("%Y-%m-%dT%H:%M:%S"), "timeZone": "UTC"},
        },
    )
    value = result.get("value", [])
    if len(value) != 1 or value[0].get("error") or "scheduleItems" not in value[0]:
        raise HTTPException(502, "Microsoft did not return availability. Nothing was replaced.")

    def stamp(item):
        return datetime.fromisoformat(item["dateTime"].replace("Z", "+00:00")).replace(tzinfo=UTC)

    return [
        BusyInterval(starts_at=stamp(b["start"]), ends_at=stamp(b["end"]))
        for b in value[0]["scheduleItems"]
        if b.get("status") not in ("free", "workingElsewhere")
    ]


@router.post("/{provider}/sync")
def sync(
    provider: str,
    token=Depends(oauth2_scheme),
    user=Depends(current_user),
):
    actor = UUID(user["id"])
    records = store.workspace_records("calendar_connections", user_id=actor, provider=provider)
    if not records:
        raise HTTPException(404, "Connect this calendar first")
    record = records[0]
    try:
        refresh = cipher().decrypt(record.encrypted_refresh.encode()).decode()
    except InvalidToken as error:
        raise HTTPException(409, "Calendar key changed. Disconnect and connect again.") from error
    provider_tokens = call(
        PROVIDERS[provider][1],
        form={
            "grant_type": "refresh_token",
            "refresh_token": refresh,
            "client_id": getattr(settings, f"{provider}_client_id"),
            "client_secret": getattr(settings, f"{provider}_client_secret"),
        },
    )
    if not provider_tokens.get("access_token"):
        raise HTTPException(502, "Calendar consent needs renewal. Reconnect your account.")
    start = datetime.now(UTC)
    end = start + timedelta(days=30)
    busy = read_busy(provider, provider_tokens["access_token"], start, end)

    def apply():
        current_user_token = live_actor(user, token)
        current = store.workspace_records("calendar_connections", user_id=actor, provider=provider)
        if (
            not current_user_token
            or not current
            or current[0].encrypted_refresh != record.encrypted_refresh
        ):
            raise HTTPException(409, "Calendar connection changed during sync")
        record.busy, record.synced_at, record.window_end = busy, start, end
        if provider_tokens.get("refresh_token"):
            record.encrypted_refresh = (
                cipher().encrypt(provider_tokens["refresh_token"].encode()).decode()
            )
        store.save_workspace_record("calendar_connections", record)

    store.atomic(apply)
    return {"synced_at": start, "window_end": end, "busy_count": len(busy)}


@router.delete("/{provider}", status_code=204)
def disconnect(
    provider: str,
    token=Depends(oauth2_scheme),
    user=Depends(current_user),
):
    def apply():
        actor = live_actor(user, token)
        store.delete_where("calendar_connections", user_id=UUID(actor["id"]), provider=provider)

    store.atomic(apply)
