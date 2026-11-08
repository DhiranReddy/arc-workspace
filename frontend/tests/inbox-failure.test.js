import { beforeEach, expect, test, vi } from 'vitest';

let state, syncInbox, appTemplate;
const response = (status, body) => ({
  ok: status < 400,
  status,
  headers: new Headers(),
  json: async () => body,
});

beforeEach(async () => {
  localStorage.clear();
  document.body.innerHTML = '';
  vi.resetModules();
  ({ state } = await import('../modules/state.js'));
  ({ syncInbox } = await import('../modules/sync.js'));
  ({ appTemplate } = await import('../modules/views.js'));
  Object.assign(state, {
    user: { id: 'u1', name: 'Ada' },
    token: 'token',
    project: { id: 'p1', name: 'Atlas', owner_id: 'u1' },
    inbox: { unread: 0, items: [] },
    inboxOpen: true,
    inboxLoading: false,
    inboxError: '',
  });
});

test('a failed notification read shows retry instead of a false empty state', async () => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(response(503, { detail: 'Unavailable' }));
  await syncInbox();

  const view = appTemplate();
  expect(state.inboxError).toMatch(/Could not load notifications/);
  expect(view).toContain('role="alert"');
  expect(view).toContain('id="inbox-retry"');
  expect(view).not.toContain('Nothing yet. Mentions, replies');
});

test('a failed refresh keeps cached notifications visible and marks them stale', async () => {
  state.inbox = {
    unread: 1,
    items: [
      {
        id: 'n1',
        issue_id: 'i1',
        title: 'A saved notification',
        excerpt: 'A teammate replied',
        created_at: '2026-10-31T10:00:00Z',
        read: false,
      },
    ],
  };
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(response(503, null));
  await syncInbox();

  const view = appTemplate();
  expect(view).toContain('A saved notification');
  expect(view).toContain('Could not load notifications');
  expect(view).toContain('id="inbox-retry"');
});

test('a successful empty response is the only state that shows no notifications yet', async () => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(response(200, { unread: 0, items: [] }));
  await syncInbox();

  const view = appTemplate();
  expect(view).toContain('Nothing yet. Mentions, replies');
  expect(view).not.toContain('inbox-retry');
  expect(state.inboxError).toBe('');
  expect(state.inboxLoading).toBe(false);
});

test('an initial read displays a loading state, not an empty state', () => {
  state.inboxLoading = true;
  const view = appTemplate();
  expect(view).toContain('Loading notifications…');
  expect(view).not.toContain('Nothing yet. Mentions, replies');
});

test('workspace refresh failures are announced as urgent and preserve the last-refresh clue', () => {
  state.syncError = 'Could not refresh this workspace. Check your connection and try again.';
  state.lastSyncedAt = Date.parse('2026-11-08T10:30:00Z');

  const view = appTemplate();
  expect(view).toContain('role="alert" aria-live="assertive"');
  expect(view).toContain('Workspace refresh needs attention');
  expect(view).toContain('Could not refresh this workspace');
  expect(view).toContain('Last refreshed at');
  expect(view).toContain('id="sync-retry"');
});

test('opening the panel joins an existing background read without flashing empty', async () => {
  let finish;
  const fetchMock = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation(() => new Promise((resolve) => (finish = resolve)));
  state.inboxOpen = false;
  const backgroundRead = syncInbox();
  state.inboxOpen = true;
  const panelRead = syncInbox();

  expect(panelRead).toBe(backgroundRead);
  expect(state.inboxLoading).toBe(true);
  expect(appTemplate()).toContain('Loading notifications…');
  finish(response(200, { unread: 0, items: [] }));
  await panelRead;
  expect(state.inboxLoading).toBe(false);
  expect(fetchMock).toHaveBeenCalledTimes(1);
});
