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
  let memoryWrites = 0;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    const path = String(url);
    if (path === '/projects/p1/sprints/s1/retro')
      return {
        ok: true,
        status: 200,
        json: async () => ({
          sprint_id: 's1',
          facts: ['Delivered 18 of 20 committed points.'],
          went_well: ['Delivery held steady.'],
          to_improve: ['Estimates ran low.'],
          actions: ['Split billing work before planning.'],
          generated_by: 'rules',
        }),
      };
    if (path === '/projects/p1/memories' && init?.method === 'POST') {
      memoryWrites += 1;
      if (memoryWrites === 1)
        return { ok: false, status: 503, json: async () => ({ detail: 'Unavailable' }) };
      return { ok: true, status: 201, json: async () => [] };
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
          start_date: '2026-09-07',
          end_date: '2026-09-18',
          committed_story_points: 20,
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
  document.querySelector('[data-retro="s1"]').click();
  await settle();
});

test('a failed retrospective save preserves selected takeaways and supports retry', async () => {
  document.querySelector('[data-retro-item="to_improve:0"]').checked = false;
  document.querySelector('#retro-save').click();
  await settle();

  const error = document.querySelector('.retro [role="alert"]');
  expect(error.textContent).toContain('Unavailable');
  expect(error.textContent).toContain('Your selections are still here');
  expect(document.querySelector('[data-retro-item="went_well:0"]').checked).toBe(true);
  expect(document.querySelector('[data-retro-item="to_improve:0"]').checked).toBe(false);
  expect(document.querySelector('[data-retro-item="actions:0"]').checked).toBe(true);

  document.querySelector('#retro-save').click();
  await settle();

  const writes = fetch.mock.calls.filter(
    ([url, init]) => String(url) === '/projects/p1/memories' && init?.method === 'POST',
  );
  expect(writes).toHaveLength(2);
  expect(JSON.parse(writes[0][1].body)).toEqual(JSON.parse(writes[1][1].body));
  expect(JSON.parse(writes[1][1].body)).toEqual([
    { kind: 'event', summary: 'Sprint 6: Delivery held steady.' },
    { kind: 'decision', summary: 'Sprint 6: Split billing work before planning.' },
  ]);
  expect(document.querySelector('.retro')).toBeNull();
});
