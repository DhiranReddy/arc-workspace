"""Small held-out retrieval benchmark for the current deterministic memory search.

The cases deliberately use wording shared by distractors so a change to ranking,
stemming, name indexing or tie-breaking has a measurable regression signal.
This evaluates retrieval, not model answer quality or production corpus recall.
"""

from datetime import UTC, datetime, timedelta

from app import memory
from app.models import Memory


def _note(summary: str, day: int = 0) -> Memory:
    return Memory(
        project_id="00000000-0000-0000-0000-000000000001",
        summary=summary,
        created_at=datetime(2026, 1, 1, tzinfo=UTC) + timedelta(days=day),
    )


CASES = (
    ("Who owns billing reconciliation?", "Maya reconciles the billing ledger each month"),
    ("How do we restore the database?", "Database recovery uses the nightly snapshot"),
    ("Where are feature flags configured?", "Feature flag defaults live in the web configuration"),
    ("What is our release rollback process?", "Release rollback deploys the previous image"),
    ("Who handles customer escalations?", "Customer escalations go to the support rotation"),
    ("How are receipts approved?", "Receipt approval requires a manager's review"),
    ("What runs the background queue?", "Background jobs are processed by the worker queue"),
    ("How do we rotate credentials?", "Credential rotation updates the integration secret"),
)


def _corpus():
    target_notes = [_note(target, day=index) for index, (_, target) in enumerate(CASES)]
    # Hard negatives reuse one query term but do not contain its actual answer.
    distractors = [
        _note("Billing reports are reviewed on Friday"),
        _note("Database dashboards show replication health"),
        _note("Feature documentation describes the release checklist"),
        _note("Release notes are drafted before a sprint ends"),
        _note("Customer feedback is summarized in the weekly journal"),
        _note("Receipt images are retained with expense records"),
        _note("Background metrics show queue latency"),
        _note("Credentials are stored outside the project notes"),
    ]
    unrelated = [_note(f"Team social event number {index}") for index in range(24)]
    return target_notes + distractors + unrelated, target_notes


def test_held_out_memory_queries_retrieve_the_expected_source_in_top_three():
    corpus, targets = _corpus()
    ranks = []
    for (question, _), target in zip(CASES, targets, strict=True):
        results = memory.relevant(corpus, question, {}, limit=3)
        rank = next((index for index, item in enumerate(results, 1) if item.id == target.id), None)
        ranks.append(rank)

    recall_at_3 = sum(rank is not None for rank in ranks) / len(ranks)
    reciprocal_rank = sum(1 / rank for rank in ranks if rank is not None) / len(ranks)
    assert recall_at_3 >= 0.875, {"ranks": ranks, "recall@3": recall_at_3}
    assert reciprocal_rank >= 0.75, {"ranks": ranks, "mrr": reciprocal_rank}


def test_equal_relevance_uses_newest_record_and_results_are_bounded():
    old = _note("Release rollback deploys the previous image", day=0)
    new = _note("Release rollback deploys the previous image", day=1)
    filler = [_note(f"Release housekeeping note {index}") for index in range(20)]

    result = memory.relevant([old, new, *filler], "How do we rollback a release?", {}, limit=2)

    assert len(result) <= 2
    assert result[:2] == [new, old]

