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
