"""A project that chooses rules only: the model writes nothing for it, even an
answer it wrote for the project before, and the choice is the leads' alone."""

from unittest.mock import patch

from fastapi.testclient import TestClient

from app import model, narrator
from app.main import app
from tests.test_review import team


def test_rules_only_stops_the_model_and_its_cached_answers() -> None:
    narrator._generate.cache_clear()
    with patch.object(model, 'configured', return_value=True), patch.object(
        model, '_ask_anthropic', return_value='Written by the model.'
    ) as asked:
        model.allow(True)
        assert narrator._generate('{"x": 1}') == 'Written by the model.'
        model.allow(False)
        assert narrator._generate('{"x": 1}') is None  # the cached text stays behind
        assert not model.available()
        model.allow(True)
        assert narrator._generate('{"x": 1}') == 'Written by the model.'
    assert asked.call_count == 1


def test_only_a_lead_changes_it_and_a_project_request_honours_it() -> None:
    client = TestClient(app)
    project, ada, grace, _ = team(client)
    path = f"/projects/{project['id']}"

    assert project['use_model'] is True
    assert client.patch(path, headers=grace, json={'use_model': False}).status_code == 403
    assert client.patch(path, headers=ada, json={'use_model': False}).json()['use_model'] is False
    with patch.object(model, 'configured', return_value=True), patch.object(
        model, '_ask_anthropic', return_value='{"title": "Model title"}'
    ) as asked:
        drafted = client.post(f'{path}/stories/draft', headers=ada, json={'idea': 'pdf invoices'})
    assert drafted.json()['generated_by'] == 'rules'
    asked.assert_not_called()
    model.allow(True)
