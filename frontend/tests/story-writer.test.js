/**
 * The story writer fills the form for a person to change; Split proposes
 * smaller stories and replaces the original only when told to.
 */
import { beforeEach, expect, test, vi } from 'vitest';

const settle = async () => {
  for (let turn = 0; turn < 10; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

let draft;
let epics;
const issueCreates = [];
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
  draft = {
    title: 'Invoice PDF download',
    description: 'Customers keep a record.',
    acceptance: ['Pick an invoice', 'Download a PDF'],
    story_points: 3,
    issue_type: 'feature',
    generated_by: 'Qwen2.5-7B-Instruct-4bit (local)',
  };
  epics = [];
  issueCreates.length = 0;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    const path = String(url);
    let body = [];
    if (path === '/projects/p1/stories/draft') body = draft;
    else if (path === '/projects/p1/epics') body = epics;
    else if (path === '/projects/p1/issues' && init?.method === 'POST') {
      issueCreates.push(JSON.parse(init.body));
    } else if (path === '/projects/p1/issues/big/split') {
      body = {
        parts: [
          { title: 'Card payments', description: 'Cards first.', story_points: 5 },
          { title: 'Refunds', description: '', story_points: 3 },
        ],
        generated_by: 'Qwen2.5-7B-Instruct-4bit (local)',
        note: '',
      };
    } else if (path.endsWith('/sprints/s1/issues')) {
      body = [
        {
          id: 'big',
          sprint_id: 's1',
          title: 'Payments',
          description: '',
          issue_type: 'story',
          story_points: 13,
          status: 'todo',
          assignee_id: null,
          blocked_by: [],
          version: 1,
          number: 4,
        },
      ];
    } else if (path.endsWith('/sprints')) {
      body = [
        {
          id: 's1',
          project_id: 'p1',
          name: 'S1',
          goal: '',
          start_date: '2020-01-01',
          end_date: '2099-12-31',
          committed_story_points: 20,
          closed_at: null,
        },
      ];
    } else if (/summary|narrative|standup|history/.test(path)) body = null;
    return { ok: true, status: init?.method === 'DELETE' ? 204 : 200, json: async () => body };
  });
  vi.resetModules();
  await import('../product.js');
  await settle();
  document.querySelector('[data-view="work"]').click();
  await settle();
});

test('a title becomes a whole story, filled in for a person to change', async () => {
  document.querySelector('#new-issue').click();
  await settle();
  const form = document.querySelector('#modal-form').elements;
  form.title.value = 'pdf invoices';
  document.querySelector('#write-story').click();
  await settle();

  expect(calls('POST', '/projects/p1/stories/draft')).toEqual([{ idea: 'pdf invoices' }]);
  expect(form.title.value).toBe('Invoice PDF download');
  expect(form.description.value).toBe('Customers keep a record.');
  // Acceptance criteria arrive as the checklist, to be ticked off.
  expect(form.checklist.value).toBe('Pick an invoice\nDownload a PDF');
  expect(form.story_points.value).toBe('3');
  expect(form.issue_type.value).toBe('feature');
  // Nothing is saved by writing it.
  expect(calls('POST', '/projects/p1/issues')).toEqual([]);
});

test('without a model the form is left alone and says why', async () => {
  draft = {
    title: 'pdf invoices',
    description: '',
    acceptance: [],
    story_points: 0,
    issue_type: 'story',
    generated_by: 'rules',
  };
  document.querySelector('#new-issue').click();
  await settle();
  const form = document.querySelector('#modal-form').elements;
  form.title.value = 'pdf invoices';
  document.querySelector('#write-story').click();
  await settle();

  expect(document.querySelector('#write-note').textContent).toContain('needs a model');
  expect(form.description.value).toBe('');
});

test('a new story can be assigned to an epic', async () => {
  epics = [
    { id: 'e1', name: 'Payments' },
    { id: 'e2', name: 'Accessibility' },
  ];
  await import('../modules/sync.js').then(({ syncProjectFromApi }) => syncProjectFromApi());
  await settle();
  document.querySelector('#new-issue').click();
  await settle();

  const form = document.querySelector('#modal-form');
  form.elements.epic_id.value = 'e1';
  form.elements.title.value = 'Prevent duplicate payment submissions';
  form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await settle();

  expect(issueCreates).toHaveLength(1);
  expect(issueCreates[0]).toMatchObject({
    title: 'Prevent duplicate payment submissions',
    epic_id: 'e1',
  });
});

test('a split adds the pieces where the original was, and removes it only if told to', async () => {
  document.querySelector('[data-issue="big"]').click();
  await settle();
  document.querySelector('#split-issue').click();
  await settle();

  expect([...document.querySelectorAll('.split-parts b')].map((b) => b.textContent)).toEqual([
    'Card payments',
    'Refunds',
  ]);
  document.querySelector('#split-apply').click();
  await settle();

  expect(
    calls('POST', '/projects/p1/issues').map((body) => [
      body.title,
      body.sprint_id,
      body.story_points,
    ]),
  ).toEqual([
    ['Card payments', 's1', 5],
    ['Refunds', 's1', 3],
  ]);
  expect(calls('DELETE', '/projects/p1/issues/big')).toEqual([null]);
});
