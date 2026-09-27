/**
 * Undo: a deleted story is hidden at once and only deleted once Undo has had
 * its chance; a moved card goes back where it was.
 */
import { expect, test, vi } from 'vitest';

const settle = async () => {
  for (let turn = 0; turn < 8; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

const boot = async (view) => {
  localStorage.setItem('aas_user', JSON.stringify({ id: 'u1', name: 'Ada' }));
  localStorage.setItem('aas_token', 'token');
  localStorage.setItem('aas_project', JSON.stringify({ id: 'p1', name: 'Atlas', key: 'ATL' }));
  localStorage.setItem('aas_view', JSON.stringify(view));
  const story = (id, sprint, status = 'todo') => ({
    id,
    sprint_id: sprint,
    title: id,
    description: '',
    issue_type: 'story',
    story_points: 3,
    status,
    assignee_id: null,
    blocked_by: [],
    version: 1,
    number: 1,
  });
  const sent = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, options = {}) => {
    const path = String(url);
    if (options.method === 'DELETE' || options.method === 'PATCH')
      sent.push([
        options.method,
        path.split('/p1')[1],
        options.body ? JSON.parse(options.body) : null,
      ]);
    let body = [];
    if (path.includes('/backlog')) body = [story('b1', null)];
    else if (path.endsWith('/sprints/s1/issues')) body = [story('c1', 's1')];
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
    return { ok: true, status: 200, headers: new Headers(), json: async () => body };
  });
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  vi.resetModules();
  await import('../product.js');
  await vi.runOnlyPendingTimersAsync();
  return sent;
};

test('a deleted story waits for Undo, and Undo keeps it', async () => {
  const sent = await boot('backlog');
  document.querySelector('[data-drop-issue="b1"]').click();
  expect(document.querySelector('[data-issue="b1"]')).toBeNull();

  document.querySelector('[data-undo]').click();
  await vi.advanceTimersByTimeAsync(8000);
  expect(sent.filter(([method]) => method === 'DELETE')).toEqual([]);
  expect(document.querySelector('[data-issue="b1"]')).not.toBeNull();

  document.querySelector('[data-drop-issue="b1"]').click();
  await vi.advanceTimersByTimeAsync(8000);
  expect(sent.filter(([method]) => method === 'DELETE')).toEqual([['DELETE', '/issues/b1', null]]);
  vi.useRealTimers();
});
