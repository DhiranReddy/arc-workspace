"""The assistant: what it is shown, what it may propose, and what it says alone.

The model is replaced by a stand-in here. What is tested is everything around
it: that it is given only what the asker may see, that nothing it invents
becomes a button, and that without a model the facts still answer.
"""

from datetime import date, timedelta
from unittest.mock import patch
from uuid import UUID

from fastapi.testclient import TestClient

from app import assistant
from app.main import app
from app.store import store
from tests.test_review import team
from tests.test_sprint_lifecycle import PASSWORD, make_issue, make_sprint


def setup(client):
    project, ada, grace, grace_id = team(client)
    today = date.today().isoformat()
    start, end = date.today() - timedelta(days=7), date.today() + timedelta(days=7)
    sprint = make_sprint(client, ada, project, "Sprint 5", start.isoformat(), end.isoformat())
    refunds = make_issue(client, ada, project, sprint, "Refund webhooks", 5)
    shipped = make_issue(client, ada, project, sprint, "Shipped already", 3, status="done")
    base = f"/projects/{project['id']}"
    client.patch(f"{base}/issues/{refunds['id']}", headers=ada, json={"assignee_id": grace_id})
    entries = f"{base}/work-entries"
    client.post(entries, headers=grace, json=[{"day": today, "text": "Shared: fixed retries"}])
    client.post(
        entries,
        headers=grace,
        json=[
            {"day": today, "text": "Private: interviewing elsewhere", "shared": False},
        ],
    )
    client.post(
        entries,
        headers=ada,
        json=[
            {"day": today, "text": "My own private note", "shared": False},
        ],
    )
    return project, ada, grace, grace_id, refunds, shipped, base


def ask(client, base, headers, question, reply):
    with patch("app.model.ask", return_value=reply) as model:
        answer = client.post(f"{base}/assistant", headers=headers, json={"question": question})
    return answer, model


def test_it_is_shown_what_the_asker_may_see_and_nothing_else() -> None:
    client = TestClient(app)
    project, ada, *_, base = setup(client)

    _, model = ask(client, base, ada, "What is going on?", "All fine.")
    system, prompt = model.call_args.args[:2]

    assert "Shared: fixed retries" in prompt
    assert "My own private note" in prompt  # the asker's own
    assert "interviewing elsewhere" not in prompt  # someone else's private line
    assert "Refund webhooks" in prompt and "load" in prompt
    # Its examples use this project's key, which a model copies.
    assert f"{project['key']}-12" in system and "KEY-" not in system


def test_a_proposal_that_names_anything_invented_never_becomes_a_button() -> None:
    client = TestClient(app)
    project, ada, grace, grace_id, refunds, shipped, base = setup(client)
    key = project["key"]
    reply = (
        "Here you are.\nACTIONS: ["
        f'{{"type": "reassign", "story": "{key}-99", "to": "Grace"}},'
        f'{{"type": "reassign", "story": "{key}-{refunds["number"]}", "to": "Nobody Real"}},'
        f'{{"type": "reassign", "story": "{key}-{shipped["number"]}", "to": "Ada"}},'
        f'{{"type": "reassign", "story": "{key}-{refunds["number"]}", "to": "Grace"}}'
        "]"
    )

    answer, _ = ask(client, base, ada, "Move work around please", reply)

    # An unknown story, an unknown person, finished work, and a story already hers.
    assert answer.json()["actions"] == []


def test_a_good_proposal_is_kept_with_real_ids() -> None:
    client = TestClient(app)
    project, ada, grace, grace_id, refunds, _, base = setup(client)
    key = f"{project['key']}-{refunds['number']}"
    reply = (
        f"Ada has more room than whoever holds {key}.\nACTIONS: ["
        f'{{"type": "reassign", "story": "{key}", "to": "Ada"}},'
        '{"type": "create_story", "title": "Retry dashboard", "points": 4}]'
    )

    answer, _ = ask(client, base, ada, "Rebalance the sprint", reply)

    move, new = answer.json()["actions"]
    assert move["issue_id"] == refunds["id"] and move["assignee_id"] == project["owner_id"]
    assert new["title"] == "Retry dashboard" and new["story_points"] in (3, 5)
    assert answer.json()["sources"][0]["issue_id"] == refunds["id"]


def test_a_question_that_asks_for_no_change_gets_no_proposal() -> None:
    client = TestClient(app)
    project, ada, *_, refunds, _, base = setup(client)
    reply = 'Refunds is fine.\nACTIONS: [{"type": "create_story", "title": "Monitor things"}]'

    answer, _ = ask(client, base, ada, "Which stories are at risk?", reply)

    assert answer.json()["answer"] == "Refunds is fine."
    assert answer.json()["actions"] == []


def test_a_reply_that_is_broken_json_still_reads_as_an_answer() -> None:
    raw = '{"answer": "The story \'DEMO-9 "Payment intents" is running long.", "actions": []}'
    assert assistant._read(raw) == ('The story \'DEMO-9 "Payment intents" is running long.', [])
    assert assistant._read('```json\n{"answer": "Fenced."}\n```') == ("Fenced.", [])


def test_without_a_model_the_facts_answer_what_they_can() -> None:
    client = TestClient(app)
    project, ada, *_, base = setup(client)

    about_grace, _ = ask(client, base, ada, "What is Grace doing?", None)
    load, _ = ask(client, base, ada, "Who has room this sprint?", None)
    other, _ = ask(client, base, ada, "Write me a poem", None)

    assert "Grace" in about_grace.json()["answer"]
    assert "Shared: fixed retries" in about_grace.json()["answer"]
    assert "interviewing" not in about_grace.json()["answer"]
    assert "load" in load.json()["answer"]
    assert "once a model is connected" in other.json()["answer"]
    assert about_grace.json()["generated_by"] == "rules"


def test_stakeholder_questions_get_a_fact_only_delivery_brief_without_a_model() -> None:
    client = TestClient(app)
    project, ada, *_, refunds, _, base = setup(client)

    brief, _ = ask(client, base, ada, "What could delay the release?", None)

    assert "Stakeholder delivery brief" in brief.json()["answer"]
    assert "Refund webhooks" in brief.json()["answer"]
    assert brief.json()["sources"][0]["issue_id"] == refunds["id"]


def test_only_the_team_may_ask_and_the_ai_budget_is_shared() -> None:
    client = TestClient(app)
    project, ada, *_, base = setup(client)
    outsider = client.post(
        "/auth/signup",
        json={
            "name": "Eve",
            "email": "eve@elsewhere.com",
            "password": PASSWORD,
        },
    ).json()
    eve = {"Authorization": f"Bearer {outsider['access_token']}"}
    assert ask(client, base, eve, "Hi", "Hi")[0].status_code == 404

    user_id = store.find_user_by_email("ada@example.com")["id"]
    from app import ratelimit

    for _ in range(30):
        ratelimit.ai_budget(user_id)
    assert ask(client, base, ada, "Hi", "Hi")[0].status_code == 429
    assert UUID(user_id)


def test_a_streamed_answer_shows_its_prose_as_it_comes_and_never_its_actions() -> None:
    import json as _json

    client = TestClient(app)
    project, ada, grace, grace_id, refunds, _, base = setup(client)
    key = f"{project['key']}-{refunds['number']}"
    pieces = [
        "Ada has room; ",
        "move it to her.\nACT",
        'IONS: [{"type": "reassign", ',
        f'"story": "{key}", "to": "Ada"}}]',
    ]
    with patch("app.model.stream", return_value=iter(pieces)):
        response = client.post(
            f"{base}/assistant/stream", headers=ada, json={"question": "Rebalance please"}
        )
    events = [
        _json.loads(line.removeprefix("data: "))
        for line in response.text.splitlines()
        if line.startswith("data: ")
    ]
    *pieces_shown, done = events

    shown = "".join(event["text"] for event in pieces_shown)
    assert shown.strip() == "Ada has room; move it to her."
    assert "ACT" not in shown
    assert done["done"]["actions"][0]["issue_id"] == refunds["id"]


def test_without_a_model_the_stream_ends_with_the_facts() -> None:
    client = TestClient(app)
    project, ada, *_, base = setup(client)

    with patch("app.model.stream", return_value=iter([])):
        response = client.post(
            f"{base}/assistant/stream", headers=ada, json={"question": "What is Grace doing?"}
        )

    [done] = [line for line in response.text.splitlines() if line.startswith("data: ")]
    assert '"generated_by": "rules"' in done and "Shared: fixed retries" in done


def test_a_model_that_fails_mid_answer_ends_the_stream_rather_than_hanging_it() -> None:
    from app import model

    def breaks(*_):
        yield "Half an "
        raise RuntimeError("connection lost")

    with patch.object(model, "_stream_anthropic", breaks):
        assert list(model.stream("system", "prompt")) == ["Half an "]


def test_failed_stream_discards_partial_proposals_and_finishes_with_rules() -> None:
    import json

    client = TestClient(app)
    project, ada, *_, base = setup(client)

    def broken(*args, outcome, **kwargs):
        outcome["complete"] = False
        yield (
            'Unfinished recommendation\nACTIONS: [{"type":"create_story", "title":"Unsafe draft"}]'
        )

    with patch("app.model.stream", broken):
        response = client.post(
            f"{base}/assistant/stream", headers=ada, json={"question": "What is Grace doing?"}
        )
    events = [
        json.loads(line[6:]) for line in response.text.splitlines() if line.startswith("data: ")
    ]
    final = events[-1]["done"]
    assert final["generated_by"] == "rules"
    assert final["actions"] == []
    assert "Unfinished recommendation" not in final["answer"]
    assert "Shared: fixed retries" in final["answer"]


def test_proposals_written_as_a_list_still_count_and_guessed_pronouns_stay_off_buttons() -> None:
    client = TestClient(app)
    project, ada, grace, grace_id, refunds, _, base = setup(client)
    key = f"{project['key']}-{refunds['number']}"
    reply = (
        "Ada has the most room.\n\nACTIONS: \n"
        f'- {{"type": "reassign", "story": "{key}", "to": "Ada", "why": "She has room."}}\n'
        '- {"type": "create_story", "title": "Retry dashboard", "why": "Nobody watches retries."}'
    )

    answer, _ = ask(client, base, ada, "Move it to whoever has room", reply)

    move, new = answer.json()["actions"]
    assert move["summary"] == f"Give {key} Refund webhooks to Ada"
    assert new["summary"].endswith("-- Nobody watches retries.")
