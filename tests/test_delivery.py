from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest

from app import delivery, emailer
from app.models import Issue, Member, Project
from app.store import store


def setup_assignment():
    actor = Member(name="Ada", email="ada@example.com")
    owner = Member(name="Grace", email="grace@example.com")
    project = Project(name="Atlas", key="ATL", owner_id=actor.id, member_ids=[actor.id, owner.id])
    issue = Issue(project_id=project.id, title="Recover checkout", assignee_id=owner.id)
    for member in (actor, owner):
        store.add_member(member)
        store.add_user(
            {
                "id": str(member.id),
                "name": member.name,
                "email": member.email,
                "email_verified": "1",
                "email_notifications": "1",
            }
        )
    store.add_project(project)
    store.add_issue(issue)
    return actor, owner, project, issue


def test_assignment_intent_is_stable_and_retries_after_worker_failure(monkeypatch):
    actor, owner, project, issue = setup_assignment()
    event_id = uuid4()
    now = datetime.now(UTC) + timedelta(seconds=1)

    store.atomic(
        lambda: delivery.queue_assignments(
            project, actor.id, "Sprint 8", {owner.id: [issue]}, event_id
        )
    )
    # The same committed request cannot add another message.
    store.atomic(
        lambda: delivery.queue_assignments(
            project, actor.id, "Sprint 8", {owner.id: [issue]}, event_id
        )
    )
    assert len(store.workspace_records("outbox_deliveries")) == 1

    attempts = []
    monkeypatch.setattr(emailer, "delivers", lambda: True)

    def unavailable(*args):
        attempts.append(args)
        raise TimeoutError("SMTP unavailable")

    monkeypatch.setattr(emailer, "_deliver", unavailable)
    assert delivery.drain_outbox(now) == []
    assert len(attempts) == 1
    # Backoff and the released lease prevent a busy retry loop.
    assert delivery.drain_outbox(now + timedelta(minutes=1)) == []
    assert len(attempts) == 1

    monkeypatch.setattr(emailer, "_deliver", lambda *args: attempts.append(args))
    assert delivery.drain_outbox(now + timedelta(minutes=3))
    assert len(attempts) == 2
    assert delivery.drain_outbox(now + timedelta(hours=1)) == []
    [saved] = store.workspace_records("outbox_deliveries")
    assert saved.sent_at is not None and saved.attempts == 2


def test_assignment_intent_rolls_back_with_the_domain_transaction():
    actor, owner, project, issue = setup_assignment()

    def fail_after_queueing():
        delivery.queue_assignments(
            project, actor.id, "Sprint 8", {owner.id: [issue]}, uuid4()
        )
        raise RuntimeError("domain commit failed")

    with pytest.raises(RuntimeError, match="domain commit failed"):
        store.atomic(fail_after_queueing)

    assert store.workspace_records("outbox_deliveries") == []
    assert store.get_notifications(owner.id) == (0, [])


def test_unsubscribed_assignment_is_settled_without_sending(monkeypatch):
    actor, owner, project, issue = setup_assignment()
    user = store.get_user(owner.id)
    user["email_notifications"] = "0"
    store.add_user(user)
    delivery.queue_assignments(project, actor.id, "Sprint 8", {owner.id: [issue]}, uuid4())
    sent = []
    monkeypatch.setattr(emailer, "delivers", lambda: True)
    monkeypatch.setattr(emailer, "_deliver", lambda *args: sent.append(args))

    assert delivery.drain_outbox() == []
    assert sent == []
    assert store.workspace_records("outbox_deliveries")[0].sent_at is not None


def test_missing_smtp_keeps_committed_email_pending(monkeypatch):
    actor, owner, project, issue = setup_assignment()
    delivery.queue_assignments(project, actor.id, "Sprint 8", {owner.id: [issue]}, uuid4())
    attempts = []
    monkeypatch.setattr(emailer, "delivers", lambda: False)
    monkeypatch.setattr(emailer, "_deliver", lambda *args: attempts.append(args))

    assert delivery.drain_outbox() == []
    [pending] = store.workspace_records("outbox_deliveries")
    assert pending.attempts == 0 and pending.sent_at is None and not attempts

    monkeypatch.setattr(emailer, "delivers", lambda: True)
    assert delivery.drain_outbox()
    [sent] = store.workspace_records("outbox_deliveries")
    assert sent.sent_at is not None and sent.attempts == 1 and len(attempts) == 1


def test_worker_crash_before_settlement_reclaims_after_lease_expiry(monkeypatch):
    actor, owner, project, issue = setup_assignment()
    delivery.queue_assignments(project, actor.id, "Sprint 8", {owner.id: [issue]}, uuid4())
    now = datetime.now(UTC) + timedelta(seconds=1)
    monkeypatch.setattr(emailer, "delivers", lambda: True)

    def crash_before_acceptance(*_args):
        raise SystemExit("worker stopped before SMTP")

    monkeypatch.setattr(emailer, "_deliver", crash_before_acceptance)
    with pytest.raises(SystemExit, match="worker stopped"):
        delivery.drain_outbox(now)
    [leased] = store.workspace_records("outbox_deliveries")
    assert leased.attempts == 1 and leased.sent_at is None
    assert leased.lease_until == now + timedelta(minutes=2)
    assert delivery.drain_outbox(now + timedelta(minutes=1)) == []

    sent = []
    monkeypatch.setattr(emailer, "_deliver", lambda *args: sent.append(args))
    assert delivery.drain_outbox(now + timedelta(minutes=3))
    [settled] = store.workspace_records("outbox_deliveries")
    assert len(sent) == 1 and settled.sent_at is not None and settled.lease_until is None


def test_crash_after_smtp_acceptance_can_duplicate_after_lease_expiry(monkeypatch):
    actor, owner, project, issue = setup_assignment()
    delivery.queue_assignments(project, actor.id, "Sprint 8", {owner.id: [issue]}, uuid4())
    now = datetime.now(UTC) + timedelta(seconds=1)
    accepted = []
    monkeypatch.setattr(emailer, "delivers", lambda: True)

    def accepted_then_crash(*args):
        accepted.append(args)
        raise SystemExit("worker stopped after SMTP accepted")

    monkeypatch.setattr(emailer, "_deliver", accepted_then_crash)
    with pytest.raises(SystemExit, match="after SMTP"):
        delivery.drain_outbox(now)
    assert len(accepted) == 1

    monkeypatch.setattr(emailer, "_deliver", lambda *args: accepted.append(args))
    assert delivery.drain_outbox(now + timedelta(minutes=3))
    assert len(accepted) == 2  # SMTP is at-least-once across this crash window.


def test_exhausted_delivery_is_visible_and_can_be_explicitly_replayed(monkeypatch):
    actor, owner, project, issue = setup_assignment()
    delivery.queue_assignments(project, actor.id, "Sprint 8", {owner.id: [issue]}, uuid4())
    [queued] = store.workspace_records("outbox_deliveries")
    now = datetime.now(UTC) + timedelta(seconds=1)
    attempts = []
    monkeypatch.setattr(emailer, "delivers", lambda: True)

    def unavailable(*args):
        attempts.append(args)
        raise TimeoutError("SMTP unavailable")

    monkeypatch.setattr(emailer, "_deliver", unavailable)
    at = now
    for delay in (0, 3, 8, 17, 34):
        at = now + timedelta(minutes=delay)
        delivery.drain_outbox(at)
    assert len(attempts) == delivery.MAX_ATTEMPTS
    [failed] = delivery.failed_deliveries()
    assert failed.id == queued.id and failed.attempts == delivery.MAX_ATTEMPTS
    assert failed.failed_at == at and delivery.drain_outbox(at + timedelta(days=1)) == []
    assert delivery.failed_deliveries(1)[0].id == queued.id

    replay_at = at + timedelta(minutes=1)
    assert delivery.replay_failed(queued.id, replay_at)
    assert not delivery.replay_failed(queued.id, replay_at)
    [requeued] = store.workspace_records("outbox_deliveries")
    assert requeued.failed_at is None and requeued.attempts == 0
    assert requeued.next_attempt == replay_at

    monkeypatch.setattr(emailer, "_deliver", lambda *_args: None)
    assert delivery.drain_outbox(replay_at)
    [settled] = store.workspace_records("outbox_deliveries")
    assert settled.sent_at is not None and settled.attempts == 1
