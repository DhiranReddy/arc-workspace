import hashlib
import hmac
import json
import logging
import re
import secrets
from uuid import UUID

from fastapi import APIRouter, BackgroundTasks, Depends, Header, HTTPException, Request
from fastapi.concurrency import run_in_threadpool

from ..config import settings
from ..dependencies import (
    current_user,
    no_guest,
    project_today,
    require_project_lead,
    require_project_member,
)
from ..importer import read_csv
from ..models import (
    GitHubConnection,
    ImportPreview,
    ImportRequest,
    IntegrationStatus,
    Issue,
    PullRequestLink,
    SlackConnect,
    WorkStatus,
)
from ..notify import post_to_slack, standup_text
from ..store import store

logger = logging.getLogger(__name__)

router = APIRouter(tags=["integrations"])
MAX_GITHUB_EVENT_BYTES = 2 * 1024 * 1024


def fresh_user(user: dict[str, str]) -> dict[str, str]:
    actor = store.get_user(UUID(user["id"]))
    if not actor or actor.get("token_version", "1") != user.get("token_version", "1"):
        raise HTTPException(status_code=401, detail="Invalid or expired token")
    return actor


def available(provider: str) -> bool:
    """Whether this server holds an OAuth app for one-click connecting."""
    return bool(
        settings.public_url
        and getattr(settings, f"{provider}_client_id")
        and getattr(settings, f"{provider}_client_secret")
    )


def _status(project_id: UUID) -> IntegrationStatus:
    integrations = store.get_integrations(project_id)
    return IntegrationStatus(
        slack_oauth_available=available("slack"),
        github_oauth_available=available("github"),
        slack_connected=bool(integrations.slack_webhook_url),
        github_connected=bool(integrations.github_secret),
        sentry_connected=bool(integrations.sentry_secret),
        slack_command_connected=bool(integrations.slack_signing_secret),
    )


@router.get("/projects/{project_id}/integrations", response_model=IntegrationStatus)
def integration_status(
    project_id: UUID, user: dict[str, str] = Depends(current_user)
) -> IntegrationStatus:
    """What is connected. Never the secrets themselves."""
    require_project_member(project_id, user)
    return _status(project_id)


@router.put("/projects/{project_id}/integrations/slack", response_model=IntegrationStatus)
def connect_slack(
    project_id: UUID, payload: SlackConnect, user: dict[str, str] = Depends(no_guest)
) -> IntegrationStatus:
    def apply():
        fresh = fresh_user(user)
        require_project_lead(project_id, fresh, "connect Slack")
        integrations = store.get_integrations(project_id)
        integrations.slack_webhook_url = payload.webhook_url
        store.save_integrations(integrations)
        store.record(project_id, fresh, f"{fresh['name']} connected Slack")
        return _status(project_id)

    return store.atomic(apply)


@router.delete("/projects/{project_id}/integrations/slack", response_model=IntegrationStatus)
def disconnect_slack(
    project_id: UUID, user: dict[str, str] = Depends(current_user)
) -> IntegrationStatus:
    def apply():
        fresh = fresh_user(user)
        require_project_lead(project_id, fresh, "disconnect Slack")
        integrations = store.get_integrations(project_id)
        integrations.slack_webhook_url = None
        store.save_integrations(integrations)
        return _status(project_id)

    return store.atomic(apply)


@router.get("/projects/{project_id}/integrations/slack/standup")
def preview_standup(
    project_id: UUID, user: dict[str, str] = Depends(current_user)
) -> dict[str, str | bool]:
    """Today's standup as it would be posted to Slack, word for word, whether or
    not Slack is connected yet."""
    project = require_project_member(project_id, user)
    return {
        "text": standup_text(project, project_today(project)) or "",
        "connected": bool(store.get_integrations(project_id).slack_webhook_url),
    }


@router.post("/projects/{project_id}/integrations/slack/standup", status_code=204)
def post_standup_now(project_id: UUID, user: dict[str, str] = Depends(no_guest)) -> None:
    """Post today's standup straight away: how a lead checks the connection works."""
    fresh = fresh_user(user)
    project = require_project_lead(project_id, fresh, "post to Slack")
    webhook = store.get_integrations(project_id).slack_webhook_url
    if not webhook:
        raise HTTPException(status_code=400, detail="Connect Slack first")
    text = standup_text(project, project_today(project))
    if not text:
        raise HTTPException(status_code=400, detail="No sprint is running today")
    if not post_to_slack(webhook, text):
        raise HTTPException(status_code=502, detail="Slack did not accept the message")


@router.post("/projects/{project_id}/integrations/github", response_model=GitHubConnection)
def connect_github(
    project_id: UUID, user: dict[str, str] = Depends(no_guest)
) -> GitHubConnection:
    """Start a GitHub webhook. The secret is shown once and never again.

    Point a repository's webhook at the path returned, with this secret and the
    pull request and issue events. A merged pull request naming a story (ATL-12,
    in its title, body or branch) marks that story done; an unlinked merge waits
    in triage for a person.
    """

    def apply():
        fresh = fresh_user(user)
        require_project_lead(project_id, fresh, "connect GitHub")
        integrations = store.get_integrations(project_id)
        integrations.github_secret = secrets.token_urlsafe(32)
        store.save_integrations(integrations)
        store.record(project_id, fresh, f"{fresh['name']} connected GitHub")
        return GitHubConnection(
            secret=integrations.github_secret, webhook_path=f"/integrations/github/{project_id}"
        )

    return store.atomic(apply)


@router.delete("/projects/{project_id}/integrations/github", response_model=IntegrationStatus)
def disconnect_github(
    project_id: UUID, user: dict[str, str] = Depends(current_user)
) -> IntegrationStatus:
    def apply():
        fresh = fresh_user(user)
        require_project_lead(project_id, fresh, "disconnect GitHub")
        integrations = store.get_integrations(project_id)
        integrations.github_secret = None
        store.save_integrations(integrations)
        return _status(project_id)

    return store.atomic(apply)


@router.post("/integrations/github/{project_id}", status_code=204)
async def github_event(
    project_id: UUID,
    request: Request,
    background_tasks: BackgroundTasks,
    x_hub_signature_256: str = Header(default=""),
    x_github_event: str = Header(default=""),
) -> None:
    """A pull request naming a story shows on it, as open, merged or closed; a
    merged one also finishes the story. Unlinked merges wait in triage.

    Nobody signs in for this, so the signature is the whole of the
    authentication: the body is checked against the project's secret before
    anything in it is read.
    """
    secret = await run_in_threadpool(lambda: store.get_integrations(project_id).github_secret)
    if not secret:
        raise HTTPException(status_code=404, detail="GitHub is not connected to this project")
    body = bytearray()
    async for chunk in request.stream():
        if len(body) + len(chunk) > MAX_GITHUB_EVENT_BYTES:
            raise HTTPException(status_code=413, detail="GitHub events can be up to 2 MB")
        body.extend(chunk)
    body = bytes(body)
    expected = "sha256=" + hmac.new(secret.encode(), body, hashlib.sha256).hexdigest()
    if not hmac.compare_digest(expected, x_hub_signature_256):
        raise HTTPException(status_code=401, detail="Signature does not match")
    if x_github_event == "issues":
        # A newly opened issue waits in triage, drafted as a story.
        try:
            payload = json.loads(body)
            opened = payload["issue"]
        except (KeyError, TypeError, UnicodeDecodeError, ValueError):
            return
        if payload.get("action") == "opened" and "pull_request" not in opened:
            from .triage import take_in

            await run_in_threadpool(
                take_in,
                project_id,
                "github",
                str(opened.get("id") or opened.get("number")),
                str(opened.get("html_url") or ""),
                str(opened.get("title") or ""),
                str(opened.get("body") or ""),
                background_tasks,
            )
        return
    if x_github_event != "pull_request":
        return
    try:
        payload = json.loads(body)
        pull = payload["pull_request"]
    except (KeyError, TypeError, UnicodeDecodeError, ValueError):
        logger.warning("A GitHub pull request event could not be read")
        return
    if payload.get("action") not in ("opened", "reopened", "edited", "closed"):
        return
    merged = bool(pull.get("merged"))

    project = await run_in_threadpool(store.get_project, project_id)
    text = " ".join(
        str(part or "")
        for part in (pull.get("title"), pull.get("body"), (pull.get("head") or {}).get("ref"))
    )
    numbers = {
        int(match) for match in re.findall(rf"\b{re.escape(project.key)}-(\d+)\b", text, re.I)
    }
    login = str((pull.get("user") or {}).get("login", "")).lower()
    members = await run_in_threadpool(store.get_project_members, project)
    author = next(
        (
            member
            for member in members
            if member.github_login and member.github_login.lower() == login
        ),
        None,
    )
    sprints = await run_in_threadpool(store.get_project_sprints, project_id)
    closed_sprints = {sprint.id for sprint in sprints if sprint.closed_at}
    # A delayed webhook must not change an archived delivery record. Stories
    # carried into an open sprint (or the backlog) still receive their PRs.
    by_number = {
        issue.number: issue
        for issue in await run_in_threadpool(store.get_project_issues, project)
        if issue.sprint_id not in closed_sprints
    }
    url = str(pull.get("html_url") or "")
    matched = numbers & by_number.keys()
    if merged and not matched:
        # Finished work with no usable Arc story is still a planning signal. It
        # waits for a person in triage rather than silently disappearing or
        # creating backlog work automatically.
        from .triage import take_in

        branch = str((pull.get("head") or {}).get("ref") or "")
        details = "\n\n".join(
            part
            for part in (
                str(pull.get("body") or "").strip(),
                f"Merged from branch: {branch}" if branch else "",
            )
            if part
        )
        await run_in_threadpool(
            take_in,
            project_id,
            "github",
            "pull-request:"
            + str(
                pull.get("id")
                or pull.get("number")
                or hashlib.sha256(f"{url}\n{pull.get('title')}".encode()).hexdigest()
            ),
            url,
            f"Unlinked merged PR: {str(pull.get('title') or 'Untitled pull request')}",
            details,
            background_tasks,
        )
        return
    if not matched:
        return
    if url.startswith("https://"):
        incoming_state = (
            "merged" if merged else "closed" if pull.get("state") == "closed" else "open"
        )
        link = PullRequestLink(
            url=url,
            number=int(pull.get("number") or 0),
            title=str(pull.get("title") or "")[:200],
            state=incoming_state,
            author=login,
        )
        for number in matched:
            if issue := by_number.get(number):
                previous = next((pr for pr in issue.pull_requests if pr.url == url), None)
                # Webhooks can arrive late or be replayed. A stale opened/edited
                # event cannot undo a close; an explicit reopened event can.
                if previous and previous.state == "merged":
                    link.state = "merged"
                elif (
                    previous
                    and previous.state == "closed"
                    and payload.get("action") in ("opened", "edited")
                ):
                    link.state = "closed"
                # Its version is left alone: nobody edits this list, so it must
                # not make someone's open edit of the story look out of date.
                others = [pr for pr in issue.pull_requests if pr.url != url]
                issue.pull_requests = [link, *others][:10]
                await run_in_threadpool(store.save_issue, issue)
    if not merged:
        return
    for number in matched:
        issue = by_number.get(number)
        if not issue or issue.status is WorkStatus.DONE:
            continue
        issue.status = WorkStatus.DONE
        issue.completed_on = project_today(project)
        # Whoever merged the work owns it, if nobody had.
        if author and not issue.assignee_id:
            issue.assignee_id = author.id
        issue.version += 1
        await run_in_threadpool(store.save_issue, issue)
        await run_in_threadpool(
            store.record,
            project_id,
            None,
            f"{project.key}-{number} {issue.title} was finished by "
            f"{('@' + login) if login else 'a merged pull request'}",
            "success",
        )


@router.post("/projects/{project_id}/import", response_model=ImportPreview)
def import_stories(
    project_id: UUID, payload: ImportRequest, user: dict[str, str] = Depends(current_user)
) -> ImportPreview:
    """Read a Jira or Trello CSV into the backlog.

    `dry_run` (the default) reads the file and reports what would arrive without
    writing anything, which is what the review screen shows.
    """
    project = require_project_lead(project_id, user, "import stories")
    rows, warnings = read_csv(
        payload.csv,
        store.get_project_members(project),
        store.get_project_sprints(project_id),
    )
    if payload.dry_run or not rows:
        return ImportPreview(rows=rows, warnings=warnings)

    def apply():
        fresh = fresh_user(user)
        current = require_project_lead(project_id, fresh, "import stories")
        current_rows, current_warnings = read_csv(
            payload.csv,
            store.get_project_members(current),
            store.get_project_sprints(project_id),
        )
        for row in current_rows:
            store.add_issue(
                Issue(
                    project_id=project_id,
                    **row.model_dump(exclude={"assignee_name", "sprint_name"}),
                )
            )
        store.record(
            project_id,
            fresh,
            f"{fresh['name']} imported {len(current_rows)} "
            f"{'story' if len(current_rows) == 1 else 'stories'}",
            "success",
        )
        return ImportPreview(
            rows=current_rows, warnings=current_warnings, imported=len(current_rows)
        )

    return store.atomic(apply)
