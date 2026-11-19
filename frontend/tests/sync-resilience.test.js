import { beforeEach, expect, test, vi } from 'vitest';

let state, resetWorkspace, syncProjectFromApi, syncProjectsFromApi;
const sprint = {
  id: 's1',
  name: 'Sprint 1',
  start_date: '2020-01-01',
  end_date: '2099-01-01',
  committed_story_points: 20,
};
const reply = (body, status = 200, headers = {}) => ({
  ok: status < 400,
  status,
  headers: new Headers(headers),
  json: async () => body,
});
const fixture = (path) => {
  if (path === '/projects') return [{ id: 'p1', name: 'Atlas', owner_id: 'u1' }];
  if (path.endsWith('/sprints')) return [sprint];
  if (path.endsWith('/timer')) return null;
  if (/summary|standup|narrative|history|forecast/.test(path)) return null;
  return [];
};

beforeEach(async () => {
  localStorage.clear();
  vi.resetModules();
  ({ state, resetWorkspace } = await import('../modules/state.js'));
  ({ syncProjectFromApi, syncProjectsFromApi } = await import('../modules/sync.js'));
  Object.assign(state, { user: { id: 'u1' }, token: 't1', project: { id: 'p1', owner_id: 'u1' } });
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (path) => reply(fixture(String(path))));
});

test('one failed request preserves that resource while other resources refresh', async () => {
  state.issues = [{ id: 'old', title: 'Still on the board' }];
  state.timer = { issue_id: 'old', elapsed_seconds: 900 };
  fetch.mockImplementation(async (path) => {
    if (path.endsWith('/timer')) throw new Error('offline');
    if (path.endsWith('/sprints/s1/issues')) return reply(null, 503);
    if (path.endsWith('/members')) return reply([{ id: 'u1', name: 'Updated name' }]);
    return reply(fixture(path));
  });
  await syncProjectFromApi();
  expect(state.issues[0].title).toBe('Still on the board');
  expect(state.timer.elapsed_seconds).toBe(900);
  expect(state.members[0].name).toBe('Updated name');
  expect(state.hydrated).toBe(false);
  expect(state.syncError).toBeTruthy();
  fetch.mockImplementation(async (path) => reply(fixture(path)));
  await syncProjectFromApi();
  expect(state.issues).toEqual([]);
  expect(state.timer).toBeNull();
  expect(state.hydrated).toBe(true);
  expect(state.syncError).toBe('');
  expect(state.lastSyncedAt).toEqual(expect.any(Number));
});

test('large project lists continue through bounded pages', async () => {
  const first = Array.from({ length: 100 }, (_, index) => ({
    id: `p${index}`,
    name: `Workspace ${index}`,
  }));
  fetch.mockImplementation(async (path) => {
    const url = new URL(path, 'http://localhost');
    if (url.pathname !== '/projects') return reply(fixture(String(path)));
    if (url.searchParams.get('offset') === '100')
      return reply([{ id: 'p100', name: 'Workspace 100' }], 200, { 'X-Total-Count': '101' });
    return reply(first, 200, { 'X-Total-Count': '101' });
  });

  await syncProjectsFromApi();

  expect(state.projects).toHaveLength(101);
  expect(fetch.mock.calls.map(([path]) => String(path))).toEqual([
    '/projects',
    '/projects?limit=100&offset=100',
  ]);
});

test('workspace hydration continues large member, sprint, and invitation lists', async () => {
  const users = Array.from({ length: 100 }, (_, index) => ({
    id: `u${index}`,
    name: `Person ${index}`,
  }));
  const sprints = Array.from({ length: 100 }, (_, index) => ({ ...sprint, id: `s${index}` }));
  const invitations = Array.from({ length: 100 }, (_, index) => ({ id: `i${index}` }));
  fetch.mockImplementation(async (path) => {
    const url = new URL(path, 'http://localhost');
    const page = url.searchParams.get('offset') === '100';
    const response = (rows) => reply(rows, 200, { 'X-Total-Count': '101' });
    if (url.pathname.endsWith('/members'))
      return response(page ? [{ id: 'u100', name: 'Person 100' }] : users);
    if (url.pathname.endsWith('/sprints'))
      return response(page ? [{ ...sprint, id: 's100' }] : sprints);
    if (url.pathname.endsWith('/invitations'))
      return response(page ? [{ id: 'i100' }] : invitations);
    return reply(fixture(String(path)));
  });

  await syncProjectFromApi();

  expect(state.members).toHaveLength(101);
  expect(state.sprints).toHaveLength(101);
  expect(state.invites).toHaveLength(101);
  for (const suffix of ['/members', '/sprints', '/invitations']) {
    expect(fetch.mock.calls.map(([path]) => String(path))).toContain(
      `/projects/p1${suffix}?limit=100&offset=100`,
    );
  }
});

test('workspace hydration exposes an announced loading state and settles busy state', async () => {
  const { appTemplate } = await import('../modules/views.js');
  document.body.innerHTML = appTemplate();
  let releaseMembers;
  fetch.mockImplementation((path) => {
    if (String(path).endsWith('/members'))
      return new Promise((resolve) => {
        releaseMembers = resolve;
      });
    return Promise.resolve(reply(fixture(String(path))));
  });

  const pending = syncProjectFromApi();
  expect(document.querySelector('#workspace-content').getAttribute('aria-busy')).toBe('true');
  expect(document.querySelector('#workspace-sync-status').textContent).toMatch(
    /Loading workspace data/,
  );
  releaseMembers(reply([{ id: 'u1', name: 'Ada' }]));
  await pending;

  expect(document.querySelector('#workspace-content').getAttribute('aria-busy')).toBe('false');
  expect(document.querySelector('#workspace-sync-status').textContent).toBe(
    'Workspace data loaded.',
  );
});

test('a hung resource releases the refresh lock and preserves data for a later refresh', async () => {
  vi.useFakeTimers();
  try {
    state.members = [{ id: 'u1', name: 'Last loaded name' }];
    fetch.mockImplementation((path) =>
      path.endsWith('/members') ? new Promise(() => {}) : Promise.resolve(reply(fixture(path))),
    );
    const pending = syncProjectFromApi();
    expect(document.body.classList.contains('syncing')).toBe(true);
    await vi.advanceTimersByTimeAsync(15_000);
    await pending;
    expect(state.members[0].name).toBe('Last loaded name');
    expect(state.syncError).toContain('could not be refreshed');
    expect(document.body.classList.contains('syncing')).toBe(false);
    fetch.mockImplementation(async (path) =>
      reply(path.endsWith('/members') ? [{ id: 'u1', name: 'Fresh name' }] : fixture(path)),
    );
    await syncProjectFromApi();
    expect(state.members[0].name).toBe('Fresh name');
    expect(state.syncError).toBe('');
  } finally {
    vi.useRealTimers();
  }
});

test('an expired session clears private caches and cannot be revived by pending reads', async () => {
  state.journal = [{ text: 'Private' }];
  state.askThread = [{ content: 'Private' }];
  fetch.mockResolvedValue(reply(null, 401));
  await syncProjectFromApi();
  expect(state.user).toBeNull();
  expect(state.token).toBe('');
  expect(state.journal).toEqual([]);
  expect(state.askThread).toEqual([]);
  expect(localStorage.getItem('aas_token')).toBeNull();
});

test('switching away and back rejects a response from the previous workspace generation', async () => {
  let release;
  fetch.mockImplementation(async (path) => {
    if (path.endsWith('/members'))
      await new Promise((resolve) => {
        release = resolve;
      });
    return reply(fixture(path));
  });
  const pending = syncProjectFromApi();
  resetWorkspace();
  state.project = { id: 'p2' };
  resetWorkspace();
  state.project = { id: 'p1' };
  // The follow-up refresh belongs to the new generation.
  fetch.mockImplementation(async (path) => reply(fixture(path)));
  release();
  await pending;
  expect(state.members).toEqual([]);
  expect(state.journal).toEqual([]);
});

test('revoked project access clears its data and selects an accessible project', async () => {
  state.projects = [{ id: 'p1' }];
  state.summary = { secret: 'old project' };
  state.plan = { assignments: ['old'] };
  fetch.mockImplementation(async (path) =>
    reply(path === '/projects' ? [{ id: 'p2', name: 'Other' }] : []),
  );
  await syncProjectsFromApi();
  expect(state.project.id).toBe('p2');
  expect(state.summary).toBeNull();
  expect(state.plan).toBeNull();
});

test('failed project discovery retains the saved list and exposes a retryable error state', async () => {
  state.projects = [{ id: 'p1', name: 'Atlas' }];
  let finish;
  fetch.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );

  const pending = syncProjectsFromApi();
  expect(state.projectsLoading).toBe(true);
  expect(state.projectsError).toBe('');
  finish(reply(null, 503));
  await pending;

  expect(state.projects).toEqual([{ id: 'p1', name: 'Atlas' }]);
  expect(state.projectsLoading).toBe(false);
  expect(state.projectsLoaded).toBe(false);
  expect(state.projectsError).toContain('Could not refresh');
});

test('successful empty project discovery is distinct from loading or failed discovery', async () => {
  state.projects = [{ id: 'old', name: 'Old workspace' }];
  fetch.mockImplementationOnce(async () => reply([]));

  await syncProjectsFromApi();

  expect(state.projects).toEqual([]);
  expect(state.projectsLoaded).toBe(true);
  expect(state.projectsLoading).toBe(false);
  expect(state.projectsError).toBe('');
});

test('a failed backlog page preserves its cache and records a list-specific error', async () => {
  const cached = [{ id: 'old', title: 'Saved backlog story', points: 3 }];
  state.backlog = cached;
  state.backlogTotal = 1;
  state.backlogLoaded = true;
  fetch.mockImplementation(async (path) =>
    String(path).includes('/backlog?') ? reply(null, 503) : reply(fixture(String(path))),
  );

  const pending = syncProjectFromApi();
  expect(state.backlogLoading).toBe(true);
  await pending;

  expect(state.backlog).toBe(cached);
  expect(state.backlogLoaded).toBe(true);
  expect(state.backlogLoading).toBe(false);
  expect(state.backlogError).toContain('Could not refresh backlog stories');
  const { backlog } = await import('../modules/views.js');
  const stalePage = backlog();
  expect(stalePage).toContain('Retry backlog');
  expect(stalePage).toContain('Showing the last loaded backlog');
  expect(stalePage).toContain('Saved backlog story');

  state.backlog = [];
  state.backlogLoaded = false;
  const unavailablePage = backlog();
  expect(unavailablePage).toContain('Backlog stories are unavailable until the list loads');
  expect(unavailablePage).not.toContain(
    'Nothing waiting. Stories you add without a sprint collect here',
  );
});

test('initial project discovery preserves an account-level company page', async () => {
  state.view = 'company';
  state.project = null;
  state.summary = { secret: 'stale project' };
  await syncProjectsFromApi();
  expect(state.project.id).toBe('p1');
  expect(state.view).toBe('company');
  expect(state.summary).toBeNull();
});

test('a pre-action timer read cannot overwrite the newer confirmed run', async () => {
  let release;
  fetch.mockImplementation(async (path) => {
    if (String(path).endsWith('/timer')) {
      await new Promise((resolve) => {
        release = resolve;
      });
      return reply({ run_id: 'old', version: 1 });
    }
    return reply(fixture(String(path)));
  });
  const pending = syncProjectFromApi();
  state.timerEpoch += 1;
  state.timer = { run_id: 'new', version: 3 };
  release();
  await pending;
  expect(state.timer).toEqual({ run_id: 'new', version: 3 });
});
