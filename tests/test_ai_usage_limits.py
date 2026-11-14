from uuid import uuid4

import pytest
from fastapi import HTTPException

from app import model
from app.config import settings
from app.store import MongoStore, store


def test_scope_usage_reserves_a_durable_daily_token_ceiling(monkeypatch) -> None:
    scope_id = uuid4()
    monkeypatch.setattr(settings, "ai_scope_daily_requests", 2)
    monkeypatch.setattr(settings, "ai_scope_daily_reserved_tokens", 25)

    first = store.reserve_ai_usage(scope_id, "organization", input_chars=16, max_output_tokens=10)
    store.settle_ai_usage(scope_id, "organization", success=True, elapsed=0.125)

    assert first.scope_id == scope_id
    assert first.requests == 1
    assert first.reserved_tokens == 14
    assert first.input_chars == 16
    persisted = store.workspace_records("ai_usage", scope_id=scope_id)
    assert len(persisted) == 1
    assert persisted[0].successes == 1
    assert persisted[0].total_latency_ms == 125

    with pytest.raises(HTTPException) as blocked:
        store.reserve_ai_usage(scope_id, "organization", input_chars=16, max_output_tokens=10)

    assert blocked.value.status_code == 429
    assert "token allowance" in str(blocked.value.detail)


def test_scope_request_ceiling_is_atomic(monkeypatch) -> None:
    scope_id = uuid4()
    monkeypatch.setattr(settings, "ai_scope_daily_requests", 1)
    monkeypatch.setattr(settings, "ai_scope_daily_reserved_tokens", 1000)

    store.reserve_ai_usage(scope_id, "project", input_chars=4, max_output_tokens=10)
    with pytest.raises(HTTPException) as blocked:
        store.reserve_ai_usage(scope_id, "project", input_chars=4, max_output_tokens=10)

    assert blocked.value.status_code == 429
    assert store.workspace_records("ai_usage", scope_id=scope_id)[0].requests == 1


def test_model_call_records_scope_usage_without_prompt_content(monkeypatch) -> None:
    project_id, organization_id = uuid4(), uuid4()
    monkeypatch.setattr(settings, "anthropic_api_key", "test-key")
    monkeypatch.setattr(settings, "ai_scope_daily_requests", 5)
    monkeypatch.setattr(settings, "ai_scope_daily_reserved_tokens", 1000)
    monkeypatch.setattr(model, "_ask_anthropic", lambda *args, **kwargs: "answer")
    model.allow(True, project_id, organization_id)

    assert model.ask("private system", "private prompt", max_tokens=20) == "answer"

    row = store.workspace_records("ai_usage", scope_id=organization_id)[0]
    assert row.scope_type == "organization"
    assert row.requests == row.successes == 1
    assert row.fallbacks == 0
    assert not hasattr(row, "prompt")
    assert not hasattr(row, "answer")


def test_scope_concurrency_limit_rejects_an_extra_call(monkeypatch) -> None:
    scope = ("organization", str(uuid4()))
    monkeypatch.setattr(settings, "ai_scope_max_concurrent_calls", 1)

    model._acquire_scope_slot(scope)
    try:
        with pytest.raises(HTTPException) as blocked:
            model._acquire_scope_slot(scope)
        assert blocked.value.status_code == 429
        assert blocked.value.headers["Retry-After"] == "1"
    finally:
        model._release_scope_slot(scope)


def test_mongo_store_declares_a_scope_and_day_usage_index() -> None:
    assert MongoStore.indexes["ai_usage"] == ["scope_id", "day"]
