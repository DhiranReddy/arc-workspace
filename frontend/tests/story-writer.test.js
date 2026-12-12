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
let sourceIssue;
let failNextSplit = false;
let holdRefetch = false;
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
  failNextSplit = false;
  holdRefetch = false;
  sourceIssue = {
    id: 'big',
    project_id: 'p1',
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
  };
  issueCreates.length = 0;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    const path = String(url);
    let body = [];
    if (path === '/issues/big') body = sourceIssue;
    else if (path === '/projects/p1/stories/draft') body = draft;
    else if (path === '/projects/p1/epics') body = epics;
    else if (path === '/projects/p1/issues' && init?.method === 'POST') {
      const sent = JSON.parse(init.body);
      issueCreates.push(sent);
      holdRefetch = true;
      body = { ...sent, id: 'new', status: 'todo', blocked_by: [], version: 1, number: 5 };
    } else if (holdRefetch && path.endsWith('/sprints/s1/issues')) {
      return new Promise(() => {}); // the refetch never lands: the board must not need it
    } else if (path === '/projects/p1/issues/big/split' && failNextSplit) {
      failNextSplit = false;
      return {
        ok: false,
        status: 503,
        json: async () => ({ detail: 'Split service unavailable' }),
      };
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

test('an AI response does not replace edits made while it was writing', async () => {
  document.querySelector('#new-issue').click();
  const form = document.querySelector('#modal-form').elements;
  let finish;
  const original = globalThis.fetch.getMockImplementation();
  globalThis.fetch.mockImplementation((url, init) =>
    String(url).endsWith('/stories/draft')
      ? new Promise((resolve) => {
          finish = resolve;
        })
      : original(url, init),
  );
  form.title.value = 'Invoices';
  document.querySelector('#write-story').click();
  form.description.value = 'My carefully written scope';
  finish({ ok: true, status: 200, json: async () => draft });
  await settle();
  expect(form.description.value).toBe('My carefully written scope');
  expect(form.title.value).toBe('Invoices');
  expect(document.querySelector('#write-note').textContent).toContain('left intact');
});

test('an old AI request cannot update a newly opened story form', async () => {
  document.querySelector('#new-issue').click();
  let finish;
  const original = globalThis.fetch.getMockImplementation();
  globalThis.fetch.mockImplementation((url, init) =>
    String(url).endsWith('/stories/draft')
      ? new Promise((resolve) => {
          finish = resolve;
        })
      : original(url, init),
  );
  document.querySelector('#modal-form').elements.title.value = 'Old idea';
  document.querySelector('#write-story').click();
  document.querySelector('#close-modal').click();
  document.querySelector('#new-issue').click();
  const current = document.querySelector('#modal-form').elements;
  current.title.value = 'New idea';
  document.querySelector('[data-points="8"]').click();
  finish({ ok: true, status: 200, json: async () => draft });
  await settle();
  expect(current.title.value).toBe('New idea');
  expect(current.description.value).toBe('');
  expect(current.story_points.value).toBe('8');
  expect(document.querySelector('[data-points="8"]').classList.contains('active')).toBe(true);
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

test('a reviewed split is submitted as one versioned operation, never separate creates and deletes', async () => {
  document.querySelector('[data-issue="big"]').click();
  await settle();
  document.querySelector('#split-issue').click();
  await settle();

  expect(
    [...document.querySelectorAll('[data-split-field="title"]')].map((input) => input.value),
  ).toEqual(['Card payments', 'Refunds']);
  document.querySelector('#split-apply').click();
  await settle();

  const [operation] = calls('POST', '/projects/p1/issues/big/split/apply');
  expect(operation).toMatchObject({
    expected_version: 1,
    keep_original: false,
    parts: [
      { title: 'Card payments', description: 'Cards first.', story_points: 5 },
      { title: 'Refunds', description: '', story_points: 3 },
    ],
  });
  expect(operation.operation_id).toMatch(/^[0-9a-f-]{36}$/);
  expect(calls('POST', '/projects/p1/issues')).toEqual([]);
  expect(calls('DELETE', '/projects/p1/issues/big')).toEqual([]);
});

test('a failed split proposal stays in the drawer and can be retried', async () => {
  document.querySelector('[data-issue="big"]').click();
  await settle();
  failNextSplit = true;
  document.querySelector('#split-issue').click();
  await settle();

  expect(document.querySelector('.split [role="alert"]').textContent).toContain(
    'Split service unavailable',
  );
  expect(document.querySelector('#split-retry').textContent).toBe('Retry split proposal');
  expect(document.querySelector('#issue-title').value).toBe('Payments');
  expect(calls('POST', '/projects/p1/issues/big/split/apply')).toEqual([]);

  document.querySelector('#split-retry').click();
  await settle();

  expect(document.querySelectorAll('[data-split-field="title"]')).toHaveLength(2);
  expect(document.querySelector('.split [role="alert"]')).toBeNull();
  expect(calls('POST', '/projects/p1/issues/big/split/apply')).toEqual([]);
});

test('a saved split restores edits and keep-original choice, then requires acknowledgment of source changes', async () => {
  document.querySelector('[data-issue="big"]').click();
  await settle();
  document.querySelector('#split-issue').click();
  await settle();
  const title = document.querySelector('[data-split-field="title"]');
  title.value = 'My edited replacement';
  title.dispatchEvent(new Event('input'));
  document.querySelector('#split-keep').click();
  document.querySelector('#split-cancel').click();
  sourceIssue.version = 2;
  sourceIssue.description = 'New scope from a teammate';
  document.querySelector('[data-resume-review="big"]').click();
  await settle();
  expect(document.querySelector('[data-split-field="title"]').value).toBe('My edited replacement');
  expect(document.querySelector('#split-keep').checked).toBe(true);
  expect(document.querySelector('#split-apply').disabled).toBe(true);
  expect(document.querySelector('.split .story-conflict-note').textContent).toContain(
    'New scope from a teammate',
  );
  document.querySelector('#split-use-latest').click();
  document.querySelector('#confirmation-accept').click();
  await settle();
  expect(document.querySelector('#split-apply').disabled).toBe(false);
  expect(calls('POST', '/projects/p1/issues/big/split/apply')).toHaveLength(0);
  document.querySelector('#split-apply').click();
  await settle();
  expect(calls('POST', '/projects/p1/issues/big/split/apply')[0]).toMatchObject({
    expected_version: 2,
    keep_original: true,
  });
});

test('a missing source still permits reading and copying the saved split without applying it', async () => {
  document.querySelector('[data-issue="big"]').click();
  await settle();
  document.querySelector('#split-issue').click();
  await settle();
  document.querySelector('#split-cancel').click();
  const original = fetch.getMockImplementation();
  fetch.mockImplementation((url, init) =>
    String(url) === '/issues/big'
      ? Promise.resolve({
          ok: false,
          status: 404,
          json: async () => ({ detail: 'Story not found' }),
        })
      : original(url, init),
  );
  document.querySelector('[data-resume-review="big"]').click();
  await settle();
  expect(document.querySelector('#modal').textContent).toContain(
    'source story is no longer available',
  );
  expect(document.querySelector('#modal').textContent).toContain('Card payments');
  document.querySelector('#modal-form').dispatchEvent(new Event('submit', { cancelable: true }));
  await settle();
  expect(calls('POST', '/projects/p1/issues/big/split/apply')).toHaveLength(0);
  expect(document.querySelector('[data-resume-review="big"]')).not.toBeNull();
});

test('the drawer close button also protects local split edits when another tab is confirming', async () => {
  document.querySelector('[data-issue="big"]').click();
  await settle();
  document.querySelector('#split-issue').click();
  await settle();
  const { getReviewDraft, saveReviewDraft } = await import('../modules/review-drafts.js');
  const scope = { userId: 'u1', projectId: 'p1' };
  const record = getReviewDraft(scope, 'split', 'big').record;
  saveReviewDraft(scope, {
    ...record,
    request: {
      operation_id: crypto.randomUUID(),
      expected_version: 1,
      parts: structuredClone(record.parts),
      keep_original: false,
    },
  });
  const title = document.querySelector('[data-split-field="title"]');
  title.value = 'Local-only replacement';
  title.dispatchEvent(new Event('input'));
  expect(document.querySelector('#split-apply').disabled).toBe(true);
  document.querySelector('#close-issue').click();
  expect(document.querySelector('#confirmation').textContent).toContain('will be lost');
  document.querySelector('#confirmation-cancel').click();
  await settle();
  expect(document.querySelector('[data-split-field="title"]').value).toBe('Local-only replacement');
  expect(calls('POST', '/projects/p1/issues/big/split/apply')).toHaveLength(0);
});

test('edited split parts survive a lost response and retry uses the identical request', async () => {
  document.querySelector('[data-issue="big"]').click();
  await settle();
  document.querySelector('#split-issue').click();
  await settle();
  const title = document.querySelector('[data-split-field="title"]');
  title.value = 'Review before capture';
  title.dispatchEvent(new Event('input', { bubbles: true }));
  document.querySelector('#split-keep').click();
  const originalFetch = globalThis.fetch.getMockImplementation();
  let failed = false;
  globalThis.fetch.mockImplementation(async (url, init) => {
    if (String(url).endsWith('/split/apply') && !failed) {
      failed = true;
      throw new TypeError('Connection lost after commit');
    }
    return originalFetch(url, init);
  });
  document.querySelector('#split-apply').click();
  await settle();
  expect(document.querySelector('#split-apply').textContent).toContain('retry');
  expect(document.querySelector('[data-split-field="title"]').disabled).toBe(true);
  document.querySelector('#split-apply').click();
  await settle();
  const requests = calls('POST', '/projects/p1/issues/big/split/apply');
  expect(requests).toHaveLength(2);
  expect(requests[1]).toEqual(requests[0]);
  expect(requests[0].parts[0].title).toBe('Review before capture');
  expect(requests[0].keep_original).toBe(true);
});

test('a saved story is on the board before the project refetch returns', async () => {
  document.querySelector('#new-issue').click();
  await settle();
  const form = document.querySelector('#modal-form');
  form.elements.title.value = 'Invoice PDF download';
  form.requestSubmit();
  await settle();

  expect(issueCreates).toHaveLength(1);
  expect(document.querySelector('main').textContent).toContain('Invoice PDF download');
});
