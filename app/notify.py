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
from datetime import datetime
from uuid import UUID
from zoneinfo import ZoneInfo

from . import emailer
from .calculations import holiday_weekdays
from .models import Comment, Issue, Member, Project
from .standup import build_standup
from .store import store

logger = logging.getLogger(__name__)


def post_to_slack(webhook_url: str, text: str) -> bool:
    request = urllib.request.Request(
        webhook_url,
        data=json.dumps({"text": text}).encode(),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=10) as response:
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
    return "\n".join(lines)


def wants_email(member_id: UUID) -> bool:
    """Whether the product may email this person on its own initiative.

    Not until they have confirmed the address is theirs: anyone can sign up as
    anyone, and a team could otherwise be made to send a stranger work. That
    only matters for mail that really leaves -- without SMTP a message is a line
    in the log, which reaches nobody, so it is written as before. Accounts from
    before confirmation existed count as confirmed.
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


def email_comment(project: Project, issue: Issue, comment: Comment) -> None:
    """Tell whoever the comment concerns: the story's owner, anyone it mentions,
    and anyone who spoke on the story before -- so a question asked there is
    heard when it is answered. Never the person who wrote it."""
    why: dict[UUID, str] = {}
    for earlier in store.get_issue_comments(issue.id):
        if earlier.author_id and earlier.id != comment.id:
            why[earlier.author_id] = "replied"
    if issue.assignee_id:
        why[issue.assignee_id] = "commented on your story"
    for member_id in comment.mentions:
        why[member_id] = "mentioned you"
    author = store.get_member(comment.author_id) if comment.author_id else None
    story = f"{project.key}-{issue.number} {issue.title}" if issue.number else issue.title
    for member_id, reason in why.items():
        if member_id == comment.author_id or not wants_email(member_id):
            continue
        member = store.get_member(member_id)
        if member:
            emailer.send_comment(
                member.email,
                member.name,
                author.name if author else "A former member",
                story,
                comment.text,
                reason,
                f"/stories/{issue.id}",
            )


def email_assignments(
    project: Project, actor_id: UUID, sprint_name: str, titles_by_member: dict
) -> None:
    """Tell people about work newly on their name. Not the person who did it."""
    for member_id, titles in titles_by_member.items():
        if not titles or member_id == actor_id or not wants_email(member_id):
            continue
        member = store.get_member(member_id)
        if member:
            emailer.send_assignment(member.email, member.name, project.name, sprint_name, titles)


def run_due(now: datetime) -> list[str]:
    """Send whatever is due for every project at `now`. Returns what was sent."""
    sent = []
    for project in store.all_projects():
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


