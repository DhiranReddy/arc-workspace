/**
 * The time tracker: started from a story's panel, counting on its own, and
 * stopped into the sprint's log.
 */
import { expect, test, vi } from 'vitest';

const settle = async () => {
  for (let turn = 0; turn < 8; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

test('a story is timed from its panel, and the dashboard counts and stops it', async () => {
  localStorage.setItem('aas_user', JSON.stringify({ id: 'u1', name: 'Ada' }));
  localStorage.setItem('aas_token', 'token');
  localStorage.setItem('aas_project', JSON.stringify({ id: 'p1', name: 'Atlas', key: 'ATL' }));
  localStorage.setItem('aas_view', JSON.stringify('work'));
  const story = {
    id: 'i1',
    sprint_id: 's1',
    title: 'Refunds',
    description: '',
    issue_type: 'story',
    story_points: 3,
    status: 'in_progress',
    assignee_id: 'u1',
    blocked_by: [],
    version: 1,
    number: 4,
  };
  const posted = [];
  let currentTimer = null;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, options = {}) => {
    const path = String(url);
    let body = [];
    if (options.method === 'POST' && path.includes('/timer')) {
      posted.push(path.split('/p1')[1]);
      body = path.endsWith('/stop')
        ? { logged_hours: 1.25, label: 'ATL-4 Refunds' }
        : { issue_id: 'i1', label: 'ATL-4 Refunds', running: true, elapsed_seconds: 3599 };
      currentTimer = path.endsWith('/stop') ? null : body;
    } else if (path.endsWith('/timer')) body = currentTimer;
    else if (path.endsWith('/sprints/s1/issues')) body = [story];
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
  vi.useFakeTimers({ toFake: ['setInterval', 'Date'] });
  vi.resetModules();
  await import('../product.js');
  await settle();

  document.querySelector('[data-issue="i1"]').click();
  await settle();
  document.querySelector('#time-issue').click();
  await settle();
  expect(posted).toEqual(['/timer']);
  expect(document.querySelector('.timing').textContent).toBe('Being timed');

  document.querySelector('#close-issue').click();
  document.querySelector('[data-view="overview"]').click();
  await settle();
  expect(document.querySelector('#timer-clock').textContent).toBe('00:59:59');
  vi.advanceTimersByTime(2000);
  expect(document.querySelector('#timer-clock').textContent).toBe('01:00:01');

  document.querySelector('#timer-stop').click();
  await settle();
  expect(posted).toEqual(['/timer', '/timer/stop']);
  expect(document.querySelector('#timer-clock')).toBeNull();
  vi.useRealTimers();
});
