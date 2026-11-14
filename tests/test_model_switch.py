"""A project that chooses rules only: the model writes nothing for it, even an
answer it wrote for the project before, and the choice is the leads' alone."""

from unittest.mock import patch
from uuid import uuid4

from fastapi.testclient import TestClient

from app import model, narrator
from app.main import app
from tests.test_review import team


def test_unscoped_background_work_defaults_to_rules_mode() -> None:
    # A new job must explicitly bind project policy before it can reach a
    # provider. `ContextVar` supplies a fresh context like a new worker/task.
    import contextvars

    def attempt():
        with patch.object(model, "_ask_anthropic", return_value="private") as asked:
            assert model.ask("system", "project content") is None
        asked.assert_not_called()

    contextvars.Context().run(attempt)


def test_rules_only_stops_the_model_and_its_cached_answers() -> None:
    narrator._generate.cache_clear()
    with (
        patch.object(model, "configured", return_value=True),
        patch.object(model, "_ask_anthropic", return_value="Written by the model.") as asked,
    ):
        model.allow(True)
        assert narrator._generate('{"x": 1}') == "Written by the model."
        model.allow(False)
        assert narrator._generate('{"x": 1}') is None  # the cached text stays behind
        assert not model.available()
        model.allow(True)
        assert narrator._generate('{"x": 1}') == "Written by the model."
    assert asked.call_count == 1


def test_only_a_lead_changes_it_and_a_project_request_honours_it() -> None:
    client = TestClient(app)
    project, ada, grace, _ = team(client)
    path = f"/projects/{project['id']}"

    assert project["use_model"] is True
    assert client.patch(path, headers=grace, json={"use_model": False}).status_code == 403
    assert client.patch(path, headers=ada, json={"use_model": False}).json()["use_model"] is False
    with (
        patch.object(model, "configured", return_value=True),
        patch.object(model, "_ask_anthropic", return_value='{"title": "Model title"}') as asked,
    ):
        drafted = client.post(f"{path}/stories/draft", headers=ada, json={"idea": "pdf invoices"})
    assert drafted.json()["generated_by"] == "rules"
    asked.assert_not_called()
    model.allow(True)


def test_model_health_records_only_project_scoped_operational_metadata() -> None:
    project_id = uuid4()
    model.allow(True, project_id)
    with (
        patch.object(model, "configured", return_value=True),
        patch.object(model, "_ask_anthropic", side_effect=["answer", None]),
    ):
        assert model.ask("system secret", "workspace secret") == "answer"
        assert model.ask("system secret", "workspace secret") is None

    recorded = model.health(project_id)
    assert recorded["calls"] == 2
    assert recorded["successes"] == 1
    assert recorded["fallbacks"] == 1
    assert recorded["average_latency_ms"] >= 0
    assert recorded["last_call_at"]
    assert set(recorded) == {
        "calls",
        "successes",
        "fallbacks",
        "average_latency_ms",
        "last_call_at",
        "scope",
    }
    model.allow(True)


def test_cached_fallbacks_retry_and_config_changes_select_fresh_entries() -> None:
    model.allow(True)
    responses = iter([None, "provider recovered"])

    @model.cached(maxsize=4)
    def transient_answer():
        return next(responses)

    assert transient_answer() is None
    assert transient_answer() == "provider recovered"

    expansions = iter([frozenset(), frozenset({"invoice"})])

    @model.cached(maxsize=4)
    def query_expansion():
        return next(expansions)

    assert query_expansion() == frozenset()
    assert query_expansion() == frozenset({"invoice"})

    @model.cached(maxsize=4)
    def model_identity():
        return model.settings.anthropic_model

    with patch.object(model.settings, "anthropic_model", "arc-model-a"):
        assert model_identity() == "arc-model-a"
    with patch.object(model.settings, "anthropic_model", "arc-model-b"):
        assert model_identity() == "arc-model-b"

    model.allow(True)


def test_rules_only_blocks_the_streaming_provider_at_the_model_boundary() -> None:
    model.allow(False, uuid4())
    with patch.object(model, "_stream_anthropic", return_value=iter(["private"])) as streamed:
        assert list(model.stream("system", "workspace")) == []
    streamed.assert_not_called()
    model.allow(True)
