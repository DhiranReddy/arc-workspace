"""Durable, privacy-bounded delivery of effects committed with product writes.

Email delivery is necessarily at-least-once: a process can die after the
provider accepts mail and before `sent_at` commits. Leases prevent ordinary duplicate workers;
stable outbox IDs prevent duplicate requests from creating duplicate intent.
"""

import logging
from datetime import UTC, datetime, timedelta
from uuid import NAMESPACE_URL, UUID, uuid5

from . import emailer
from .store import store
from .workspace_models import OutboxDelivery

logger = logging.getLogger(__name__)
MAX_ATTEMPTS = 5
MAX_OUTBOX_PER_TICK = 100


def assignment_id(event_id: UUID, member_id: UUID) -> UUID:
    return uuid5(NAMESPACE_URL, f"arc:assignment:{event_id}:{member_id}")


def queue_assignments(project, actor_id, sprint, issues_by_member, event_id) -> None:
    """Commit in-app notifications and mail intent in the caller's transaction."""
    from .models import Notification, NotificationKind
    from .notify import _story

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
                    f"on your name in {sprint}",
                )
                for issue in issues
            ]
        )
        delivery = OutboxDelivery(
            id=assignment_id(event_id, member_id),
            user_id=member_id,
            project_id=project.id,
            kind="assignment",
            actor_id=actor_id,
            sprint=sprint,
            issue_ids=[issue.id for issue in issues],
        )
        # A replay has the same deterministic ID and payload. Replacing it is
        # harmless inside the original transaction and cannot create two jobs.
        store.save_workspace_record("outbox_deliveries", delivery)


def drain_outbox(now: datetime | None = None) -> list[str]:
    now = now or datetime.now(UTC)
    # Keep committed intent pending until a delivery channel is configured.
    # emailer.send_assignment intentionally no-ops without a provider, which must
    # not be mistaken for provider acceptance by this durable queue.
    if not emailer.delivers():
        return []
    sent = []
    for candidate in store.due_outbox_page(now, MAX_OUTBOX_PER_TICK):
        delivery_id = candidate.id

        def acquire():
            rows = store.workspace_records("outbox_deliveries", id=delivery_id)
            if not rows:
                return None
            row = rows[0]
            if (
                row.sent_at
                or row.failed_at
                or row.attempts >= MAX_ATTEMPTS
                or row.next_attempt > now
                or (row.lease_until and row.lease_until > now)
            ):
                return None
            row.attempts += 1
            row.lease_until = now + timedelta(minutes=2)
            return store.save_workspace_record("outbox_deliveries", row)

        row = store.atomic(acquire)
        if not row:
            continue
        success = False
        terminal = False
        try:
            success, terminal = _deliver(row)
        except Exception:
            logger.warning("Outbox delivery failed; queued for retry", exc_info=True)

        def settle():
            rows = store.workspace_records("outbox_deliveries", id=delivery_id)
            if not rows or rows[0].attempts != row.attempts:
                return
            current = rows[0]
            current.lease_until = None
            current.next_attempt = now + timedelta(minutes=min(60, 2**row.attempts))
            if success or terminal:
                current.sent_at = now
            elif current.attempts >= MAX_ATTEMPTS:
                current.failed_at = now
                logger.error("Outbox delivery exhausted retries: %s", current.id)
            store.save_workspace_record("outbox_deliveries", current)

        store.atomic(settle)
        if success:
            sent.append(str(row.id))
    return sent


def failed_deliveries(limit: int = 200) -> list[OutboxDelivery]:
    if not 1 <= limit <= 1000:
        raise ValueError("limit must be between 1 and 1000")
    failures = [
        row for row in store.workspace_records("outbox_deliveries") if row.failed_at is not None
    ]
    return sorted(failures, key=lambda row: row.failed_at or row.next_attempt, reverse=True)[:limit]


def replay_failed(delivery_id: UUID, now: datetime | None = None) -> bool:
    """Requeue one exhausted mail item after an explicit operator decision."""
    now = now or datetime.now(UTC)

    def replay():
        rows = store.workspace_records("outbox_deliveries", id=delivery_id)
        if not rows or rows[0].failed_at is None:
            return False
        row = rows[0]
        row.attempts = 0
        row.failed_at = None
        row.lease_until = None
        row.next_attempt = now
        store.save_workspace_record("outbox_deliveries", row)
        return True

    return store.atomic(replay)


def _deliver(row: OutboxDelivery) -> tuple[bool, bool]:
    from .notify import wants_email

    user = store.get_user(row.user_id)
    project = store.get_project(row.project_id)
    if not user or not project or not wants_email(row.user_id):
        return False, True
    issues = [store.get_issue(issue_id) for issue_id in row.issue_ids]
    titles = [issue.title for issue in issues if issue and issue.project_id == row.project_id]
    if not titles:
        return False, True
    emailer.send_assignment(user["email"], user["name"], project.name, row.sprint, titles)
    return True, False
