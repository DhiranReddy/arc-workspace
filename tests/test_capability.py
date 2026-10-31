"""Assignment capability comes from source records, never model prose or spare time."""

import json
from datetime import date
from unittest.mock import patch
from uuid import uuid4

import pytest

from app.capability import capability_matches, terms
from app.models import Issue, Member, Sprint, WorkStatus
from app.planner import build_plan

TODAY = date(2026, 10, 30)
SPRINT = Sprint(
    project_id=uuid4(),
    name="Evidence",
    start_date=date(2026, 11, 2),
    end_date=date(2026, 11, 13),
    committed_story_points=20,
)


def member(name, skills="", hours=8):
    return Member(
        name=name, email=f"{name.lower()}@example.com", skills=skills, capacity_hours_per_day=hours
    )


def story(title="PostgreSQL recovery", **changes):
    return Issue(
        project_id=SPRINT.project_id, sprint_id=SPRINT.id, title=title, story_points=3, **changes
    )


def plan(members, current, finished=(), response=None):
    with patch("app.planner._ask", return_value=json.dumps(response) if response else None):
        return build_plan(SPRINT, members, [], [], current, TODAY, finished=finished)


def test_no_capability_evidence_means_no_recommendation_even_with_spare_capacity():
    result = plan([member("Free")], [story()])
    assert result.assignments == []
    assert "No recorded skills or completed work match" in result.unplanned[0].reason


def test_a_smaller_capacity_specialist_is_chosen_over_an_unmatched_idle_person():
    specialist, idle = member("Ada", "Postgres", hours=4), member("Free", "React")
    result = plan([idle, specialist], [story()])
    assert result.assignments[0].assignee_id == specialist.id
    assert result.assignments[0].match_evidence == ["Matching recorded skill: postgres"]


def test_a_full_specialist_does_not_push_work_onto_a_person_with_unrelated_skills():
    specialist, idle = member("Ada", "Postgres", hours=1), member("Free", "React")
    result = plan([idle, specialist], [story()])
    assert result.assignments == []
    assert "No matched owner has" in result.unplanned[0].reason


def test_rules_offer_backups_only_when_they_have_their_own_source_match():
    ada, grace, idle = (
        member("Ada", "Postgres"),
        member("Grace", "Postgres"),
        member("Free", "React"),
    )
    result = plan([ada, grace, idle], [story()])
    assignment = result.assignments[0]
    assert {assignment.assignee_id, assignment.alternatives[0].assignee_id} == {ada.id, grace.id}
    assert assignment.alternatives[0].match_evidence == ["Matching recorded skill: postgres"]


def test_rules_prefer_stronger_source_matches_before_comparing_free_capacity():
    specialist = member("Ada", "Postgres, recovery", hours=4)
    adjacent = member("Other", "Postgres", hours=8)
    assert plan([adjacent, specialist], [story()]).assignments[0].assignee_id == specialist.id


def test_unmatched_capacity_cannot_hide_the_matched_owners_large_story_reserve_exception():
    specialist, idle = member("Ada", "Postgres"), member("Free", "React", hours=16)
    large = story()
    large.story_points = 13
    result = plan([specialist, idle], [large])
    assert result.assignments[0].assignee_id == specialist.id
    assert result.assignments[0].estimated_hours == 78


def test_a_completed_project_story_supports_a_candidate_without_declared_skills():
    ada, other = member("Ada"), member("Other")
    past = story("Postgres failover", status=WorkStatus.DONE, assignee_id=ada.id)
    result = plan([ada, other], [story()], [past])
    assert result.assignments[0].assignee_id == ada.id
    assert result.assignments[0].confidence == "low"
    assert result.assignments[0].match_evidence == ["Completed related story: Postgres failover"]


@pytest.mark.parametrize("invalid", ["foreign", "unfinished", "split", "future", "different_owner"])
def test_ineligible_history_cannot_supply_the_missing_match(invalid):
    ada = member("Ada")
    past = story(status=WorkStatus.DONE, assignee_id=ada.id)
    if invalid == "foreign":
        past.project_id = uuid4()
    elif invalid == "unfinished":
        past.status = WorkStatus.IN_PROGRESS
    elif invalid == "split":
        past.split_into = [uuid4()]
    elif invalid == "future":
        past.completed_on = date(2026, 12, 1)
    else:
        past.assignee_id = uuid4()
    assert plan([ada], [story()], [past]).assignments == []


def test_invented_model_evidence_does_not_make_an_unqualified_person_eligible():
    ada = member("Ada", "React")
    current = story()
    result = plan(
        [ada],
        [current],
        response={
            "assignments": [
                {
                    "issue_id": str(current.id),
                    "assignee_id": str(ada.id),
                    "points": 3,
                    "reason": "Certified Postgres expert",
                    "confidence": "high",
                    "evidence": ["Delivered ten Postgres migrations"],
                }
            ]
        },
    )
    assert result.assignments == []
    assert result.unplanned[0].issue_id == current.id


def test_displayed_model_reasons_and_confidence_are_replaced_by_source_facts():
    ada = member("Ada", "Postgres")
    current = story()
    result = plan(
        [ada],
        [current],
        response={
            "assignments": [
                {
                    "issue_id": str(current.id),
                    "assignee_id": str(ada.id),
                    "points": 3,
                    "reason": "Nobel prize winner",
                    "confidence": "high",
                    "evidence": ["Invented award"],
                }
            ]
        },
    )
    assignment = result.assignments[0]
    assert assignment.reason == "Matches recorded skills."
    assert assignment.match_evidence == ["Matching recorded skill: postgres"]
    assert assignment.confidence == "medium"


def test_a_fabricated_backup_is_not_offered_even_when_the_primary_matches():
    ada, grace = member("Ada", "Postgres"), member("Grace", "React")
    current = story()
    result = plan(
        [ada, grace],
        [current],
        response={
            "assignments": [
                {
                    "issue_id": str(current.id),
                    "assignee_id": str(ada.id),
                    "points": 3,
                    "alternatives": [
                        {
                            "assignee_id": str(grace.id),
                            "reason": "Postgres",
                            "evidence": ["Invented Postgres history"],
                        }
                    ],
                }
            ]
        },
    )
    assert result.assignments[0].alternatives == []


@pytest.mark.parametrize(
    "skills,title",
    [
        ("No Postgres experience", "Postgres recovery"),
        ("Hasn't used Postgres", "Postgres recovery"),
        ("Doesn’t know Postgres", "Postgres recovery"),
        ("Cannot use Postgres", "Postgres recovery"),
        ("Java", "JavaScript onboarding"),
        ("Software engineering, work experience", "Implement a new feature"),
        ("Available with free capacity", "Available work"),
        ("C++", "C# memory profiling"),
        ("Postgres", "Recovery without Postgres"),
    ],
)
def test_negation_generic_words_and_similar_technology_names_do_not_create_matches(skills, title):
    assert capability_matches(story(title), [member("Ada", skills)], []) == {}


def test_common_technology_aliases_match_without_destroying_technology_names():
    assert terms("PostgreSQL Postgres") == {"postgres"}
    assert terms("Node.js NodeJS") == {"nodejs"}
    assert terms("JavaScript JS") == {"js"}
    assert terms("Redis Kubernetes CSS") == {"redis", "kubernetes", "css"}
