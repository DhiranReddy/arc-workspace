"""The standup, answered in Slack: /standup what you did; what is next; what is in the way.

Each answer becomes lines in the person's journal for today, shared -- which
is what the standup view and reviews already read -- so nobody types it twice.

Slack signs every command with the app's signing secret; the signature and a
timestamp no more than five minutes old are the whole of the authentication.
Slack does not say who someone is in this product, so the first /standup from
a Slack account answers with a link that, opened while signed in, joins them.
"""

import hashlib
import hmac
import time
from urllib.parse import parse_qs
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.concurrency import run_in_threadpool

from ..auth import create_slack_link, decode_slack_link
from ..config import settings
from ..dependencies import current_user, project_today, require_project_lead, require_project_member
from ..models import IntegrationStatus, SlackCommandConnect, SlackLink, WorkEntry
from ..store import store

router = APIRouter(tags=["slack"])
MAX_SLACK_COMMAND_BYTES = 64 * 1024

USAGE = (
    "Write your standup after /standup, a line or a semicolon per thing: "
    "`/standup finished refund webhooks; starting disputes; blocked: waiting on keys`. "
    "Each goes into your journal for today, where the team's standup reads it."
)


def _reply(text: str) -> dict[str, str]:
    """Seen by the person who asked, and nobody else in the channel."""
    return {"response_type": "ephemeral", "text": text}


@router.put("/projects/{project_id}/integrations/slack-command", response_model=IntegrationStatus)
def connect_slack_command(
    project_id: UUID, payload: SlackCommandConnect, user: dict[str, str] = Depends(current_user)
) -> IntegrationStatus:
    from .integrations import _status

    require_project_lead(project_id, user, "connect Slack")
    integrations = store.get_integrations(project_id)
    integrations.slack_signing_secret = payload.signing_secret.strip()
    store.save_integrations(integrations)
    return _status(project_id)


@router.delete(
    "/projects/{project_id}/integrations/slack-command", response_model=IntegrationStatus
)
def disconnect_slack_command(
    project_id: UUID, user: dict[str, str] = Depends(current_user)
) -> IntegrationStatus:
    from .integrations import _status

    require_project_lead(project_id, user, "disconnect Slack")
    integrations = store.get_integrations(project_id)
    integrations.slack_signing_secret = None
    store.save_integrations(integrations)
    return _status(project_id)


@router.post("/integrations/slack/{project_id}/command")
async def standup_command(project_id: UUID, request: Request) -> dict[str, str]:
    secret = await run_in_threadpool(
        lambda: store.get_integrations(project_id).slack_signing_secret
    )
    if not secret:
        raise HTTPException(status_code=404, detail="Slack is not connected to this project")
    body = bytearray()
    async for chunk in request.stream():
        if len(body) + len(chunk) > MAX_SLACK_COMMAND_BYTES:
            raise HTTPException(status_code=413, detail="Slack commands can be up to 64 KB")
        body.extend(chunk)
    body = bytes(body)
    stamp = request.headers.get("x-slack-request-timestamp", "0")
    if not stamp.isdigit() or abs(time.time() - int(stamp)) > 300:
        raise HTTPException(status_code=401, detail="Too old")  # a replay, or a stale clock
    expected = (
        "v0="
        + hmac.new(secret.encode(), f"v0:{stamp}:".encode() + body, hashlib.sha256).hexdigest()
    )
    if not hmac.compare_digest(expected, request.headers.get("x-slack-signature", "")):
        raise HTTPException(status_code=401, detail="Signature does not match")

    try:
        decoded = body.decode("utf-8")
    except UnicodeDecodeError as error:
        raise HTTPException(status_code=400, detail="Slack command must be valid UTF-8") from error
    form = {key: values[0] for key, values in parse_qs(decoded).items()}
    slack_user, text = form.get("user_id", ""), form.get("text", "").strip()
    project = await run_in_threadpool(store.get_project, project_id)
    members = await run_in_threadpool(store.get_project_members, project)
    member = next(
        (
            m
            for m in members
            if slack_user and m.slack_user_id == slack_user
        ),
        None,
    )
    if member is None:
        base = settings.public_url.rstrip("/") or str(request.base_url).rstrip("/")
        link = f"{base}/slack-link?token={create_slack_link(project_id, slack_user)}"
        return _reply(
            f"First, tell {project.name} who you are: open {link} while signed in. "
            "Then /standup again."
        )
    if not text or text.lower() in ("help", "?"):
        return _reply(USAGE)
    lines = [
        part.strip(" -•")
        for chunk in text.replace("\r", "").split("\n")
        for part in chunk.split(";")
        if part.strip(" -•")
    ][:10]
    await run_in_threadpool(
        store.add_work_entries,
        [
            WorkEntry(
                project_id=project_id,
                member_id=member.id,
                day=project_today(project),
                text=line[:280],
            )
            for line in lines
        ]
    )
    return _reply(
        f"Added {len(lines)} {'line' if len(lines) == 1 else 'lines'} to your {project.name} "
        "journal for today. The standup shows them."
    )


@router.post("/slack/link")
def link_slack(payload: SlackLink, user: dict[str, str] = Depends(current_user)) -> dict[str, str]:
    """Join the Slack account in the link to whoever opens it, signed in."""
    found = decode_slack_link(payload.token)
    if not found:
        raise HTTPException(status_code=400, detail="That link has expired. Use /standup again.")
    project_id, slack_user = found
    project = require_project_member(project_id, user)
    for other in store.get_project_members(project):
        if other.slack_user_id == slack_user and str(other.id) != user["id"]:
            other.slack_user_id = ""  # one Slack account, one person
            store.add_member(other)
    member = store.get_member(UUID(user["id"]))
    member.slack_user_id = slack_user
    store.add_member(member)
    return {"project": project.name}
