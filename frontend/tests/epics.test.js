/**
 * Epics and labels: on the card, as board filters, and edited in the panel.
 */
import { expect, test, vi } from 'vitest';

const settle = async () => {
  for (let turn = 0; turn < 8; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

test('a story shows its epic and labels, filters by them, and saves changes to them', async () => {
  localStorage.setItem('aas_user', JSON.stringify({ id: 'u1', name: 'Ada' }));
  localStorage.setItem('aas_token', 'token');
  localStorage.setItem('aas_project', JSON.stringify({ id: 'p1', name: 'Atlas', key: 'ATL' }));
  const story = (id, title, epic, labels) => ({
    id,
    sprint_id: 's1',
    title,
    description: '',
    issue_type: 'story',
    story_points: 3,
    status: 'todo',
    assignee_id: null,
    blocked_by: [],
    version: 1,
    number: 1,
    epic_id: epic,
    labels,
  });
  const epics = [
    { id: 'e1', name: 'Payments', stories: 1, done_stories: 0, points: 3, done_points: 0 },
    { id: 'e2', name: 'Onboarding', stories: 0, done_stories: 0, points: 0, done_points: 0 },
  ];
  const sent = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, options = {}) => {
    const path = String(url);
    if (options.method === 'PATCH') sent.push(JSON.parse(options.body));
    let body = [];
    if (path.endsWith('/sprints/s1/issues'))
      body = [story('i1', 'Cards', 'e1', ['ios']), story('i2', 'Login', null, ['web'])];
    else if (path.endsWith('/epics')) body = epics;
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

  const card = document.querySelector('[data-issue="i1"]');
  expect(card.querySelector('.epic-chip').textContent).toBe('Payments');
  expect(card.querySelector('.label-chip').textContent).toBe('ios');

  const pick = (selector, value) => {
    const select = document.querySelector(selector);
    select.value = value;
    select.dispatchEvent(new Event('change'));
  };
  pick('#issue-epic', 'e1');
  expect(document.querySelector('[data-issue="i2"]')).toBeNull();
  pick('#issue-epic', 'all');
  pick('#issue-label', 'web');
  expect(document.querySelector('[data-issue="i1"]')).toBeNull();
  expect(document.querySelector('[data-issue="i2"]')).not.toBeNull();

  document.querySelector('[data-issue="i2"]').click();
  await settle();
  document.querySelector('#issue-epic-pick').value = 'e2';
  document.querySelector('#issue-labels').value = 'web, Web , API';
  document.querySelector('#save-issue').click();
  await settle();

  expect(sent).toEqual([{ epic_id: 'e2', labels: ['web', 'api'], expected_version: 1 }]);
});
