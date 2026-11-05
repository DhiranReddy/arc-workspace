import { beforeEach, expect, test, vi } from 'vitest';

const settle = async () => {
  for (let turn = 0; turn < 12; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

let conflictStory = false;

beforeEach(async () => {
  localStorage.clear();
  document.body.innerHTML = '';
  localStorage.setItem('aas_user', JSON.stringify({ id: 'u1', name: 'Ada' }));
  localStorage.setItem('aas_token', 'token');
  localStorage.setItem('aas_project', JSON.stringify({ id: 'p1', name: 'Atlas', key: 'ATL' }));
  localStorage.setItem('aas_view', JSON.stringify('backlog'));
  conflictStory = false;
  let failedStoryRetry = false;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, options = {}) => {
    const path = String(url);
    let body = [];
    let status = 200;
    if (path === '/projects/p1/backlog/review')
      body = {
        duplicates: [],
        unclear: [],
        unestimated: [
          { issue_id: 'i1', label: 'ATL-1 Billing summary' },
          { issue_id: 'i2', label: 'ATL-2 Billing export' },
        ],
        missing_acceptance: [],
        oversized: [],
        dependency_gaps: [],
        skill_gaps: [],
        checked: 2,
      };
    else if (path === '/projects/p1/backlog/estimate')
      body = {
        estimates: [
          {
            issue_id: 'i1',
            label: 'ATL-1 Billing summary',
            story_points: 5,
            expected_version: 1,
            why: 'Related work.',
          },
          {
            issue_id: 'i2',
            label: 'ATL-2 Billing export',
            story_points: 3,
            expected_version: 1,
            why: 'Small export.',
          },
        ],
        generated_by: 'rules',
        note: '',
      };
    else if (options.method === 'PATCH' && path.endsWith('/issues/i1') && conflictStory) {
      status = 409;
      body = { detail: 'Someone else changed this story while you were editing it.' };
    } else if (
      options.method === 'PATCH' &&
      path.endsWith('/issues/i2') &&
      !failedStoryRetry &&
      !conflictStory
    ) {
      failedStoryRetry = true;
      status = 503;
      body = { detail: 'Temporary write failure' };
    } else if (options.method === 'PATCH') body = {};
    else if (path === '/auth/me') body = { id: 'u1', name: 'Ada' };
    else if (path.endsWith('/projects/p1')) body = { id: 'p1', name: 'Atlas', key: 'ATL' };
    else if (path.endsWith('/access')) body = { project_id: 'p1', roles: ['delivery_lead'] };
    else if (path.endsWith('/backlog?limit=100'))
      body = [
        { id: 'i1', number: 1, title: 'Billing summary', status: 'todo', sprint_id: null },
        { id: 'i2', number: 2, title: 'Billing export', status: 'todo', sprint_id: null },
      ];
    else if (/summary|narrative|standup|history|notifications|inbox/.test(path)) body = null;
    return { ok: status < 400, status, headers: { get: () => null }, json: async () => body };
  });
  vi.resetModules();
  await import('../product.js');
  await settle();
  document.querySelector('#tidy-backlog').click();
  await settle();
  document.querySelector('#estimate-backlog').click();
  await settle();
});

test('partial estimate writes retain edited failed rows for an exact retry', async () => {
  document.querySelector('[data-estimate-points="i1"]').value = '8';
  document.querySelector('[data-estimate-points="i2"]').value = '4';
  document.querySelector('#estimates-apply').click();
  await settle();

  expect(document.querySelector('.tidy [role="alert"]').textContent).toContain(
    '1 estimate saved; 1 could not be saved',
  );
  expect(document.querySelector('[data-estimate="i1"]')).toBeNull();
  expect(document.querySelector('[data-estimate="i2"]').checked).toBe(true);
  expect(document.querySelector('[data-estimate-points="i2"]').value).toBe('4');

  document.querySelector('#estimates-apply').click();
  await settle();

  const writes = fetch.mock.calls
    .filter(([url, options]) => options?.method === 'PATCH' && /\/issues\/i[12]$/.test(String(url)))
    .map(([url, options]) => [String(url).split('/').at(-1), JSON.parse(options.body)]);
  expect(writes).toEqual([
    ['i1', { story_points: 8, expected_version: 1 }],
    ['i2', { story_points: 4, expected_version: 1 }],
    ['i2', { story_points: 4, expected_version: 1 }],
  ]);
  expect(document.querySelector('.tidy [role="alert"]')).toBeNull();
  expect(document.querySelector('#estimates-apply')).toBeNull();
});

test('selected estimates outside the whole-number range are rejected before writing', async () => {
  document.querySelector('[data-estimate-points="i1"]').value = '100.5';
  document.querySelector('#estimates-apply').click();
  await settle();

  expect(document.querySelector('.tidy [role="alert"]').textContent).toContain(
    'whole numbers from 1 to 100',
  );
  expect(document.querySelector('[data-estimate-points="i1"]').getAttribute('aria-invalid')).toBe(
    'true',
  );
  expect(
    fetch.mock.calls.filter(
      ([url, options]) => options?.method === 'PATCH' && /\/issues\/i[12]$/.test(String(url)),
    ),
  ).toHaveLength(0);
});

test('a changed story estimate is fenced by its version and cannot be blindly retried', async () => {
  conflictStory = true;
  document.querySelector('#estimates-apply').click();
  await settle();

  const write = fetch.mock.calls.find(
    ([url, options]) => String(url).endsWith('/issues/i1') && options?.method === 'PATCH',
  );
  expect(JSON.parse(write[1].body)).toEqual({ story_points: 5, expected_version: 1 });
  expect(document.querySelector('.tidy [role="alert"]').textContent).toContain(
    '1 story changed since these estimates were prepared',
  );
  expect(document.querySelector('[data-estimate="i1"]').disabled).toBe(true);
  expect(document.querySelector('[data-estimate-points="i1"]').disabled).toBe(true);
  expect(document.querySelector('#estimates-apply').disabled).toBe(true);
});
