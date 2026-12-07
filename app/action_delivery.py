"""Opt-in, quiet-hour-aware daily reminders with durable leases and retries.

Email delivery is at-least-once: a crash after the provider accepts mail but
before the commit can duplicate a reminder. No email contents contain feedback
or titles.
"""

import logging
from datetime import timedelta
from zoneinfo import ZoneInfo

from . import emailer
from .store import store
from .workspace import identity
from .workspace_models import ActionDelivery

logger = logging.getLogger(__name__)
MAX_ACTION_REMINDERS_PER_TICK = 100


def quiet(prefs, now):
    hour = now.astimezone(ZoneInfo(prefs.timezone)).hour
    if prefs.quiet_start == prefs.quiet_end:
        return True
    if prefs.quiet_start < prefs.quiet_end:
        return prefs.quiet_start <= hour < prefs.quiet_end
    return hour >= prefs.quiet_start or hour < prefs.quiet_end


def run_action_reminders(now):
    from .notify import wants_email
    from .routers.workspace import actions

    if not emailer.delivers():
        return []
    sent = []
    preferences, total = store.workspace_records_page(
        "work_preferences", 0, MAX_ACTION_REMINDERS_PER_TICK
    )
    if total > MAX_ACTION_REMINDERS_PER_TICK:
        pages = (total + MAX_ACTION_REMINDERS_PER_TICK - 1) // MAX_ACTION_REMINDERS_PER_TICK
        page = int(now.timestamp() // 60) % pages
        preferences, _ = store.workspace_records_page(
            "work_preferences", page * MAX_ACTION_REMINDERS_PER_TICK, MAX_ACTION_REMINDERS_PER_TICK
        )
    for prefs in preferences:
        actor = prefs.user_id
        local = now.astimezone(ZoneInfo(prefs.timezone))
        user = store.get_user(actor)
        if (
            not prefs.reminders
            or quiet(prefs, now)
            or local.weekday() >= 5
            or not user
            or not wants_email(actor)
        ):
            continue
        today = local.date().isoformat()
        unread = sum(not i["read"] for i in actions(actor, user))
        if not unread:
            continue
        delivery_id = identity(actor, f"reminder:{today}")

        def acquire():
            row = next(iter(store.workspace_records("action_deliveries", id=delivery_id)), None)
            row = row or ActionDelivery(id=delivery_id, user_id=actor, day=today, next_attempt=now)
            if (
                row.sent_at
                or row.attempts >= 5
                or row.next_attempt > now
                or (row.lease_until and row.lease_until > now)
            ):
                return None
            row.attempts += 1
            row.lease_until = now + timedelta(minutes=2)
            return store.save_workspace_record("action_deliveries", row)

        row = store.atomic(acquire)
        if not row:
            continue
        success = False
        try:
            emailer._deliver(
                user["email"],
                "Your Arc action inbox",
                f"You have {unread} unseen updates in Arc.\n\n"
                f"Open your workspace: {settings_url()}\n\n"
                "Turn reminders off in Your rhythm. Private content stays inside Arc.",
            )
            success = True
        except Exception:
            logger.warning("Action reminder delivery failed; queued for retry")

        def settle():
            found = store.workspace_records("action_deliveries", id=delivery_id)
            if not found or found[0].attempts != row.attempts:
                return
            current = found[0]
            current.lease_until = None
            current.next_attempt = now + timedelta(minutes=min(60, 2**row.attempts))
            if success:
                current.sent_at = now
            store.save_workspace_record("action_deliveries", current)

        store.atomic(settle)
        if success:
            sent.append(f"actions:{actor}:{today}")
    return sent


def settings_url():
    from .config import settings

    return settings.frontend_url or settings.public_url or "your team's Arc address"
