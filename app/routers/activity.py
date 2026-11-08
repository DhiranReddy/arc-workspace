"""Scope-checked views of the configured durable store's metadata-only journal."""

import base64
import json
from datetime import datetime
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Response

from ..dependencies import current_user
from ..store import store
from .access import organization_for

router = APIRouter(tags=["activity"])


def decode_cursor(cursor):
    if not cursor:
        return None
    try:
        raw = base64.urlsafe_b64decode(cursor + "=" * (-len(cursor) % 4))
        at, identifier = json.loads(raw)
        at = datetime.fromisoformat(at)
        if at.tzinfo is None:
            raise ValueError("An aware timestamp is required")
        return at, str(UUID(identifier))
    except (ValueError, TypeError, UnicodeError, json.JSONDecodeError) as error:
        raise HTTPException(status_code=400, detail="Invalid activity cursor") from error


def activity_page(response, *, user, org=None, collection=None, cursor=None, limit=40):
    response.headers["Cache-Control"] = "no-store"
    before = decode_cursor(cursor)
    if not hasattr(store, "audit_page"):
        return {"items": [], "next_cursor": None, "durable": False}
    rows = store.audit_page(
        actor=UUID(user["id"]) if org is None else None,
        organization=org,
        collection=collection,
        before=before,
        limit=limit,
    )
    more = len(rows) > limit
    items = rows[:limit]
    next_cursor = None
    if more:
        last = items[-1]
        next_cursor = (
            base64.urlsafe_b64encode(json.dumps([last["at"].isoformat(), str(last["id"])]).encode())
            .decode()
            .rstrip("=")
        )
    return {"items": items, "next_cursor": next_cursor, "durable": True}


@router.get("/auth/me/activity")
def personal_activity(
    response: Response,
    collection: str | None = Query(default=None, pattern=r"^[a-z_]+$", max_length=40),
    cursor: str | None = Query(default=None, max_length=256),
    limit: int = Query(default=40, ge=1, le=100),
    user=Depends(current_user),
):
    return activity_page(response, user=user, collection=collection, cursor=cursor, limit=limit)


@router.get("/organizations/{org_id}/activity")
def organization_activity(
    org_id: UUID,
    response: Response,
    collection: str | None = Query(default=None, pattern=r"^[a-z_]+$", max_length=40),
    cursor: str | None = Query(default=None, max_length=256),
    limit: int = Query(default=40, ge=1, le=100),
    user=Depends(current_user),
):
    organization_for(org_id, user, admin=True)
    return activity_page(
        response, user=user, org=org_id, collection=collection, cursor=cursor, limit=limit
    )
