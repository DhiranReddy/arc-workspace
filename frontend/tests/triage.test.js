/** Triage: what came in from outside, drafted, taken into the backlog or dismissed. */
import { beforeEach, expect, test, vi } from 'vitest';

const settle = async () => {
  for (let turn = 0; turn < 8; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

let posted, failure, waiting;
beforeEach(async () => {
  localStorage.clear();
  document.body.innerHTML = '';
  localStorage.setItem('aas_user', JSON.stringify({ id: 'u1', name: 'Ada' }));
  localStorage.setItem('aas_token', 'token');
  localStorage.setItem('aas_project', JSON.stringify({ id: 'p1', name: 'Atlas', key: 'ATL' }));
  localStorage.setItem('aas_view', JSON.stringify('backlog'));
  localStorage.setItem(
    'aas_backlog',
    JSON.stringify([
      {
        id: 'refund-story',
        title: 'Refund recovery',
        description: 'Partial refunds',
        status: 'todo',
      },
    ]),
  );
  localStorage.setItem(
    'aas_memories',
    JSON.stringify([
      {
        id: 'decision-1',
        kind: 'decision',
        summary: 'Partial refunds require idempotent recovery',
      },
    ]),
  );
  waiting = [
    {
      id: 't1',
      version: 1,
      source: 'sentry',
      url: 'https://acme.sentry.io/issues/9/',
      title: 'TypeError',
      draft: {
        title: 'Refunds fail for partial amounts',
        description: '**Support** sees 500s.',
        acceptance: ['Works'],
        story_points: 3,
        issue_type: 'bug',
      },
    },
    {
      id: 't2',
      source: 'github',
      url: 'javascript:alert(document.domain)',
      title: 'Dark mode please',
      draft: null,
    },
  ];
  posted = [];
  failure = false;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, options = {}) => {
    const path = String(url);
    let body = [];
    if (options.method === 'POST' && path.includes('/triage/')) {
      posted.push(path.split('/p1')[1]);
      if (failure === 'validation') {
        failure = false;
        return {
          ok: false,
          status: 422,
          json: async () => ({ detail: 'Title must not be blank' }),
        };
      }
      waiting = waiting.filter((item) => !path.includes(item.id));
      body = { id: 'accepted-story', title: 'Refunds fail for partial amounts', project_id: 'p1' };
      if (failure) {
        failure = false;
        throw new TypeError('Response lost after commit');
      }
    } else if (path.endsWith('/triage')) body = waiting;
    else if (path.includes('/backlog'))
      body = [
        {
          id: 'refund-story',
          title: 'Refund recovery',
          description: 'Partial refunds',
          status: 'todo',
        },
      ];
    else if (path.endsWith('/memories'))
      body = [
        {
          id: 'decision-1',
          kind: 'decision',
          summary: 'Partial refunds require idempotent recovery',
        },
      ];
    else if (/summary|narrative|standup|history/.test(path)) body = null;
    return { ok: true, status: 200, headers: new Headers(), json: async () => body };
  });
  vi.resetModules();
  await import('../product.js');
  await settle();
});

test('a drafted report is taken in, and one still drafting says so', async () => {
  const panel = document.querySelector('.triage');
  expect(panel.textContent).toContain('2 reports from outside the team');
  expect(panel.textContent).toContain('Support sees 500s.'); // plain, marks taken out
  expect(panel.textContent).toContain('Drafting a story from it…');

  document.querySelector('[data-triage-accept="t1"]').click();
  await settle();
  expect(posted).toEqual([]);
  const form = document.querySelector('#modal-form');
  expect(form.elements.title.value).toBe('Refunds fail for partial amounts');
  form.elements.title.value = 'Reviewed refund recovery';
  form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await settle();
  expect(posted).toEqual(['/triage/t1/accept']);
  expect(document.querySelector('.triage').textContent).toContain('1 report');
});

test('an unsafe source destination stays plain text in the triage card', () => {
  const row = document.querySelector('[data-triage-accept="t2"]')?.closest('li');
  expect(row.querySelector('.triage-actions a')).toBeNull();
});

test('a Sentry report gets a blameless learning pack without creating follow-up work', () => {
  const learning = document.querySelector('.incident-learning');
  expect(learning.textContent).toContain('Blameless evidence pack');
  expect(learning.textContent).toContain('Refund recovery');
  expect(learning.textContent).toContain('Partial refunds require idempotent recovery');
  expect(learning.textContent).toContain(
    'does not assign blame or add follow-up work automatically',
  );
  expect(learning.querySelector('[data-open-issue="refund-story"]')).not.toBeNull();
});

test('a lost acceptance response preserves review edits and retries the same request', async () => {
  document.querySelector('[data-triage-accept="t1"]').click();
  await settle();
  const form = document.querySelector('#modal-form');
  form.elements.title.value = 'Reviewed refund recovery';
  form.elements.description.value = 'Keep this context';
  failure = true;
  form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await settle();
  expect(posted).toHaveLength(1);
  expect(form.elements.title.disabled).toBe(true);
  expect(document.querySelector('#modal-error').textContent).toContain('Retry this exact review');
  form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await settle();
  const requests = fetch.mock.calls
    .filter(([path, init]) => String(path).endsWith('/accept') && init?.method === 'POST')
    .map(([, init]) => JSON.parse(init.body));
  expect(requests).toHaveLength(2);
  expect(requests[1]).toEqual(requests[0]);
  expect(requests[0]).toMatchObject({
    title: 'Reviewed refund recovery',
    description: 'Keep this context',
  });
  expect(document.querySelector('#modal')).toBeNull();
});

test('a validation failure keeps fields editable and sends a new corrected review', async () => {
  document.querySelector('[data-triage-accept="t1"]').click();
  await settle();
  const form = document.querySelector('#modal-form');
  failure = 'validation';
  form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await settle();
  expect(form.elements.title.disabled).toBe(false);
  form.elements.title.value = 'Corrected review';
  form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await settle();
  const requests = fetch.mock.calls
    .filter(([path, init]) => String(path).endsWith('/accept') && init?.method === 'POST')
    .map(([, init]) => JSON.parse(init.body));
  expect(requests[1].operation_id).not.toBe(requests[0].operation_id);
  expect(requests[1].title).toBe('Corrected review');
});

test('closing and continuing a review restores human edits without accepting automatically', async () => {
  document.querySelector('[data-triage-accept="t1"]').click();
  const form = document.querySelector('#modal-form');
  form.elements.title.value = 'My reviewed title';
  form.elements.acceptance.value = 'Audit\nRetry once';
  form.elements.title.dispatchEvent(new Event('input', { bubbles: true }));
  document.querySelector('#close-modal').click();
  document.querySelector('[data-resume-review="t1"]').click();
  await settle();
  expect(document.querySelector('#modal-form').elements.title.value).toBe('My reviewed title');
  expect(document.querySelector('#modal-form').elements.acceptance.value).toBe('Audit\nRetry once');
  expect(posted).toEqual([]);
});

test('a changed report requires explicit comparison before rebasing the preserved review', async () => {
  document.querySelector('[data-triage-accept="t1"]').click();
  document.querySelector('#modal-form').elements.title.value = 'My reviewed title';
  document.querySelector('#close-modal').click();
  waiting[0].version = 2;
  waiting[0].draft.title = 'New server draft';
  document.querySelector('[data-resume-review="t1"]').click();
  await settle();
  const form = document.querySelector('#modal-form');
  expect(form.elements.title.value).toBe('My reviewed title');
  expect(form.querySelector('[type="submit"]').disabled).toBe(true);
  expect(document.querySelector('#review-status').textContent).toContain('New server draft');
  document.querySelector('#review-use-latest').click();
  document.querySelector('#confirmation-cancel').click();
  await settle();
  expect(form.querySelector('[type="submit"]').disabled).toBe(true);
  document.querySelector('#review-use-latest').click();
  document.querySelector('#confirmation-accept').click();
  await settle();
  form.dispatchEvent(new Event('submit', { cancelable: true }));
  await settle();
  const body = fetch.mock.calls.find(
    ([path, init]) => String(path).endsWith('/accept') && init?.method === 'POST',
  )[1].body;
  expect(JSON.parse(body)).toMatchObject({ title: 'My reviewed title', expected_version: 2 });
});

test('a removed report keeps its edited draft visible but cannot be accepted', async () => {
  document.querySelector('[data-triage-accept="t1"]').click();
  document.querySelector('#modal-form').elements.title.value = 'My reviewed title';
  document.querySelector('#close-modal').click();
  waiting = waiting.filter((item) => item.id !== 't1');
  document.querySelector('[data-resume-review="t1"]').click();
  await settle();
  expect(document.querySelector('#modal-form').elements.title.value).toBe('My reviewed title');
  expect(document.querySelector('#modal-form [type="submit"]').disabled).toBe(true);
  expect(document.querySelector('#review-status').textContent).toContain('no longer waiting');
  document.querySelector('#modal-form').dispatchEvent(new Event('submit', { cancelable: true }));
  expect(posted).toEqual([]);
});

test('a lost acceptance can be confirmed after the report leaves the list, using the identical body', async () => {
  document.querySelector('[data-triage-accept="t1"]').click();
  const form = document.querySelector('#modal-form');
  form.elements.title.value = 'Human reviewed title';
  failure = true;
  form.dispatchEvent(new Event('submit', { cancelable: true }));
  await settle();
  document.querySelector('#close-modal').click();
  document.querySelector('[data-resume-review="t1"]').click();
  expect(document.querySelector('#modal').textContent).toContain('Human reviewed title');
  expect(posted).toHaveLength(1);
  document.querySelector('#modal-form').dispatchEvent(new Event('submit', { cancelable: true }));
  await settle();
  const requests = fetch.mock.calls
    .filter(([path, init]) => String(path).endsWith('/accept') && init?.method === 'POST')
    .map(([, init]) => JSON.parse(init.body));
  expect(requests[1]).toEqual(requests[0]);
  expect(document.querySelector('[data-resume-review="t1"]')).toBeNull();
});

test('discarding a saved review asks first and cannot silently erase a newer revision', async () => {
  document.querySelector('[data-triage-accept="t1"]').click();
  document.querySelector('#close-modal').click();
  document.querySelector('[data-discard-review="t1"]').click();
  document.querySelector('#confirmation-cancel').click();
  await settle();
  expect(document.querySelector('[data-resume-review="t1"]')).not.toBeNull();
  document.querySelector('[data-discard-review="t1"]').click();
  const { getReviewDraft, saveReviewDraft } = await import('../modules/review-drafts.js');
  const scope = { userId: 'u1', projectId: 'p1' };
  const record = getReviewDraft(scope, 'triage', 't1').record;
  saveReviewDraft(scope, {
    ...record,
    fields: { ...record.fields, title: 'Other tab’s newer edit' },
  });
  document.querySelector('#confirmation-accept').click();
  await settle();
  expect(getReviewDraft(scope, 'triage', 't1').record.fields.title).toBe('Other tab’s newer edit');
});

test('a malformed successful recovery response cannot clear the immutable pending request', async () => {
  document.querySelector('[data-triage-accept="t1"]').click();
  failure = true;
  document.querySelector('#modal-form').dispatchEvent(new Event('submit', { cancelable: true }));
  await settle();
  document.querySelector('#close-modal').click();
  document.querySelector('[data-resume-review="t1"]').click();
  const original = fetch.getMockImplementation();
  fetch.mockImplementation((url, init) =>
    String(url).endsWith('/accept')
      ? Promise.resolve({ ok: true, status: 200, json: async () => ({}) })
      : original(url, init),
  );
  document.querySelector('#modal-form').dispatchEvent(new Event('submit', { cancelable: true }));
  await settle();
  const { getReviewDraft } = await import('../modules/review-drafts.js');
  expect(
    getReviewDraft({ userId: 'u1', projectId: 'p1' }, 'triage', 't1').record.request,
  ).not.toBeNull();
  expect(document.querySelector('#modal-error').textContent).toContain('could not be verified');
});

test('another tab’s pending request locks out changed writes and warns before losing local-only edits', async () => {
  document.querySelector('[data-triage-accept="t1"]').click();
  const { getReviewDraft, saveReviewDraft } = await import('../modules/review-drafts.js');
  const scope = { userId: 'u1', projectId: 'p1' };
  const record = getReviewDraft(scope, 'triage', 't1').record;
  const pending = {
    operation_id: crypto.randomUUID(),
    expected_version: 1,
    title: record.fields.title,
    description: record.fields.description,
    story_points: 3,
    issue_type: 'bug',
    acceptance: ['Works'],
  };
  saveReviewDraft(scope, { ...record, request: pending });
  const title = document.querySelector('#modal-form').elements.title;
  title.value = 'My newer local-only edit';
  title.dispatchEvent(new Event('input', { bubbles: true }));
  expect(document.querySelector('#modal-form [type="submit"]').disabled).toBe(true);
  document.querySelector('#close-modal').click();
  expect(document.querySelector('#confirmation').textContent).toContain('will be lost');
  document.querySelector('#confirmation-cancel').click();
  await settle();
  expect(title.value).toBe('My newer local-only edit');
  expect(getReviewDraft(scope, 'triage', 't1').record.request).toEqual(pending);
  expect(posted).toHaveLength(0);
});

test('a late source read cannot overwrite a newer review saved in another tab', async () => {
  document.querySelector('[data-triage-accept="t1"]').click();
  document.querySelector('#close-modal').click();
  let finish;
  const original = fetch.getMockImplementation();
  fetch.mockImplementation((url, init) =>
    String(url).endsWith('/triage')
      ? new Promise((resolve) => {
          finish = resolve;
        })
      : original(url, init),
  );
  document.querySelector('[data-resume-review="t1"]').click();
  const { getReviewDraft, saveReviewDraft } = await import('../modules/review-drafts.js');
  const scope = { userId: 'u1', projectId: 'p1' };
  const record = getReviewDraft(scope, 'triage', 't1').record;
  saveReviewDraft(scope, {
    ...record,
    fields: { ...record.fields, title: 'Other tab’s newest scope' },
  });
  finish({ ok: true, status: 200, json: async () => waiting });
  await settle();
  expect(document.querySelector('#modal')).toBeNull();
  expect(getReviewDraft(scope, 'triage', 't1').record.fields.title).toBe(
    'Other tab’s newest scope',
  );
});
