import { beforeAll, beforeEach, expect, test, vi } from 'vitest';

let state, resetWorkspace, clearSession, readJournalDraft;
const scope = { userId: 'u1', projectId: 'p1' };
const settle = async () => {
  for (let i = 0; i < 8; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};
const render = () => document.dispatchEvent(new Event('aas:synced'));
const type = (selector, value) => {
  const field = document.querySelector(selector);
  field.value = value;
  field.dispatchEvent(new Event(field.type === 'date' ? 'change' : 'input', { bubbles: true }));
};
const submit = () => document.querySelector('#journal-form').requestSubmit();
const posts = () =>
  globalThis.fetch.mock.calls.filter(
    ([url, init]) => String(url).endsWith('/work-entries') && init?.method === 'POST',
  );
const failed = { ok: false, status: 503, json: async () => ({}) };
const success = (body) => ({
  ok: true,
  status: 201,
  json: async () =>
    body.map((entry, i) => ({ ...entry, id: `e${i}`, created_at: new Date().toISOString() })),
});
const workspace = (id = 'p1', userId = 'u1') => {
  resetWorkspace();
  state.user = { id: userId, name: 'Ada' };
  state.token = 'token';
  state.project = { id, name: 'Atlas', key: 'ATL', owner_id: userId };
  state.view = 'memory';
  state.memoryTab = 'journal';
  state.hydrated = true;
  render();
};
beforeAll(async () => {
  localStorage.clear();
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(failed);
  await import('../product.js');
  ({ state, resetWorkspace, clearSession } = await import('../modules/state.js'));
  ({ readJournalDraft } = await import('../modules/drafts.js'));
  await settle();
});
beforeEach(() => {
  localStorage.clear();
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(failed);
  workspace();
});

test('a draft restores with its date and privacy choice only in the same workspace and account', () => {
  type('#journal-text', 'Private coaching notes');
  type('#journal-day', '2026-09-15');
  document.querySelector('#journal-shared').click();
  expect(document.querySelector('#journal-draft-status').textContent).toContain('Not posted');
  workspace('p2');
  expect(document.querySelector('#journal-text').value).toBe('');
  expect(document.querySelector('#journal-shared').checked).toBe(true);
  workspace('p1', 'u2');
  expect(document.querySelector('#journal-text').value).toBe('');
  workspace();
  expect(document.querySelector('#journal-text').value).toBe('Private coaching notes');
  expect(document.querySelector('#journal-day').value).toBe('2026-09-15');
  expect(document.querySelector('#journal-shared').checked).toBe(false);
  expect(document.querySelector('#journal-draft-status').textContent).toContain('Draft recovered');
  expect(posts()).toHaveLength(0);
});

test('a confirmed save keeps newer text, date and privacy edits made while it was in flight', async () => {
  let finish, sent;
  globalThis.fetch.mockImplementation((url, init) => {
    if (String(url).endsWith('/work-entries') && init?.method === 'POST') {
      sent = JSON.parse(init.body);
      return new Promise((resolve) => {
        finish = resolve;
      });
    }
    return Promise.resolve(failed);
  });
  type('#journal-text', 'First note');
  type('#journal-day', '2026-09-15');
  submit();
  type('#journal-text', 'New private note');
  type('#journal-day', '2026-09-14');
  document.querySelector('#journal-shared').click();
  finish(success(sent));
  await settle();
  expect(document.querySelector('#journal-text').value).toBe('New private note');
  expect(document.querySelector('#journal-day').value).toBe('2026-09-14');
  expect(document.querySelector('#journal-shared').checked).toBe(false);
  expect(readJournalDraft(scope).draft).toMatchObject({
    text: 'New private note',
    day: '2026-09-14',
    shared: false,
    pending: null,
  });
});

test('a lost save response survives re-entry and requires approval before another post', async () => {
  globalThis.fetch.mockImplementation((url, init) =>
    String(url).endsWith('/work-entries') && init?.method === 'POST'
      ? Promise.reject(new TypeError('response lost'))
      : Promise.resolve(failed),
  );
  type('#journal-text', 'Possibly posted already');
  submit();
  await settle();
  workspace();
  expect(document.querySelector('#journal-draft-status').textContent).toContain(
    'previous save wasn’t confirmed',
  );
  expect(readJournalDraft(scope).draft.pending.text).toBe('Possibly posted already');
  const details = document.querySelector('#journal-draft-status details');
  details.open = true;
  type('#journal-text', 'Possibly posted already');
  expect(document.querySelector('#journal-draft-status details')).toBe(details);
  expect(details.open).toBe(true);
  submit();
  document.querySelector('#confirmation-cancel').click();
  await settle();
  expect(posts()).toHaveLength(1);
  globalThis.fetch.mockImplementation((url, init) =>
    String(url).endsWith('/work-entries') && init?.method === 'POST'
      ? Promise.resolve(success(JSON.parse(init.body)))
      : Promise.resolve(failed),
  );
  submit();
  document.querySelector('#confirmation-accept').click();
  await settle();
  expect(posts()).toHaveLength(2);
  expect(new Headers(posts()[1][1].headers).get('X-Operation-ID')).toBe(
    new Headers(posts()[0][1].headers).get('X-Operation-ID'),
  );
  expect(readJournalDraft(scope).draft).toBeNull();
  expect(document.querySelector('#journal-text').value).toBe('');
});

test('a known validation rejection retains the draft but not an uncertain-save warning', async () => {
  globalThis.fetch.mockImplementation((url, init) =>
    String(url).endsWith('/work-entries') && init?.method === 'POST'
      ? Promise.resolve({
          ok: false,
          status: 422,
          json: async () => ({ detail: 'Day not allowed' }),
        })
      : Promise.resolve(failed),
  );
  type('#journal-text', 'Keep this');
  submit();
  await settle();
  expect(readJournalDraft(scope).draft).toMatchObject({ text: 'Keep this', pending: null });
});

test('discard is deliberate and sign-out clears all the account’s saved drafts', async () => {
  type('#journal-text', 'Keep on cancel');
  document.querySelector('#journal-discard').click();
  document.querySelector('#confirmation-cancel').click();
  await settle();
  expect(document.querySelector('#journal-text').value).toBe('Keep on cancel');
  document.querySelector('#journal-discard').click();
  document.querySelector('#confirmation-accept').click();
  await settle();
  expect(readJournalDraft(scope).draft).toBeNull();
  expect(document.querySelector('#journal-text').value).toBe('');
  type('#journal-text', 'This account only');
  workspace('p2');
  type('#journal-text', 'Another project');
  clearSession();
  expect(readJournalDraft(scope).draft).toBeNull();
  expect(readJournalDraft({ ...scope, projectId: 'p2' }).draft).toBeNull();
});

test('blocked storage is disclosed instead of claiming a draft will survive reload', () => {
  vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
    throw new Error('quota');
  });
  type('#journal-text', 'Tab only');
  expect(document.querySelector('#journal-draft-status').textContent).toContain(
    'reload may lose it',
  );
  clearSession();
});

test('failed AI-status reads settle without a repaint loop and retry preserves the journal draft', async () => {
  await settle();
  const reads = () =>
    globalThis.fetch.mock.calls.filter(([url]) => String(url).endsWith('/ai')).length;
  const before = reads();
  expect(state.aiError).toBeTruthy();
  type('#journal-text', 'Keep writing during the outage');
  render();
  render();
  await settle();
  expect(reads()).toBe(before);
  expect(document.querySelector('#ai-status-retry')).not.toBeNull();
  globalThis.fetch.mockImplementation((url) =>
    Promise.resolve(
      String(url).endsWith('/ai')
        ? {
            ok: true,
            status: 200,
            json: async () => ({ configured: true, use_model: true, model: 'Test model' }),
          }
        : failed,
    ),
  );
  document.querySelector('#ai-status-retry').click();
  await settle();
  expect(reads()).toBe(before + 1);
  expect(state.aiError).toBe('');
  expect(state.ai.model).toBe('Test model');
  expect(document.querySelector('#journal-text').value).toBe('Keep writing during the outage');
});
