/**
 * The work memory screen.
 *
 * A follow-up question has to carry the conversation, or "and who else?" is
 * asked in a vacuum. Extracted notes are a proposal: only what is ticked may be
 * saved, or a line someone meant to discard becomes team memory.
 */
import { beforeAll, beforeEach, expect, test, vi } from 'vitest';

const settle = async () => {
  for (let turn = 0; turn < 6; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

const sent = (method, fragment) =>
  globalThis.fetch.mock.calls
    .filter(([path, init]) => init?.method === method && String(path).includes(fragment))
    .map(([path, init]) => ({ path: String(path), body: init.body && JSON.parse(init.body) }));

const billing = {
  id: 'm1',
  kind: 'fact',
  summary: 'Only Grace can deploy the billing service',
  member_id: 'u2',
  author_id: 'u1',
  created_at: '2026-09-10T10:00:00Z',
};
const fridays = {
  id: 'm2',
  kind: 'decision',
  summary: 'No releases on Fridays',
  member_id: null,
  author_id: null,
  created_at: '2026-09-09T10:00:00Z',
};

// Mocks are restored after every test (vitest.config.js) and the page boots
// once, so each test puts the fake API back.
const mockApi = () =>
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (path, init) => ({
    ok: true,
    status: init?.method === 'DELETE' ? 204 : 200,
    json: async () => {
      const url = String(path);
      if (url.endsWith('/memory/ask')) {
        return { answer: 'Grace [1].', generated_by: 'rules', sources: [billing] };
      }
      if (url.endsWith('/memories/extract')) {
        return [
          { kind: 'fact', summary: 'Grace owns billing', member_id: 'u2' },
          { kind: 'fact', summary: 'Pizza was cold', member_id: null },
        ];
      }
      if (init?.method === 'POST' && url.endsWith('/memories')) return [];
      if (url.endsWith('/memories')) return [billing, fridays];
      if (url.endsWith('/members')) {
        return [
          { id: 'u1', name: 'Ada', capacity_hours_per_day: 8 },
          { id: 'u2', name: 'Grace', capacity_hours_per_day: 8 },
        ];
      }
      if (url.endsWith('/sprints')) return null;
      return [];
    },
  }));

beforeEach(mockApi);

beforeAll(async () => {
  localStorage.clear();
  localStorage.setItem('aas_user', JSON.stringify({ id: 'u1', name: 'Ada' }));
  localStorage.setItem('aas_token', 'token');
  localStorage.setItem('aas_project', JSON.stringify({ id: 'p1', name: 'Atlas', key: 'ATL' }));
  localStorage.setItem('aas_view', JSON.stringify('memory'));
  mockApi();
  await import('../product.js');
  await settle();
  document.querySelector('[data-memory-tab="knowledge"]').click();
  await settle();
});

const ask = async (question) => {
  document.querySelector('#memory-question').value = question;
  document.querySelector('#memory-ask-form').requestSubmit();
  await settle();
};

test('an answer shows what it came from, and a follow-up carries the conversation', async () => {
  await ask('Who can deploy billing?');
  expect(document.querySelector('.memory-a').textContent).toContain(billing.summary);

  await ask('and who else?');
  const [, second] = sent('POST', '/memory/ask');
  expect(second.body).toEqual({
    question: 'and who else?',
    history: [
      { role: 'user', content: 'Who can deploy billing?' },
      { role: 'assistant', content: 'Grace [1].' },
    ],
  });
});

test('only the ticked lines from notes become memory', async () => {
  document.querySelector('#memory-notes-text').value = '- Grace owns billing\n- Pizza was cold';
  document.querySelector('#extract-memory').click();
  await settle();

  expect(document.querySelector('.memory-proposals').textContent).toContain('about Grace');
  document.querySelector('[data-proposal="1"]').click(); // untick the pizza
  document.querySelector('#keep-proposals').click();
  await settle();

  expect(sent('POST', '/memories').filter(({ path }) => path.endsWith('/memories'))).toEqual([
    {
      path: '/projects/p1/memories',
      body: [{ kind: 'fact', summary: 'Grace owns billing', member_id: 'u2' }],
    },
  ]);
});

test('filtering by kind narrows the list, and forgetting sends the delete', async () => {
  document.querySelector('[data-memory-kind="decision"]').click();
  await settle();
  const rows = () => [...document.querySelectorAll('.memory-row strong')].map((r) => r.textContent);
  expect(rows()).toEqual(['No releases on Fridays']);
  expect(document.querySelector('.memory-row small').textContent).toContain(
    'recorded automatically',
  );

  document.querySelector('[data-forget="m2"]').click();
  await settle();

  expect(sent('DELETE', '/memories/m2')).toHaveLength(1);
  expect(rows()).toEqual([]);
});

test.each(['answer', 'extraction'])(
  'a late memory %s cannot enter a different workspace',
  async (operation) => {
    const { state, resetWorkspace } = await import('../modules/state.js');
    const original = globalThis.fetch.getMockImplementation();
    let release;
    globalThis.fetch.mockImplementation((path, init) => {
      if (String(path).endsWith(operation === 'answer' ? '/memory/ask' : '/memories/extract')) {
        return new Promise((resolve) => {
          release = () =>
            resolve({
              ok: true,
              status: 200,
              json: async () =>
                operation === 'answer'
                  ? { answer: 'OLD WORKSPACE SECRET', generated_by: 'rules', sources: [] }
                  : [{ summary: 'OLD WORKSPACE SECRET', kind: 'fact' }],
            });
        });
      }
      return original(path, init);
    });
    if (operation === 'answer') {
      await ask('What is private to this workspace?');
    } else {
      document.querySelector('#memory-notes-text').value = 'Private old workspace notes';
      document.querySelector('#extract-memory').click();
      await settle();
    }
    expect(release).toBeTypeOf('function');
    resetWorkspace();
    state.project = { id: 'other', name: 'Other', key: 'OTH' };
    release();
    await settle();
    expect(state.memoryThread).toEqual([]);
    expect(state.memoryProposals).toBeNull();
    expect(state.memoryPending).toBe('');
    expect(state.memoryExtracting).toBe(false);
  },
);
