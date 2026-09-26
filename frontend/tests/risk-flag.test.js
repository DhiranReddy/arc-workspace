/**
 * A story running long says so on its card, and why in its panel.
 */
import { expect, test, vi } from 'vitest';

const settle = async () => {
  for (let turn = 0; turn < 8; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

const WHY = 'In progress 9 working days; a 3-point story takes this team about 3.';

test('the card carries the flag and the panel the reason', async () => {
  localStorage.setItem('aas_user', JSON.stringify({ id: 'u1', name: 'Ada' }));
  localStorage.setItem('aas_token', 'token');
  localStorage.setItem('aas_project', JSON.stringify({ id: 'p1', name: 'Atlas', key: 'ATL' }));
  const story = (id, title, risk) => ({
    id,
    sprint_id: 's1',
    title,
    description: '',
    issue_type: 'story',
    story_points: 3,
    status: 'in_progress',
    assignee_id: null,
    blocked_by: [],
    version: 1,
    number: 1,
    risk,
  });
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
    const path = String(url);
    let body = [];
    if (path.endsWith('/sprints/s1/issues'))
      body = [story('i1', 'Long one', WHY), story('i2', 'On pace', null)];
    else if (path.endsWith('/sprints')) {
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
    } else if (/summary|narrative|standup|history/.test(path)) body = null;
    return { ok: true, status: 200, json: async () => body };
  });
  vi.resetModules();
  await import('../product.js');
  await settle();
  document.querySelector('[data-view="work"]').click();
  await settle();

  const flagged = document.querySelector('[data-issue="i1"] .risk-flag');
  expect(flagged.getAttribute('title')).toBe(WHY);
  expect(document.querySelector('[data-issue="i2"] .risk-flag')).toBeNull();

  document.querySelector('[data-issue="i1"]').click();
  await settle();
  expect(document.querySelector('.risk-note').textContent).toContain(WHY);
});
