"""The digest email: what others did, and what is still yours, on the mornings asked for."""

from datetime import UTC, datetime, timedelta
from unittest.mock import patch

from fastapi.testclient import TestClient

from app.main import app
from app.notify import run_due
from tests.test_notify import configured
from tests.test_sprint_lifecycle import make_issue, make_sprint

# Monday 28 September 2026, 03:00 UTC: 08:30 in India.
MONDAY_MORNING = datetime(2026, 9, 28, 3, 0, tzinfo=UTC)


def outbox():
    sent = []

    def deliver(to, subject, body, html=None):
        sent.append((to, subject, body))

    return sent, patch("app.emailer._deliver", side_effect=deliver)


def test_a_digest_goes_on_the_mornings_asked_for_with_others_work_and_your_own() -> None:
    client = TestClient(app)
    project, ada, grace, grace_id, base = configured(client)
    sprint = make_sprint(client, ada, project, "Sprint 7", "2026-09-21", "2026-10-02")
    mine = make_issue(client, ada, project, sprint, "Refund webhooks", 5)
    client.patch(f"{base}/issues/{mine['id']}", headers=ada, json={"assignee_id": grace_id})
    client.post(f"{base}/issues", headers=ada, json={"title": "Dark mode"})
    client.patch("/auth/me", headers=grace, json={"digest": "daily"})
    client.patch("/auth/me", headers=ada, json={"digest": "weekly"})

    sent, delivering = outbox()
    with delivering, patch("app.writer.model.ask") as asked:
        run_due(MONDAY_MORNING - timedelta(hours=1))  # 07:30: too early
        early = list(sent)
        run_due(MONDAY_MORNING)
        run_due(MONDAY_MORNING + timedelta(minutes=5))  # already sent today
        tuesday = run_due(MONDAY_MORNING + timedelta(days=1))

    assert early == []
    to_grace = [body for to, _, body in sent if to == "grace@example.com"]
    assert len(to_grace) == 2  # Monday and Tuesday
    assert "Ada added Dark mode" in to_grace[0]
    assert "Still yours in the sprint:" in to_grace[0] and "Refund webhooks" in to_grace[0]
    assert [subject for to, subject, _ in sent if to == "ada@example.com"] == [
        "Your week in Arc"
    ]  # weekly: Monday only
    assert not any("ada@example.com" in key for key in tuesday)
    asked.assert_not_called()  # the list only: no model


def test_no_digest_when_off_or_when_there_is_nothing_to_say() -> None:
    client = TestClient(app)
    project, ada, grace, grace_id, base = configured(client)
    client.patch("/auth/me", headers=grace, json={"digest": "daily"})

    sent, delivering = outbox()
    # Keep this genuinely a month after the activity even when the suite is
    # run beyond the original 2026 fixture dates. Monday also exercises the
    # daily digest's weekend-sized lookback window.
    future = datetime.now(UTC) + timedelta(days=30)
    future += timedelta(days=(-future.weekday()) % 7)
    future = future.replace(hour=3, minute=0, second=0, microsecond=0)
    with delivering:
        run_due(future)

    assert sent == []
    assert client.get("/auth/me", headers=ada).json()["digest"] == "off"
