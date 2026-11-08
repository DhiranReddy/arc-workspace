import { beforeEach, expect, test, vi } from 'vitest';

let state, resetWorkspace, syncProjectFromApi, team;
const reply = (body, total = 0, status = 200) => ({
  ok: status < 400,
  status,
  headers: new Headers({ 'X-Total-Count': String(total) }),
  json: async () => body,
});

beforeEach(async () => {
  localStorage.clear();
  vi.resetModules();
  ({ state, resetWorkspace } = await import('../modules/state.js'));
  ({ syncProjectFromApi } = await import('../modules/sync.js'));
  ({ team } = await import('../modules/views.js'));
  Object.assign(state, {
    user: { id: 'u1' },
    token: 't1',
    project: { id: 'p1', owner_id: 'u1', access_policy: 2 },
  });
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => reply([]));
});

test('people feeds request bounded pages and expose all loaded recognition records', async () => {
  state.peopleFeeds.leaveRequests.page = 2;
  fetch.mockImplementation(async (path) => {
    const url = new URL(path, 'http://localhost');
    if (url.pathname.endsWith('/leave-requests')) {
      expect(url.searchParams.get('limit')).toBe('10');
      expect(url.searchParams.get('offset')).toBe('20');
      return reply([], 25);
    }
    if (url.pathname.endsWith('/recognitions'))
      return reply(
        Array.from({ length: 10 }, (_, i) => ({
          id: `r${i}`,
          member_id: 'u1',
          author_id: 'u2',
          kind: 'craft',
          message: `Recognition ${i}`,
          shared: false,
        })),
        35,
      );
    return reply([]);
  });

  await syncProjectFromApi();
  document.body.innerHTML = team();

  expect(state.peopleFeeds.leaveRequests.total).toBe(25);
  expect(document.body.textContent).toContain('No pending requests on this page.');
  expect(document.body.textContent).toContain('Recognition 9');
  expect(document.querySelector('[data-people-page="recognitions"][data-page="1"]').disabled).toBe(
    false,
  );
  expect(document.querySelector('[data-people-page="leaveRequests"][data-page="3"]').disabled).toBe(
    true,
  );
  expect(document.querySelector('[data-people-page="leaveRequests"][data-page="1"]').disabled).toBe(
    false,
  );
});

test('failed initial people reads show errors and retry without claiming an empty inbox', async () => {
  fetch.mockImplementation(async (path) =>
    /leave-requests|recognitions/.test(path) ? reply(null, 0, 503) : reply([]),
  );
  await syncProjectFromApi();
  document.body.innerHTML = team();

  expect(document.body.textContent).toContain('Could not refresh this page');
  expect(document.body.textContent).not.toContain('No pending requests');
  expect(document.body.textContent).not.toContain('Meaningful appreciation appears here');
  expect(document.querySelectorAll('[data-people-page]')).toHaveLength(2);
});

test('switching workspace resets people pages and private records', () => {
  state.peopleFeeds.recognitions.page = 3;
  state.peopleFeeds.recognitions.total = 100;
  state.peopleFeeds.recognitions.error = 'Old error';
  state.recognitions = [{ message: 'Private' }];

  resetWorkspace();

  expect(state.recognitions).toEqual([]);
  expect(state.peopleFeeds.recognitions).toEqual({
    page: 0,
    total: 0,
    loaded: false,
    loading: false,
    error: '',
  });
});

test('lost feed permission clears previously loaded private records and totals', async () => {
  state.recognitions = [{ message: 'Private old record' }];
  Object.assign(state.peopleFeeds.recognitions, { loaded: true, total: 12 });
  fetch.mockImplementation(async (path) =>
    path.includes('/recognitions') ? reply(null, 0, 403) : reply([]),
  );

  await syncProjectFromApi();

  expect(state.recognitions).toEqual([]);
  expect(state.peopleFeeds.recognitions.total).toBe(0);
  expect(state.peopleFeeds.recognitions.loaded).toBe(false);
  expect(state.peopleFeeds.recognitions.error).toContain('no longer available');
});

test('a page removed by deletion or access changes returns to the last available page', async () => {
  state.peopleFeeds.recognitions.page = 3;
  fetch.mockImplementation(async (path) => {
    const url = new URL(path, 'http://localhost');
    if (url.pathname.endsWith('/recognitions'))
      return reply(url.searchParams.get('offset') === '0' ? [{ id: 'remaining' }] : [], 1);
    return reply([]);
  });

  await syncProjectFromApi();

  await vi.waitFor(() => expect(state.recognitions).toEqual([{ id: 'remaining' }]));
  expect(state.peopleFeeds.recognitions.page).toBe(0);
  expect(state.peopleFeeds.recognitions.loaded).toBe(true);
});
