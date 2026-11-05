import { beforeEach, expect, test, vi } from 'vitest';

const settle = async () => {
  for (let turn = 0; turn < 12; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

let issue;
let blocker;
let patchCount;

beforeEach(async () => {
  localStorage.clear();
  document.body.innerHTML = '';
  localStorage.setItem('aas_user', JSON.stringify({ id: 'u1', name: 'Ada' }));
  localStorage.setItem('aas_token', 'token');
  localStorage.setItem('aas_project', JSON.stringify({ id: 'p1', name: 'Atlas', key: 'ATL' }));
  localStorage.setItem('aas_view', JSON.stringify('work'));
  issue = {
    id: 'i1',
    project_id: 'p1',
    sprint_id: 's1',
    title: 'Billing summary',
    story_points: 3,
    status: 'todo',
    blocked_by: [],
    version: 1,
  };
  blocker = {
    id: 'i2',
    project_id: 'p1',
    sprint_id: 's1',
    title: 'Billing API',
    story_points: 5,
    status: 'todo',
    blocked_by: [],
    version: 1,
  };
  patchCount = 0;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, options = {}) => {
    const path = String(url);
    let body = [];
    let status = 200;
    if (path === '/projects/p1/sprints/s1/issues') body = [issue, blocker];
    else if (path === '/projects/p1/sprints')
      body = [
        {
          id: 's1',
          project_id: 'p1',
          name: 'Sprint 6',
          start_date: '2020-01-01',
          end_date: '2099-12-31',
          committed_story_points: 20,
          closed_at: null,
        },
      ];
    else if (path === '/projects/p1/issues/i1/comments') body = [];
    else if (path === '/projects/p1/issues/i1' && options.method === 'PATCH') {
      patchCount += 1;
      if (patchCount === 1) {
        status = 503;
        body = { detail: 'Temporary network failure' };
      } else {
        const payload = JSON.parse(options.body);
        issue = { ...issue, blocked_by: payload.blocked_by, version: issue.version + 1 };
        body = issue;
      }
    } else if (path === '/auth/me') body = { id: 'u1', name: 'Ada' };
    else if (path.endsWith('/projects/p1')) body = { id: 'p1', name: 'Atlas', key: 'ATL' };
    else if (path.endsWith('/access')) body = { project_id: 'p1', roles: ['delivery_lead'] };
    else if (/summary|narrative|standup|history|notifications|inbox/.test(path)) body = null;
    return { ok: status < 400, status, headers: { get: () => null }, json: async () => body };
  });
  vi.resetModules();
  await import('../product.js');
  await settle();
  document.querySelector('.issue-card[data-issue="i1"]').click();
  await settle();
});

test('a failed dependency edit remains unsaved and can be retried safely', async () => {
  const select = document.querySelector('#add-blocker');
  select.value = 'i2';
  select.dispatchEvent(new Event('change', { bubbles: true }));
  await settle();

  expect(document.querySelector('.blockers [role="alert"]').textContent).toContain(
    'Temporary network failure',
  );
  expect(document.querySelector('.blockers').textContent).toContain('Nothing. This can start');
  expect(document.querySelector('#add-blocker').value).toBe('');
  expect(
    JSON.parse(fetch.mock.calls.find(([, options]) => options?.method === 'PATCH')[1].body),
  ).toEqual({ blocked_by: ['i2'], expected_version: 1 });

  document.querySelector('#retry-blocker-change').click();
  await settle();

  expect(document.querySelector('.blocker-list').textContent).toContain('Billing API');
  expect(document.querySelector('.blockers [role="alert"]')).toBeNull();
  expect(patchCount).toBe(2);
});
