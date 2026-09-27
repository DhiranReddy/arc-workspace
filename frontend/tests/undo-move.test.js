/** Undo after moving a card puts it back in the column it came from. */
import { expect, test, vi } from 'vitest';

test('a moved card goes back on Undo', async () => {
  localStorage.setItem('aas_user', JSON.stringify({ id: 'u1', name: 'Ada' }));
  localStorage.setItem('aas_token', 'token');
  localStorage.setItem('aas_project', JSON.stringify({ id: 'p1', name: 'Atlas', key: 'ATL' }));
  localStorage.setItem('aas_view', JSON.stringify('work'));
  const patched = [];
  // The server's copy of the card, moved by each PATCH.
  let column = 'todo';
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, options = {}) => {
    const path = String(url);
    if (options.method === 'PATCH') {
      patched.push(JSON.parse(options.body));
      column = patched.at(-1).column;
    }
    let body = [];
    if (path.endsWith('/sprints/s1/issues'))
      body = [
        {
          id: 'c1',
          sprint_id: 's1',
          title: 'Card',
          description: '',
          issue_type: 'story',
          story_points: 3,
          status: column,
          column,
          assignee_id: null,
          blocked_by: [],
          version: 1,
          number: 1,
        },
      ];
    else if (path.endsWith('/sprints'))
      body = [
        {
          id: 's1',
          project_id: 'p1',
          name: 'S1',
          goal: '',
          start_date: '2020-01-01',
          end_date: '2099-12-31',
          committed_story_points: 20,
          closed_at: null,
        },
      ];
    else if (/summary|narrative|standup|history/.test(path)) body = null;
    return { ok: true, status: 200, json: async () => body };
  });
  const settle = async () => {
    for (let turn = 0; turn < 40; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
  };
  vi.resetModules();
  await import('../product.js');
  await settle();

  const drop = new Event('drop');
  drop.dataTransfer = { getData: () => 'c1' };
  document.querySelector('[data-drop="done"]').dispatchEvent(drop);
  await settle();
  expect(document.querySelector('#toasts').textContent).toContain('Moved to Done.');
  document.querySelector('[data-undo]').click();
  await settle();

  expect(patched).toEqual([{ column: 'done' }, { column: 'todo' }]);
});
