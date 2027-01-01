import { beforeEach, expect, test, vi } from 'vitest';

const settle = async () => {
  for (let step = 0; step < 10; step += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

beforeEach(async () => {
  localStorage.clear();
  document.body.innerHTML = '';
  localStorage.setItem('aas_user', JSON.stringify({ id: 'u1', name: 'Ada' }));
  localStorage.setItem('aas_token', 'token');
  localStorage.setItem('aas_project', JSON.stringify({ id: 'p1', name: 'Atlas', key: 'ATL' }));
  localStorage.setItem('aas_view', JSON.stringify('sprints'));
  localStorage.setItem(
    'aas_sprints',
    JSON.stringify([
      {
        id: 's1',
        name: 'Archived',
        commitment: 3,
        closed_at: '2026-09-18',
        start: '2026-09-07',
        end: '2026-09-18',
        status: 'Closed',
      },
    ]),
  );
  let ledgerRead = 0;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (path) => {
    const url = String(path);
    if (url.startsWith('/projects/p1/sprints/s1/issues')) {
      ledgerRead += 1;
      if (ledgerRead === 2) {
        return { ok: false, status: 503, json: async () => ({ detail: 'Unavailable' }) };
      }
      return {
        ok: true,
        status: 200,
        json: async () => [
          {
            id: 'i1',
            number: 1,
            title: 'Delivered story',
            status: 'done',
            sprint_id: 's1',
            points: 3,
            assignee_id: 'u1',
          },
        ],
      };
    }
    let body = [];
    if (url === '/auth/me') body = { id: 'u1', name: 'Ada' };
    else if (url.endsWith('/projects/p1')) body = { id: 'p1', name: 'Atlas', key: 'ATL' };
    else if (url.endsWith('/access')) body = { project_id: 'p1', roles: ['delivery_lead'] };
    else if (url === '/projects/p1/sprints')
      body = [
        {
          id: 's1',
          name: 'Archived',
          committed_story_points: 3,
          closed_at: '2026-09-18',
          start_date: '2026-09-07',
          end_date: '2026-09-18',
        },
      ];
    else if (/summary|narrative|standup|history|notifications|inbox/.test(url)) body = null;
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => body };
  });
  vi.resetModules();
  (await import('../modules/state.js')).state.year = 2026; // the year of this file's sprints
  await import('../product.js');
  await settle();
});

test('a failed sprint ledger read can be retried in place', async () => {
  document.querySelector('[data-sprint-ledger="s1"]').click();
  await settle();

  const error = document.querySelector('.sprint-ledger-detail [role="alert"]');
  expect(error.textContent).toContain('Unavailable');
  expect(error.querySelector('[data-sprint-ledger="s1"]').textContent).toContain(
    'Retry story ledger',
  );

  error.querySelector('[data-sprint-ledger="s1"]').click();
  await settle();

  const ledger = document.querySelector('.sprint-ledger-detail').textContent;
  expect(ledger).toContain('ATL-1 · Delivered story');
  expect(ledger).toContain('Delivered');
  expect(fetch.mock.calls.map(([path]) => String(path))).toContain(
    '/projects/p1/sprints/s1/issues?include_carried=true',
  );
  expect(
    fetch.mock.calls.filter(([path]) => String(path).startsWith('/projects/p1/sprints/s1/issues')),
  ).toHaveLength(3);
});
