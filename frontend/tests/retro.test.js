/**
 * A sprint's retrospective: drafted, trimmed by a person, and kept in the
 * team's memory -- next steps as decisions, each named for its sprint.
 */
import { expect, test, vi } from 'vitest';

const settle = async () => {
  for (let turn = 0; turn < 10; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

test('the ticked lines are saved to memory, and only those', async () => {
  localStorage.setItem('aas_user', JSON.stringify({ id: 'u1', name: 'Ada' }));
  localStorage.setItem('aas_token', 'token');
  localStorage.setItem('aas_project', JSON.stringify({ id: 'p1', name: 'Atlas', key: 'ATL' }));
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    const path = String(url);
    let body = [];
    if (path === '/projects/p1/sprints/s1/retro') {
      body = {
        sprint_id: 's1',
        facts: ['Delivered 18 of 20 committed points (90%).'],
        went_well: ['Delivery held steady.'],
        to_improve: ['Two stories waited on billing.', 'Estimates ran low.'],
        actions: ['Split billing work before planning.'],
        generated_by: 'Qwen2.5-7B-Instruct-4bit (local)',
      };
    } else if (path.endsWith('/sprints')) {
      body = [
        {
          id: 's1',
          project_id: 'p1',
          name: 'Sprint 6',
          goal: '',
          start_date: '2026-01-05',
          end_date: '2026-01-16',
          committed_story_points: 20,
          closed_at: '2026-01-16T17:00:00Z',
        },
      ];
    } else if (/summary|narrative|standup|history/.test(path)) body = null;
    return { ok: true, status: 200, json: async () => body };
  });
  vi.resetModules();
  const { state } = await import('../modules/state.js');
  state.year = 2026;
  await import('../product.js');
  await settle();
  document.querySelector('[data-view="sprints"]').click();
  await settle();
  document.querySelector('[data-retro="s1"]').click();
  await settle();

  expect(document.querySelector('.retro-facts').textContent).toContain('Delivered 18 of 20');
  document.querySelector('[data-retro-item="to_improve:1"]').checked = false;
  document.querySelector('#retro-save').click();
  await settle();

  const [, init] = globalThis.fetch.mock.calls.find(
    ([url, i]) => String(url) === '/projects/p1/memories' && i?.method === 'POST',
  );
  expect(JSON.parse(init.body)).toEqual([
    { kind: 'event', summary: 'Sprint 6: Delivery held steady.' },
    { kind: 'event', summary: 'Sprint 6: Two stories waited on billing.' },
    { kind: 'decision', summary: 'Sprint 6: Split billing work before planning.' },
  ]);
});
