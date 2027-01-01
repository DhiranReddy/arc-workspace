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
  let historyIssueReads = 0;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
    const path = String(url);
    if (path === '/projects/p1/sprints/s1/issues') {
      historyIssueReads += 1;
      if (historyIssueReads === 2)
        return { ok: false, status: 503, json: async () => ({ detail: 'Unavailable' }) };
      return {
        ok: true,
        status: 200,
        json: async () => [
          {
            id: 'i1',
            number: 1,
            title: 'Delivered story',
            status: 'done',
            story_points: 3,
            assignee_id: 'u1',
          },
        ],
      };
    }
    let body = [];
    if (path === '/auth/me') body = { id: 'u1', name: 'Ada' };
    else if (path.endsWith('/projects/p1')) body = { id: 'p1', name: 'Atlas', key: 'ATL' };
    else if (path.endsWith('/access')) body = { project_id: 'p1', roles: ['delivery_lead'] };
    else if (path.endsWith('/sprints'))
      body = [
        {
          id: 's1',
          project_id: 'p1',
          name: 'Archived',
          start_date: '2026-09-07',
          end_date: '2026-09-18',
          committed_story_points: 3,
          closed_at: '2026-09-18T17:00:00Z',
        },
      ];
    else if (/summary|narrative|standup|history|notifications|inbox/.test(path)) body = null;
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => body };
  });
  vi.resetModules();
  (await import('../modules/state.js')).state.year = 2026; // the year of this file's sprints
  await import('../product.js');
  await settle();
  document.querySelector('[data-view="sprints"]').click();
  await settle();
});

test('a failed sprint review read stays open and can be retried in place', async () => {
  document.querySelector('[data-sprint-review="s1"]').click();
  await settle();

  const error = document.querySelector('.sprint-review-story [role="alert"]');
  expect(error.textContent).toContain('Unavailable');
  expect(error.querySelector('[data-sprint-review="s1"]').textContent).toContain(
    'Retry review story',
  );

  error.querySelector('[data-sprint-review="s1"]').click();
  await settle();

  expect(document.querySelector('#sprint-review-draft').value).toContain(
    'Delivered: 1 story, 3 points.',
  );
  expect(document.querySelector('.review-evidence').textContent).toContain(
    'ATL-1 · Delivered story',
  );
  expect(
    fetch.mock.calls.filter(([url]) => String(url) === '/projects/p1/sprints/s1/issues'),
  ).toHaveLength(3);
});
