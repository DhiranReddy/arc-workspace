"""Messages that leave the product: email to a person, a post to the team's Slack.

Both are sent on a schedule -- the standup each morning, the journal reminder
each evening -- by `run_due`, which the app runs every minute. Every scheduled
message is claimed in the store before it is sent, so a restart, a slow tick or
a second server never sends one twice.
"""

import json
import logging
import re
import urllib.request
from collections import Counter
from datetime import datetime, timedelta
from uuid import UUID
from zoneinfo import ZoneInfo

from . import emailer
from .calculations import holiday_weekdays
from .models import (
    Comment,
    Issue,
    Member,
    Notification,
    NotificationKind,
    Project,
    WorkStatus,
)
from .outbound_http import open_without_redirects
from .standup import build_standup
from .store import store
from .writer import digest

logger = logging.getLogger(__name__)


def post_to_slack(webhook_url: str, text: str) -> bool:
    request = urllib.request.Request(
        webhook_url,
        data=json.dumps({"text": text}).encode(),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with open_without_redirects(
            request, timeout=10, allowed_hosts={"hooks.slack.com"}
        ) as response:
            return 200 <= response.status < 300
    except Exception:
        logger.warning("Posting to Slack failed", exc_info=True)
        return False


def standup_text(project: Project, today) -> str | None:
    """The day's standup as a Slack message, or None when no sprint is running."""
    sprint = next(
        (
            sprint
            for sprint in store.get_project_sprints(project.id)
            if not sprint.closed_at and sprint.start_date <= today <= sprint.end_date
        ),
        None,
    )
    if not sprint:
        return None
    report = build_standup(
        sprint=sprint,
        members=store.get_project_members(project),
        issues=store.get_sprint_issues(sprint.id),
        work_logs=store.get_sprint_work_logs(sprint),
        project_issues=store.get_project_issues(project),
        today=today,
        journal=store.get_project_work_entries(project.id, sprint.start_date, today),
    )
    lines = [
        f"*Standup for {sprint.name}* since {report.since:%a %d %b} -- "
        f"{report.points_left} points and {report.days_left} working days left"
    ]
    for person in report.people:
        parts = []
        if person.finished:
            parts.append("finished " + ", ".join(person.finished))
        if person.noted:
            parts.append("noted " + "; ".join(person.noted))
        if person.in_flight:
            parts.append("working on " + ", ".join(person.in_flight))
        if person.blocked:
            parts.append(
                "waiting on "
                + "; ".join(f"{b.title} ({', '.join(b.waiting_on)})" for b in person.blocked)
            )
        lines.append(f"• *{person.member_name}*: " + ("; ".join(parts) or "nothing recorded"))
    if report.ownerless_in_flight:
        lines.append("In flight with no owner: " + ", ".join(report.ownerless_in_flight))
    if store.get_integrations(project.id).slack_signing_secret:
        lines.append("_Add yours with /standup what you did; what is next; what is in the way._")
    return "\n".join(lines)


def wants_email(member_id: UUID) -> bool:
    """Whether the product may email this person on its own initiative.

    Not until they have confirmed the address is theirs: anyone can sign up as
    anyone, and a team could otherwise be made to send a stranger work. That
    only matters for mail that really leaves -- without a provider a message is
    a line in the log, which reaches nobody, so it is written as before.
    Accounts from before confirmation existed count as confirmed.
    """
    user = store.get_user(member_id)
    return (
        bool(user)
        and user.get("email_notifications", "1") == "1"
        and (user.get("email_verified", "1") == "1" or not emailer.delivers())
    )


def mentioned(text: str, members: list[Member]) -> list[UUID]:
    """Who a comment @mentions: by full name, or by first name where that is
    unambiguous on the team. An email address is not a mention."""
    lowered = text.lower()
    firsts = Counter(member.name.split()[0].lower() for member in members if member.name.split())
    found = []
    for member in members:
        full = member.name.lower().strip()
        if not full:
            continue
        names = [full] + ([full.split()[0]] if firsts[full.split()[0]] == 1 else [])
        if any(re.search(rf"(?<![\w.])@{re.escape(name)}\b", lowered) for name in names):
            found.append(member.id)
    return found


def _story(project: Project, issue: Issue) -> str:
    return f"{project.key}-{issue.number} {issue.title}" if issue.number else issue.title


def tell_comment(project: Project, issue: Issue, comment: Comment) -> None:
    """Tell whoever the comment concerns: the story's owner, anyone it mentions,
    and anyone who spoke on the story before -- so a question asked there is
    heard when it is answered. Never the person who wrote it.

    Everyone concerned gets it in the app; those who want email get that too.
    """
    why: dict[UUID, tuple[NotificationKind, str]] = {}
    for earlier in store.get_issue_comments(issue.id):
        if earlier.author_id and earlier.id != comment.id:
            why[earlier.author_id] = (NotificationKind.REPLY, "replied")
    if issue.assignee_id:
        why[issue.assignee_id] = (NotificationKind.COMMENT, "commented on your story")
    for member_id in comment.mentions:
        why[member_id] = (NotificationKind.MENTION, "mentioned you")
    why.pop(comment.author_id, None)
    author_member = store.get_member(comment.author_id) if comment.author_id else None
    author = author_member.name if author_member else "A former member"
    story = _story(project, issue)
    excerpt = comment.text if len(comment.text) <= 200 else comment.text[:200].rstrip() + "…"
    store.add_notifications(
        [
            Notification(
                user_id=member_id,
                project_id=project.id,
                issue_id=issue.id,
                kind=kind,
                title=f"{author} {reason} on {story}",
                excerpt=excerpt,
            )
            for member_id, (kind, reason) in why.items()
        ]
    )
    for member_id, (_, reason) in why.items():
        member = store.get_member(member_id)
        if member and wants_email(member_id):
            emailer.send_comment(
                member.email,
                member.name,
                author,
                story,
                comment.text,
                reason,
                f"/stories/{issue.id}",
            )


def tell_assigned(
    project: Project, actor_id: UUID, sprint_name: str, issues_by_member: dict
) -> None:
    """Tell people about work newly on their name. Not the person who did it."""
    actor = store.get_member(actor_id)
    for member_id, issues in issues_by_member.items():
        if not issues or member_id == actor_id:
            continue
        store.add_notifications(
            [
                Notification(
                    user_id=member_id,
                    project_id=project.id,
                    issue_id=issue.id,
                    kind=NotificationKind.ASSIGNED,
                    title=f"{actor.name if actor else 'Someone'} put {_story(project, issue)} "
                    f"on your name in {sprint_name}",
                )
                for issue in issues
            ]
        )
        member = store.get_member(member_id)
        if member and wants_email(member_id):
            emailer.send_assignment(
                member.email,
                member.name,
                project.name,
                sprint_name,
                [issue.title for issue in issues],
            )


MAX_SCHEDULED_PROJECTS_PER_TICK = 100


def run_due(now: datetime) -> list[str]:
    """Process a fair, bounded project slice and return what was sent."""
    sent = []
    projects, total = store.all_projects_page(0, MAX_SCHEDULED_PROJECTS_PER_TICK)
    if total > MAX_SCHEDULED_PROJECTS_PER_TICK:
        pages = (total + MAX_SCHEDULED_PROJECTS_PER_TICK - 1) // MAX_SCHEDULED_PROJECTS_PER_TICK
        page = int(now.timestamp() // 60) % pages
        projects, _ = store.all_projects_page(
            page * MAX_SCHEDULED_PROJECTS_PER_TICK, MAX_SCHEDULED_PROJECTS_PER_TICK
        )
    for project in projects:
        local = now.astimezone(ZoneInfo(project.timezone))
        if local.weekday() >= 5:
            continue
        today, clock = local.date(), local.strftime("%H:%M")

        if project.standup_post_time and clock >= project.standup_post_time:
            webhook = store.get_integrations(project.id).slack_webhook_url
            key = f"standup:{project.id}:{today}"
            if webhook and store.claim(key):
                text = standup_text(project, today)
                if text and post_to_slack(webhook, text):
                    sent.append(key)

        if project.journal_reminder_time and clock >= project.journal_reminder_time:
            sent.extend(_remind(project, today))
    sent.extend(_digests(now, projects))
    from .action_delivery import run_action_reminders
    from .delivery import drain_outbox

    sent.extend(run_action_reminders(now))
    sent.extend(drain_outbox(now))
    from .routers.account import sweep_guests

    sweep_guests(now)
    return sent


def _remind(project: Project, today) -> list[str]:
    holidays = store.get_project_holidays(project)
    reminded = []
    for member in store.get_project_members(project):
        if holiday_weekdays(today, today, holidays, member.id) >= 1:
            continue  # away all day
        if store.get_member_work_entries(project.id, member.id, today, today):
            continue
        if not wants_email(member.id):
            continue
        # Claimed per person, not per project: someone on two projects was
        # getting told twice on the same evening to write up the same day.
        key = f"journal:{member.id}:{today}"
        if not store.claim(key):
            continue
        emailer.send_journal_reminder(member.email, member.name, project.name)
        reminded.append(key)
    return reminded


# When digests go out, in the timezone of the person's first project.
DIGEST_AT = "08:00"


def _digests(now: datetime, projects: list[Project] | None = None) -> list[str]:
    """Each person's summary of what changed, on the mornings they asked for.

    Only the list: no model is asked, so a digest to everyone costs nothing but
    the mail. Nothing is sent when nothing changed and nothing is theirs.
    """
    sent, seen = [], set()
    for project in projects if projects is not None else store.all_projects():
        for member_id in project.member_ids:
            if member_id in seen:
                continue
            seen.add(member_id)
            user = store.get_user(member_id)
            how = user.get("digest", "off") if user else "off"
            if how == "off" or not wants_email(member_id):
                continue
            local = now.astimezone(ZoneInfo(project.timezone))
            if local.weekday() >= 5 or local.strftime("%H:%M") < DIGEST_AT:
                continue
            if how == "weekly" and local.weekday() != 0:
                continue
            key = f"digest:{member_id}:{local.date()}"
            if not store.claim(key):
                continue
            # Since the last one: a day, the weekend on a Monday, or a week.
            days = 7 if how == "weekly" else 3 if local.weekday() == 0 else 1
            sections = _digest_sections(user, now - timedelta(days=days), now)
            if sections:
                emailer.send_digest(
                    user["email"],
                    user["name"],
                    "Your week in Arc" if how == "weekly" else "What changed since yesterday",
                    sections,
                )
                sent.append(key)
    return sent


def _digest_sections(user: dict[str, str], since: datetime, at: datetime) -> list[str]:
    me = UUID(user["id"])
    sections = []
    for project in store.get_user_projects(me):
        happened = digest(project, user, since, summarise=False)
        # Use the scheduler tick rather than the wall clock. Besides making a
        # delayed tick accurate, this keeps the digest's activity window and
        # its notion of the running sprint on the same instant.
        today = at.astimezone(ZoneInfo(project.timezone)).date()
        running = [
            sprint
            for sprint in store.get_project_sprints(project.id)
            if not sprint.closed_at and sprint.start_date <= today <= sprint.end_date
        ]
        mine = [
            issue
            for sprint in running
            for issue in store.get_sprint_issues(sprint.id)
            if issue.assignee_id == me and issue.status is not WorkStatus.DONE
        ]
        if not happened.count and not mine:
            continue
        lines = [project.name, "=" * len(project.name)]
        if happened.count:
            lines.append(
                f"{happened.count} {'thing' if happened.count == 1 else 'things'} happened:"
            )
            lines += [f"  - {item}" for item in happened.items]
            if happened.count > len(happened.items):
                lines.append(f"  and {happened.count - len(happened.items)} more")
        if mine:
            lines.append("Still yours in the sprint:")
            lines += [f"  - {_story(project, issue)}" for issue in mine[:8]]
        sections.append("\n".join(lines))
    return sections


def _remind(project: Project, today) -> list[str]:
    holidays = store.get_project_holidays(project)
    reminded = []
    for member in store.get_project_members(project):
        if holiday_weekdays(today, today, holidays, member.id) >= 1:
            continue  # away all day
        if store.get_member_work_entries(project.id, member.id, today, today):
            continue
        if not wants_email(member.id):
            continue
        # Claimed per person, not per project: someone on two projects was
        # getting told twice on the same evening to write up the same day.
        key = f"journal:{member.id}:{today}"
        if not store.claim(key):
            continue
        emailer.send_journal_reminder(member.email, member.name, project.name)
        reminded.append(key)
    return reminded
