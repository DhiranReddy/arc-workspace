"""Tidying a backlog: likely duplicates and bare titles found by counting, and
estimates proposed by a model for a person to accept."""

import json
from unittest.mock import patch

from fastapi.testclient import TestClient

from app.main import app
from tests.test_review import team


def backlog(client, headers, base, *stories):
    return [client.post(f"{base}/issues", headers=headers, json=story).json() for story in stories]


def test_duplicates_bare_titles_and_missing_estimates_are_found() -> None:
    client = TestClient(app)
    project, ada, *_ = team(client)
    base = f"/projects/{project['id']}"
    refunds, again, _, bare, pdf = backlog(
        client,
        ada,
        base,
        {"title": "Partial refunds for card payments", "story_points": 5, "description": "x"},
        {"title": "Card payments: partial refunds", "description": "Same thing, typed twice"},
        {"title": "Fix the login page", "story_points": 2, "checklist": [{"text": "SSO"}]},
        {"title": "Export invoices as PDF", "story_points": 3},
        {"title": "Invoice PDF export", "story_points": 3, "description": "x"},
    )

    review = client.get(f"{base}/backlog/review", headers=ada).json()

    pair, plural = review["duplicates"]
    assert {story["issue_id"] for story in pair["stories"]} == {refunds["id"], again["id"]}
    assert pair["shared"] == ["card", "partial", "payment", "refund"]
    assert {story["issue_id"] for story in plural["stories"]} == {bare["id"], pdf["id"]}
    assert [story["issue_id"] for story in review["unclear"]] == [bare["id"]]
    assert [story["issue_id"] for story in review["unestimated"]] == [again["id"]]
    assert review["checked"] == 5


def test_estimates_are_checked_against_the_backlog_and_the_scale() -> None:
    client = TestClient(app)
    project, ada, *_ = team(client)
    base = f"/projects/{project['id']}"
    key = project["key"]
    known, first, second = backlog(
        client,
        ada,
        base,
        {"title": "Search", "story_points": 5},
        {"title": "Invoice PDF"},
        {"title": "Dark mode"},
    )
    reply = {
        "estimates": [
            {"key": f"{key}-{first['number']}", "points": 4, "why": "Like Search, smaller."},
            {"key": f"{key}-{known['number']}", "points": 1},  # already estimated
            {"key": f"{key}-999", "points": 3},  # no such story
            {"key": f"{key}-{second['number']}", "points": 2, "why": "She did one before."},
        ]
    }

    with (
        patch("app.model.ask", return_value=json.dumps(reply)),
        patch("app.model.available", return_value=True),
    ):
        result = client.post(f"{base}/backlog/estimate", headers=ada).json()
    with patch("app.model.available", return_value=False):
        offline = client.post(f"{base}/backlog/estimate", headers=ada).json()

    assert [
        (e["issue_id"], e["story_points"], e["expected_version"], e["why"])
        for e in result["estimates"]
    ] == [
        (first["id"], 3, first["version"], "Like Search, smaller."),
        (second["id"], 2, second["version"], ""),  # a guessed pronoun is not repeated
    ]
    assert offline["estimates"] == [] and "needs a model" in offline["note"]


def test_refinement_finds_acceptance_size_dependencies_and_skill_coverage_gaps() -> None:
    client = TestClient(app)
    project, ada, *_ = team(client)
    base = f"/projects/{project['id']}"
    acceptance, large, dependency, skills = backlog(
        client,
        ada,
        base,
        {
            "title": "Audit export",
            "description": "Finance can download the audit.",
            "story_points": 5,
        },
        {
            "title": "Replace the billing platform",
            "description": "Move billing.",
            "story_points": 13,
        },
        {
            "title": "Ship after identity migration",
            "description": "Requires the new identity service.",
            "story_points": 5,
            "checklist": [{"text": "Works"}],
        },
        {
            "title": "Tune warehouse jobs",
            "description": "Improve jobs.",
            "story_points": 5,
            "checklist": [{"text": "Faster"}],
            "labels": ["snowflake"],
        },
    )

    review = client.get(f"{base}/backlog/review", headers=ada).json()

    assert acceptance["id"] in {item["issue_id"] for item in review["missing_acceptance"]}
    assert large["id"] in {item["issue_id"] for item in review["oversized"]}
    assert dependency["id"] in {item["issue_id"] for item in review["dependency_gaps"]}
    assert skills["id"] in {item["issue_id"] for item in review["skill_gaps"]}
