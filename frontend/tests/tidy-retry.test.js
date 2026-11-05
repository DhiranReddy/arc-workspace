import { beforeEach, expect, test, vi } from 'vitest';

const settle = async () => {
  for (let turn = 0; turn < 10; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

beforeEach(async () => {
  localStorage.clear();
  document.body.innerHTML = '';
  localStorage.setItem('aas_user', JSON.stringify({ id: 'u1', name: 'Ada' }));
  localStorage.setItem('aas_token', 'token');
  localStorage.setItem('aas_project', JSON.stringify({ id: 'p1', name: 'Atlas', key: 'ATL' }));
  localStorage.setItem('aas_view', JSON.stringify('backlog'));
  let reviewReads = 0;
  let estimateReads = 0;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
    const path = String(url);
    if (path === '/projects/p1/backlog/review') {
      reviewReads += 1;
      if (reviewReads === 1)
        return { ok: false, status: 503, json: async () => ({ detail: 'Unavailable' }) };
      return {
        ok: true,
        status: 200,
        json: async () => ({
          duplicates: [],
          unclear: [],
          unestimated: [{ issue_id: 'i1', label: 'ATL-1 Update billing screen' }],
          missing_acceptance: [],
          oversized: [],
          dependency_gaps: [],
          skill_gaps: [],
          checked: 1,
        }),
      };
    }
    if (path === '/projects/p1/backlog/estimate') {
      estimateReads += 1;
      if (estimateReads === 1)
        return {
          ok: false,
          status: 503,
          json: async () => ({ detail: 'Estimate service unavailable' }),
        };
      return {
        ok: true,
        status: 200,
        json: async () => ({
          estimates: [
            {
              issue_id: 'i1',
              label: 'ATL-1 Update billing screen',
              story_points: 5,
              expected_version: 1,
              why: 'Similar billing stories took five points.',
            },
          ],
          generated_by: 'rules',
          note: '',
        }),
      };
    }
    let body = [];
    if (path === '/auth/me') body = { id: 'u1', name: 'Ada' };
    else if (path.endsWith('/projects/p1')) body = { id: 'p1', name: 'Atlas', key: 'ATL' };
    else if (path.endsWith('/access')) body = { project_id: 'p1', roles: ['delivery_lead'] };
    else if (path.endsWith('/backlog?limit=100'))
      body = [
        {
          id: 'i1',
          number: 1,
          title: 'Update billing screen',
          status: 'todo',
          story_points: 3,
          sprint_id: null,
        },
      ];
    else if (/summary|narrative|standup|history|notifications|inbox/.test(path)) body = null;
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => body };
  });
  vi.resetModules();
  await import('../product.js');
  await settle();
});

test('a failed backlog check remains visible and can be retried in place', async () => {
  document.querySelector('#tidy-backlog').click();
  await settle();

  const error = document.querySelector('.tidy [role="alert"]');
  expect(error.textContent).toContain('Unavailable');
  expect(error.querySelector('#tidy-retry').textContent).toContain('Retry backlog check');

  error.querySelector('#tidy-retry').click();
  await settle();

  expect(document.querySelector('.tidy').textContent).toContain('1 stories looked at');
  expect(
    fetch.mock.calls.filter(([url]) => String(url) === '/projects/p1/backlog/review'),
  ).toHaveLength(2);
});

test('a failed estimate suggestion stays in the check panel and can be retried', async () => {
  document.querySelector('#tidy-backlog').click();
  await settle();
  document.querySelector('#tidy-retry').click();
  await settle();
  document.querySelector('#estimate-backlog').click();
  await settle();

  const error = document.querySelector('.tidy [role="alert"]');
  expect(error.textContent).toContain('Estimate service unavailable');
  expect(error.querySelector('#estimate-backlog').textContent).toContain('Retry estimates');

  error.querySelector('#estimate-backlog').click();
  await settle();

  expect(document.querySelector('.estimate-list').textContent).toContain(
    'ATL-1 Update billing screen',
  );
  expect(
    fetch.mock.calls.filter(([url]) => String(url) === '/projects/p1/backlog/estimate'),
  ).toHaveLength(2);
});
