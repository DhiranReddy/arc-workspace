"""The Anthropic call itself: shape, and every way it can fail.

app/planner.py and app/narrator.py are tested elsewhere with the model stubbed
out. This covers the part that stub replaces, so a wrong parameter or an
unhandled response shape is caught here rather than in production.
"""

import json
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import pytest

from app import narrator, planner


def fake_client(blocks=None, stop_reason='end_turn'):
    """A stand-in for anthropic.Anthropic that records how it was called."""
    response = SimpleNamespace(
        content=blocks if blocks is not None else [SimpleNamespace(type='text', text='ok')],
        stop_reason=stop_reason,
        stop_details=None,
    )
    client = MagicMock()
    client.messages.create.return_value = response
    return client


def call_ask(module, facts='{}', **kwargs):
    client = fake_client(**kwargs)
    with (
        patch.object(module.settings, 'anthropic_api_key', 'sk-ant-test'),
        patch('anthropic.Anthropic', return_value=client),
    ):
        result = module._ask(facts) if module is planner else module._generate(facts)
    return result, client


# -- the request ---------------------------------------------------------

def test_the_planner_asks_the_model_we_intend_with_thinking_on() -> None:
    _, client = call_ask(planner)
    sent = client.messages.create.call_args.kwargs

    assert sent['model'] == 'claude-opus-5'
    # Sizing work and matching it to people is judgement, so thinking is on.
    assert sent['thinking'] == {'type': 'adaptive'}
    assert sent['messages'] == [{'role': 'user', 'content': '{}'}]
    assert 'JSON' in sent['system']


def test_the_narrative_runs_at_low_effort_because_the_reasoning_is_done() -> None:
    narrator._generate.cache_clear()
    _, client = call_ask(narrator)
    sent = client.messages.create.call_args.kwargs

    assert sent['model'] == 'claude-opus-5'
    assert sent['output_config'] == {'effort': 'low'}


# -- reading the reply ---------------------------------------------------

def test_json_wrapped_in_a_fence_is_still_read() -> None:
    fenced = '```json\n{"assignments": []}\n```'
    result, _ = call_ask(planner, blocks=[SimpleNamespace(type='text', text=fenced)])

    assert json.loads(result) == {'assignments': []}


def test_thinking_blocks_are_not_mistaken_for_the_answer() -> None:
    blocks = [
        SimpleNamespace(type='thinking', thinking='weighing the options'),
        SimpleNamespace(type='text', text='{"assignments": []}'),
    ]
    result, _ = call_ask(planner, blocks=blocks)

    assert result == '{"assignments": []}'


@pytest.mark.parametrize('module', [planner, narrator], ids=['planner', 'narrator'])
def test_a_refusal_falls_back_rather_than_being_treated_as_content(module) -> None:
    if module is narrator:
        narrator._generate.cache_clear()
    result, _ = call_ask(module, stop_reason='refusal')

    assert result is None


@pytest.mark.parametrize('module', [planner, narrator], ids=['planner', 'narrator'])
def test_a_failed_call_falls_back_instead_of_raising(module) -> None:
    if module is narrator:
        narrator._generate.cache_clear()
    client = MagicMock()
    client.messages.create.side_effect = RuntimeError('overloaded')
    with (
        patch.object(module.settings, 'anthropic_api_key', 'sk-ant-test'),
        patch('anthropic.Anthropic', return_value=client),
    ):
        result = module._ask('{}') if module is planner else module._generate('{}')

    assert result is None


@pytest.mark.parametrize('module', [planner, narrator], ids=['planner', 'narrator'])
def test_no_api_key_means_no_call_at_all(module) -> None:
    if module is narrator:
        narrator._generate.cache_clear()
    with (
        patch.object(module.settings, 'anthropic_api_key', None),
        patch('anthropic.Anthropic') as constructor,
    ):
        result = module._ask('{}') if module is planner else module._generate('{}')

    assert result is None
    assert not constructor.called


def test_an_empty_reply_is_treated_as_no_answer() -> None:
    result, _ = call_ask(planner, blocks=[SimpleNamespace(type='text', text='   ')])
    assert result is None


def test_the_narrative_is_asked_for_once_per_distinct_sprint_state() -> None:
    """The dashboard re-renders constantly; each render must not cost a call."""
    narrator._generate.cache_clear()
    client = fake_client(blocks=[SimpleNamespace(type='text', text='All on track.')])
    with (
        patch.object(narrator.settings, 'anthropic_api_key', 'sk-ant-test'),
        patch('anthropic.Anthropic', return_value=client),
    ):
        first = narrator._generate('{"sprint": "06"}')
        again = narrator._generate('{"sprint": "06"}')
        changed = narrator._generate('{"sprint": "07"}')

    assert first == again == 'All on track.'
    assert changed == 'All on track.'
    assert client.messages.create.call_count == 2  # not 3
