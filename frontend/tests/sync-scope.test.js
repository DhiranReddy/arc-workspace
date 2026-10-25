/**
 * A sync costs one sprint, in two round trips.
 *
 * It read every story the project ever had, one request after another --
 * fifteen of them, 422 KB for a year of work -- after every card drag and
 * every saved journal line. These pin what replaced that: the board reads its
 * own sprint, requests go out together, and the backlog comes a page at a time.
 */
import { beforeEach, expect, test, vi } from 'vitest';

const settle = async () => {
  for (let turn = 0; turn < 8; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

const yesterday = () => {
  const day = new Date();
  day.setDate(day.getDate() - 1);
  return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
};

const SPRINT = {
  id: 's2',
  project_id: 'p1',
  name: 'S2',
  goal: '',
  start_date: '2020-01-01',
  end_date: '2099-12-31',
  committed_story_points: 20,
  closed_at: null,
};

const story = (id, title, extra = {}) => ({
  id,
  sprint_id: 's2',
  title,
  description: '',
  issue_type: 'story',
  story_points: 3,
  status: 'todo',
  assignee_id: null,
  blocked_by: [],
  version: 1,
  number: 1,
  ...extra,
});

let backlogTotal;
const reply = (path) => {
  if (path.includes('/backlog')) {
    const limit = Number(new URL(path, 'http://x').searchParams.get('limit'));
    const rows = Array.from({ length: Math.min(limit, backlogTotal) }, (_, n) =>
      story(`b${n}`, `Waiting ${n}`, { sprint_id: null, number: n + 1 }),
    );
    return { rows, total: backlogTotal };
  }
  if (path.includes('/issues?')) {
    // Finished yesterday in the sprint that has just closed: not on this board.
    return [
      story('old', 'Closed out the old billing API', {
        sprint_id: 's1',
        status: 'done',
        assignee_id: 'u1',
        completed_on: yesterday(),
      }),
    ];
  }
  if (path.endsWith('/sprints/s2/issues')) return [story('i1', 'On the board')];
  if (path.endsWith('/sprints')) return [SPRINT];
  if (path.endsWith('/members')) return [{ id: 'u1', name: 'Ada', capacity_hours_per_day: 8 }];
  if (path.includes('/summary') || path.includes('/narrative') || path.includes('/standup')) {
    return null;
  }
  if (path.endsWith('/history')) return { sprints: [], hours_by_member: {} };
  return [];
};

const respond = (path) => {
  const body = reply(String(path));
  const rows = body && body.rows ? body.rows : body;
  return {
    ok: true,
    status: 200,
    headers: new Headers(body && body.rows ? { 'X-Total-Count': String(body.total) } : {}),
    json: async () => rows,
  };
};

const boot = async () => {
  localStorage.setItem('aas_user', JSON.stringify({ id: 'u1', name: 'Ada' }));
  localStorage.setItem('aas_token', 'token');
  localStorage.setItem('aas_project', JSON.stringify({ id: 'p1', name: 'Atlas', key: 'ATL' }));
  vi.resetModules();
  await import('../product.js');
  await settle();
};

const paths = () => globalThis.fetch.mock.calls.map(([path]) => String(path));

beforeEach(() => {
  localStorage.clear();
  document.body.innerHTML = '';
  backlogTotal = 3;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (path) => respond(path));
});

test('the board reads its own sprint, never every story the project has had', async () => {
  await boot();

  expect(paths()).toContain('/projects/p1/sprints/s2/issues');
  expect(paths()).toContain('/projects/p1/history');
  // The only read of /issues is the narrow one: your own work from this week.
  const unscoped = paths().filter(
    (path) => /\/issues($|\?)/.test(path) && !path.includes('/sprints/'),
  );
  expect(unscoped).toHaveLength(1);
  expect(unscoped[0]).toMatch(/assignee_id=u1&completed_since=\d{4}-\d{2}-\d{2}$/);
  expect(paths().some((path) => path.endsWith('/work-logs'))).toBe(false);
});

test('everything that does not depend on the running sprint goes out at once', async () => {
  // Hold every reply until released, and count what was asked for meanwhile.
  const held = [];
  globalThis.fetch.mockImplementation(
    (path) => new Promise((resolve) => held.push(() => resolve(respond(path)))),
  );
  localStorage.setItem('aas_user', JSON.stringify({ id: 'u1', name: 'Ada' }));
  localStorage.setItem('aas_token', 'token');
  localStorage.setItem('aas_project', JSON.stringify({ id: 'p1', name: 'Atlas', key: 'ATL' }));
  vi.resetModules();
  await import('../product.js');
  await settle();

  // One after another, only the first would be out before it answered.
  const projectReads = paths().filter((path) => path.startsWith('/projects/p1/'));
  expect(projectReads.length).toBeGreaterThanOrEqual(10);
  held.splice(0).forEach((release) => release());
});

test('a long backlog arrives a page at a time, and "show more" asks for the next', async () => {
  backlogTotal = 250;
  await boot();
  document.querySelector('[data-view="backlog"]').click();
  await settle();

  // A page of five on screen, out of the hundred loaded.
  expect(document.querySelectorAll('.backlog-row')).toHaveLength(5);
  expect(document.body.textContent).toContain('250 stories. Showing the first 100.');
  // Only the last loaded page offers to fetch more.
  expect(document.querySelector('#backlog-more')).toBeNull();
  document.querySelector('[data-backlog-page="19"]').click();
  globalThis.fetch.mockClear();

  document.querySelector('#backlog-more').click();
  await settle();

  expect(paths()).toContain('/projects/p1/backlog?limit=200');
  // And steps on to the first page of the new ones.
  expect(document.querySelector('.pager-button.active').textContent).toBe('21');
  expect(document.querySelectorAll('.backlog-row')).toHaveLength(5);
});

test('a short backlog shows whole, with its points and no button', async () => {
  await boot();
  document.querySelector('[data-view="backlog"]').click();
  await settle();

  expect(document.querySelector('#backlog-more')).toBeNull();
  expect(document.body.textContent).toContain('3 stories, 9 points collected.');
});

test('backlog epic and label filters are sent to the server before pagination', async () => {
  await boot();
  const { state } = await import('../modules/state.js');
  const { syncProjectFromApi } = await import('../modules/sync.js');
  state.issueEpic = '11111111-1111-4111-8111-111111111111';
  state.issueLabel = 'launch ready';
  globalThis.fetch.mockClear();

  await syncProjectFromApi();
  await settle();

  expect(paths()).toContain(
    '/projects/p1/backlog?limit=100&epic_id=11111111-1111-4111-8111-111111111111&label=launch+ready',
  );
});

test('a story finished just before the sprint closed is still offered for the journal', async () => {
  await boot();
  document.querySelector('[data-view="memory"]').click();
  await settle();

  expect(document.querySelector('[data-suggest-add="old"]')).not.toBeNull();
});
