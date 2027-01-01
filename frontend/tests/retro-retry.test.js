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
  let retroReads = 0;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
    const path = String(url);
    if (path === '/projects/p1/sprints/s1/retro') {
      retroReads += 1;
      if (retroReads === 1)
        return { ok: false, status: 503, json: async () => ({ detail: 'Unavailable' }) };
      return {
        ok: true,
        status: 200,
        json: async () => ({
          sprint_id: 's1',
          facts: ['Delivered 18 of 20 committed points (90%).'],
          went_well: ['Delivery held steady.'],
          to_improve: [],
          actions: ['Split billing work before planning.'],
          generated_by: 'rules',
        }),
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
          name: 'Sprint 6',
          start_date: '2026-01-05',
          end_date: '2026-01-16',
          committed_story_points: 20,
          closed_at: '2026-01-16T17:00:00Z',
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

test('a failed retrospective stays open and can be retried in place', async () => {
  document.querySelector('[data-retro="s1"]').click();
  await settle();

  const error = document.querySelector('.retro [role="alert"]');
  expect(error.textContent).toContain('Unavailable');
  expect(error.querySelector('[data-retro="s1"]').textContent).toContain('Retry retrospective');

  error.querySelector('[data-retro="s1"]').click();
  await settle();

  expect(document.querySelector('.retro-facts').textContent).toContain('Delivered 18 of 20');
  expect(
    fetch.mock.calls.filter(([url]) => String(url) === '/projects/p1/sprints/s1/retro'),
  ).toHaveLength(2);
});
