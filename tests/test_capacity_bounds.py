from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import uuid4

from app import notify
from app.models import Project
from app.store import MemoryStore
from app.workspace_models import OutboxDelivery


def test_list_routes_never_default_to_an_unbounded_limit():
    """A newly added list route must be bounded even when callers omit `limit`."""
    routers = Path("app/routers")
    offenders = []
    for path in routers.glob("*.py"):
        source = path.read_text()
        if "limit: int | None = Query(default=None" in source:
            offenders.append(str(path))
    assert offenders == []


def test_project_page_is_stable_and_bounded():
    store = MemoryStore()
    projects = [
        Project(id=uuid4(), name=f"Project {number}", key=f"P{number}", owner_id=uuid4())
        for number in range(205)
    ]
    for project in projects:
        store.save_project(project)

    first, total = store.all_projects_page(0, 100)
    second, second_total = store.all_projects_page(100, 100)
    third, third_total = store.all_projects_page(200, 100)
    assert (len(first), len(second), len(third)) == (100, 100, 5)
    assert total == second_total == third_total == 205
    assert [str(row.id) for row in first + second + third] == sorted(
        str(row.id) for row in projects
    )


def test_scheduled_projects_rotate_across_bounded_pages(monkeypatch):
    store = MemoryStore()
    projects = [
        Project(id=uuid4(), name=f"Project {number}", key=f"P{number}", owner_id=uuid4())
        for number in range(205)
    ]
    for project in projects:
        store.save_project(project)
    seen = []
    monkeypatch.setattr(notify, "store", store)
    monkeypatch.setattr(notify, "MAX_SCHEDULED_PROJECTS_PER_TICK", 100)
    monkeypatch.setattr(
        notify, "_digests", lambda now, rows: seen.extend(row.id for row in rows) or []
    )
    monkeypatch.setattr("app.action_delivery.run_action_reminders", lambda now: [])
    monkeypatch.setattr("app.delivery.drain_outbox", lambda now: [])

    start = datetime(2026, 11, 8, 0, 0, tzinfo=UTC)
    for minute in range(3):
        notify.run_due(start + timedelta(minutes=minute))

    assert len(seen) == 205
    assert set(seen) == {project.id for project in projects}


def test_due_outbox_page_never_exceeds_its_batch_and_advances():
    store = MemoryStore()
    now = datetime.now(UTC)
    rows = [
        OutboxDelivery(
            id=uuid4(),
            user_id=uuid4(),
            project_id=uuid4(),
            kind="assignment",
            actor_id=uuid4(),
            sprint="Sprint",
            issue_ids=[],
            next_attempt=now,
        )
        for _ in range(105)
    ]
    for row in rows:
        store.save_workspace_record("outbox_deliveries", row)

    first = store.due_outbox_page(now, 100)
    for row in first:
        row.sent_at = now
        store.save_workspace_record("outbox_deliveries", row)
    second = store.due_outbox_page(now, 100)

    assert len(first) == 100
    assert len(second) == 5
