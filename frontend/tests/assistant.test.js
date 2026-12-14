/**
 * Ask AI: a question, an answer from the workspace, and a change applied only
 * when someone presses Apply.
 */
import { beforeEach, expect, test, vi } from 'vitest';

const settle = async () => {
  for (let turn = 0; turn < 10; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

const ANSWER = {
  answer: 'Marcus Chen has the most room. ATL-12 is waiting for an owner.',
  sources: [{ issue_id: 'i12', label: 'ATL-12 Dispute handling' }],
  actions: [
    {
      kind: 'reassign',
      summary: 'Give ATL-12 Dispute handling to Marcus Chen',
      issue_id: 'i12',
      assignee_id: 'u3',
      title: null,
      description: '',
      story_points: null,
    },
  ],
  generated_by: 'Qwen2.5-7B-Instruct-4bit (local)',
};

const calls = (method, path) =>
  globalThis.fetch.mock.calls
    .filter(([url, init]) => (init?.method || 'GET') === method && String(url) === path)
    .map(([, init]) => (init?.body ? JSON.parse(init.body) : null));

beforeEach(async () => {
  localStorage.clear();
  document.body.innerHTML = '';
  localStorage.setItem('aas_user', JSON.stringify({ id: 'u1', name: 'Ada' }));
  localStorage.setItem('aas_token', 'token');
  localStorage.setItem('aas_project', JSON.stringify({ id: 'p1', name: 'Atlas', key: 'ATL' }));
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    const path = String(url);
    let body = [];
    if (path === '/projects/p1/assistant/stream') {
      return new Response(
        `data: ${JSON.stringify({ text: 'Marcus Chen ' })}\n\ndata: ${JSON.stringify({ done: ANSWER })}\n\n`,
      );
    } else if (path === '/issues/i12') {
      body = {
        id: 'i12',
        project_id: 'p1',
        sprint_id: null,
        title: 'Dispute handling',
        description: '',
        issue_type: 'story',
        story_points: 5,
        status: 'todo',
        assignee_id: null,
        blocked_by: [],
        version: 1,
        number: 12,
      };
    } else if (init?.method === 'PATCH') body = {};
    else if (/summary|narrative|standup|history/.test(path)) body = null;
    return { ok: true, status: 200, json: async () => body };
  });
  vi.resetModules();
  await import('../product.js');
  await settle();
  document.querySelector('#ask-open').click();
  await settle();
});

test('a starter question is asked, and the answer comes back marked as the AI’s', async () => {
  document.querySelector('[data-ask="Who has room this sprint?"]').click();
  await settle();

  expect(calls('POST', '/projects/p1/assistant/stream')).toEqual([
    { question: 'Who has room this sprint?', history: [] },
  ]);
  const answer = document.querySelector('.ask-turn.ai');
  expect(answer.textContent).toContain('Marcus Chen has the most room.');
  expect(
    answer.querySelector('.ask-by [title="Qwen2.5-7B-Instruct-4bit (local)"]')?.textContent,
  ).toBe('AI');
});

test('stakeholder questions are offered with a grounding promise', () => {
  const stakeholder = document.querySelector('.stakeholder-ask');
  expect(stakeholder.textContent).toContain('What could delay the release?');
  expect(stakeholder.textContent).toContain('forecasts, decisions and cited work');
});

test('a settled conversation can be cleared for a fresh question', async () => {
  document.querySelector('[data-ask="Who has room this sprint?"]').click();
  await settle();

  expect(document.querySelector('#ask-new')).not.toBeNull();
  document.querySelector('#ask-new').click();
  await settle();

  expect(document.querySelector('.ask-empty')).not.toBeNull();
  expect(document.querySelector('.ask-turn')).toBeNull();
  expect(document.activeElement.id).toBe('ask-text');
});

test('a follow-up carries the conversation so far', async () => {
  const box = document.querySelector('#ask-text');
  box.value = 'Who has room?';
  box.dispatchEvent(new Event('input'));
  box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
  await settle();
  const again = document.querySelector('#ask-text');
  again.value = 'And after them?';
  again.dispatchEvent(new Event('input'));
  document.querySelector('#ask-form').dispatchEvent(new Event('submit', { cancelable: true }));
  await settle();

  const [, second] = calls('POST', '/projects/p1/assistant/stream');
  expect(second.history.map((turn) => turn.role)).toEqual(['user', 'assistant']);
  expect(second.question).toBe('And after them?');
});

test('nothing changes until a proposal is reviewed and explicitly confirmed', async () => {
  document.querySelector('[data-ask="Who has room this sprint?"]').click();
  await settle();
  expect(calls('PATCH', '/projects/p1/issues/i12')).toEqual([]);

  document.querySelector('[data-review-proposal="1:0"]').click();
  await settle();
  expect(calls('PATCH', '/projects/p1/issues/i12')).toEqual([]);
  const review = document.querySelector('.ask-action-review');
  expect(review.textContent).toContain('Review before applying');
  expect(review.textContent).toContain('Give ATL-12 Dispute handling to Marcus Chen');
  expect(review.textContent).toContain('Human approval required');

  document.querySelector('[data-confirm-proposal="1:0"]').click();
  await settle();

  expect(calls('PATCH', '/projects/p1/issues/i12')).toEqual([{ assignee_id: 'u3' }]);
  expect(document.querySelector('.ask-applied').textContent).toBe('Applied');
});

test('a proposal review can be cancelled without changing the workspace', async () => {
  document.querySelector('[data-ask="Who has room this sprint?"]').click();
  await settle();
  document.querySelector('[data-review-proposal="1:0"]').click();
  await settle();
  document.querySelector('[data-cancel-proposal="1:0"]').click();
  await settle();

  expect(document.querySelector('.ask-action-review')).toBeNull();
  expect(document.querySelector('[data-review-proposal="1:0"]')).not.toBeNull();
  expect(calls('PATCH', '/projects/p1/issues/i12')).toEqual([]);
});

test('a story the answer names opens in its panel', async () => {
  document.querySelector('[data-ask="Who has room this sprint?"]').click();
  await settle();
  document.querySelector('[data-open-story="i12"]').click();
  await settle();

  expect(document.querySelector('#issue-title').value).toBe('Dispute handling');
  expect(document.querySelector('#assistant')).toBeNull();
});

test('the answer shows as it is written, then settles into the checked one', async () => {
  let push;
  globalThis.fetch.mockImplementationOnce(
    async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            push = (event) =>
              event
                ? controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`))
                : controller.close();
          },
        }),
      ),
  );
  document.querySelector('[data-ask="Who has room this sprint?"]').click();
  await settle();
  expect(document.querySelector('.ask-turn.thinking')).not.toBeNull();

  push({ text: 'Marcus Chen has ' });
  await settle();
  push({ text: 'the most room.' });
  await settle();
  expect(document.querySelector('#ask-live').textContent).toBe('Marcus Chen has the most room.');
  expect(document.querySelector('[data-review-proposal]')).toBeNull(); // nothing to review yet

  push({ done: ANSWER });
  push(null);
  await settle();
  expect(document.querySelector('#ask-live')).toBeNull();
  expect(document.querySelector('#assistant').textContent).toContain(ANSWER.answer);
  expect(document.querySelector('[data-review-proposal]')).not.toBeNull();
});

test('Stop interrupts an answer and excludes the partial answer from the next question', async () => {
  let signal;
  const cancel = vi.fn();
  globalThis.fetch.mockImplementationOnce(async (_, init) => {
    signal = init.signal;
    return new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('data: {"text":"Unfinished idea"}\n\n'));
        },
        cancel,
      }),
    );
  });
  document.querySelector('[data-ask="Who has room this sprint?"]').click();
  await settle();
  expect(document.querySelector('#ask-live').textContent).toBe('Unfinished idea');
  document.querySelector('#ask-stop').click();
  await settle();

  expect(signal.aborted).toBe(true);
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(document.querySelector('#assistant').textContent).toContain('Incomplete answer');
  expect(document.querySelector('[data-review-proposal]')).toBeNull();
  expect(document.querySelector('#ask-stop')).toBeNull();
  document.querySelector('#ask-text').value = 'Try another question';
  document.querySelector('#ask-text').dispatchEvent(new Event('input', { bubbles: true }));
  document
    .querySelector('#ask-form')
    .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await settle();
  const requests = calls('POST', '/projects/p1/assistant/stream');
  expect(requests).toHaveLength(2);
  expect(requests[1].history.every((turn) => !turn.content.includes('Unfinished idea'))).toBe(true);
});

test('closing the assistant cancels generation and keeps the panel closed', async () => {
  let signal;
  globalThis.fetch.mockImplementationOnce((_, init) => {
    signal = init.signal;
    return new Promise(() => {});
  });
  document.querySelector('[data-ask="Who has room this sprint?"]').click();
  await settle();
  document.querySelector('#ask-close').click();
  await settle();
  expect(signal.aborted).toBe(true);
  expect(document.querySelector('#assistant')).toBeNull();
});
