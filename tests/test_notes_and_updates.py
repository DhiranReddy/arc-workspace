"""Meeting notes into stories, and the week written up for people outside the team."""

import json
from datetime import date, timedelta
from unittest.mock import patch

from fastapi.testclient import TestClient

from app.main import app
from tests.test_review import team
from tests.test_sprint_lifecycle import make_issue, make_sprint


def test_notes_become_draft_stories_leaving_out_what_the_backlog_has() -> None:
    client = TestClient(app)
    project, ada, *_ = team(client)
    base = f"/projects/{project['id']}"
    client.post(f"{base}/issues", headers=ada, json={"title": "Export invoices as PDF"})
    reply = {
        "decisions": ["Retry policy approved"],
        "follow_ups": ["Ada will confirm limits"],
        "stories": [
            {"title": "Invoice PDF export", "points": 3},
            {
                "title": "Retry failed webhooks",
                "description": "Support asked.",
                "points": 4,
                "acceptance": ["Retries three times", ""],
                "type": "nonsense",
            },
            {"title": ""},
        ],
    }

    with (
        patch("app.model.ask", return_value=json.dumps(reply)),
        patch("app.model.available", return_value=True),
    ):
        drafts = client.post(
            f"{base}/stories/from-notes",
            headers=ada,
            json={"notes": "We agreed to retry webhooks and do PDFs."},
        ).json()
    with patch("app.model.available", return_value=False):
        offline = client.post(f"{base}/stories/from-notes", headers=ada, json={"notes": "x"})

    [story] = drafts["stories"]
    assert (story["title"], story["story_points"], story["issue_type"]) == (
        "Retry failed webhooks",
        3,
        "story",
    )
    assert story["acceptance"] == ["Retries three times"]
    assert drafts["already"] == [f"{project['key']}-1 Export invoices as PDF"]
    assert drafts["decisions"] == ["Retry policy approved"]
    assert drafts["follow_ups"] == ["Ada will confirm limits"]
    assert "needs a model" in offline.json()["note"]


def test_private_one_on_one_notes_carry_a_privacy_boundary() -> None:
    client = TestClient(app)
    project, ada, *_ = team(client)
    base = f"/projects/{project['id']}"
    with (
        patch("app.model.ask", return_value=json.dumps({"decisions": ["Pair next week"]})) as asked,
        patch("app.model.available", return_value=True),
    ):
        result = client.post(
            f"{base}/stories/from-notes",
            headers=ada,
            json={"notes": "We agreed to pair next week.", "context": "private_1on1"},
        ).json()

    assert result["private"] is True
    assert result["decisions"] == ["Pair next week"]
    assert "private 1-on-1 notes" in asked.call_args.args[1]


def test_the_update_is_written_from_the_facts_and_stands_without_a_model() -> None:
    client = TestClient(app)
    project, ada, *_ = team(client)
    base = f"/projects/{project['id']}"
    today = date.today()
    sprint = make_sprint(
        client,
        ada,
        project,
        "Sprint 5",
        (today - timedelta(days=4)).isoformat(),
        (today + timedelta(days=9)).isoformat(),
        20,
    )
    make_issue(client, ada, project, sprint, "Refund webhooks", 5, status="done")
    client.post(f"{base}/issues", headers=ada, json={"title": "Dark mode"})

    with patch("app.model.ask", return_value=None):
        rules = client.post(f"{base}/stakeholder-update", headers=ada).json()
    with patch(
        "app.model.ask",
        return_value=json.dumps(
            {"subject": "Refunds are live", "body": "Hello all, refunds shipped."}
        ),
    ) as asked:
        written = client.post(f"{base}/stakeholder-update", headers=ada).json()

    assert rules["generated_by"] == "rules"
    assert "Finished this week: Refund webhooks." in rules["facts"]
    assert "Next up: Dark mode." in rules["facts"]
    assert "Sprint 5 is" in rules["facts"][0] and "25% through its work" in rules["facts"][0]
    assert all(fact in rules["body"] for fact in rules["facts"])
    assert written["subject"] == "Refunds are live"
    assert written["body"] == "Hello all, refunds shipped."
    assert "Refund webhooks" in asked.call_args.args[1]
