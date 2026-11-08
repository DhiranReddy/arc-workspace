"""Never release generated memory output after its authority or evidence changes."""

from unittest.mock import patch
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.models import Memory, MemoryAnswer, MemoryCreate
from app.store import store
from tests.test_sprint_lifecycle import workspace


@pytest.mark.parametrize("operation", ["ask", "extract"])
@pytest.mark.parametrize("change", ["logout", "policy"])
def test_generation_rechecks_session_and_ai_policy(operation, change):
    client = TestClient(app)
    headers, project = workspace(client)
    path = "memory/ask" if operation == "ask" else "memories/extract"
    payload = (
        {"question": "What did we decide?"} if operation == "ask" else {"text": "Deploy daily"}
    )

    def generate(*_args):
        if change == "logout":
            assert client.post("/auth/logout", headers=headers).status_code == 204
        else:
            current = store.get_project(UUID(project["id"]))
            current.use_model = not current.use_model
            store.save_project(current)
        if operation == "ask":
            return MemoryAnswer(answer="WITHHELD", sources=[], generated_by="rules")
        return [MemoryCreate(summary="WITHHELD")]

    seam = "answer" if operation == "ask" else "extract"
    with patch(f"app.routers.memory.{seam}", side_effect=generate):
        response = client.post(f"/projects/{project['id']}/{path}", headers=headers, json=payload)
    assert response.status_code == (401 if change == "logout" else 409)
    assert "WITHHELD" not in response.text


@pytest.mark.parametrize("change", ["delete", "replace", "foreign"])
def test_answer_does_not_return_removed_changed_or_foreign_evidence(change):
    client = TestClient(app)
    headers, project = workspace(client)
    source = Memory(project_id=UUID(project["id"]), summary="Deploy daily")
    store.add_memories([source])

    def generate(*_args):
        snapshot = source.model_copy(deep=True)
        store.delete_memory(source.id)
        if change != "delete":
            replacement = source.model_copy(deep=True)
            if change == "replace":
                replacement.summary = "Deploy weekly instead"
            else:
                replacement.project_id = uuid4()
            store.add_memories([replacement])
        return MemoryAnswer(answer="WITHHELD [1]", sources=[snapshot], generated_by="rules")

    with patch("app.routers.memory.answer", side_effect=generate):
        response = client.post(
            f"/projects/{project['id']}/memory/ask",
            headers=headers,
            json={"question": "When do we deploy?"},
        )
    assert response.status_code == 409
    assert "WITHHELD" not in response.text
    if change == "delete":
        # A fresh retry uses the current records instead of the removed source.
        response = client.post(
            f"/projects/{project['id']}/memory/ask",
            headers=headers,
            json={"question": "When do we deploy?"},
        )
        assert response.status_code == 200
        assert response.json()["sources"] == []


def test_extraction_withholds_proposals_about_a_removed_teammate():
    client = TestClient(app)
    headers, project = workspace(client)
    removed = uuid4()
    current = store.get_project(UUID(project["id"]))
    current.member_ids.append(removed)
    store.save_project(current)

    def generate(*_args):
        current = store.get_project(UUID(project["id"]))
        current.member_ids.remove(removed)
        store.save_project(current)
        return [MemoryCreate(summary="WITHHELD", member_id=removed)]

    with patch("app.routers.memory.extract", side_effect=generate):
        response = client.post(
            f"/projects/{project['id']}/memories/extract",
            headers=headers,
            json={"text": "A teammate owns deployment"},
        )
    assert response.status_code == 409
    assert "WITHHELD" not in response.text
