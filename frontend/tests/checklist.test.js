/**
 * A story's checklist: shown on its card, and ticked, added to and pruned in
 * its panel -- each saved at once, without disturbing the rest of the panel.
 */
import { expect, test, vi } from 'vitest';

const settle = async () => {
  for (let turn = 0; turn < 8; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

let failNextChecklistSave = false;

test('ticking saves the list and leaves unsaved edits in place', async () => {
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
    status: 'todo',
    assignee_id: null,
    blocked_by: [],
    version: 4,
    number: 1,
    checklist: [
      { id: 'c1', text: 'Partial refunds', done: true },
      { id: 'c2', text: 'Webhook', done: false },
    ],
  };
  const sent = [];
  failNextChecklistSave = true;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, options = {}) => {
    const path = String(url);
    if (options.method === 'PATCH') {
      const body = JSON.parse(options.body);
      sent.push(body);
      if (body.checklist && failNextChecklistSave) {
        failNextChecklistSave = false;
        return {
          ok: false,
          status: 503,
          json: async () => ({ detail: 'Checklist write unavailable' }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ ...story, ...body, version: 5 }) };
    }
    let body = [];
    if (path.endsWith('/sprints/s1/issues')) body = [story];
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
  vi.resetModules();
  await import('../product.js');
  await settle();

  expect(document.querySelector('[data-issue="i1"] .issue-checks').textContent).toContain('(1/2)');
  document.querySelector('[data-issue="i1"]').click();
  await settle();
  document.querySelector('#issue-title').value = 'Refunds, renamed';

  const box = document.querySelector('[data-check-item="c2"]');
  box.checked = true;
  box.dispatchEvent(new Event('change'));
  await settle();
  expect(document.querySelector('#issue-drawer [role="alert"]').textContent).toContain(
    'Checklist write unavailable',
  );
  expect(document.querySelector('#issue-title').value).toBe('Refunds, renamed');
  expect(document.querySelector('[data-check-item="c2"]').checked).toBe(false);
  document.querySelector('#checklist-retry').click();
  await settle();
  expect(sent.slice(0, 2)).toEqual([
    {
      checklist: [
        { id: 'c1', text: 'Partial refunds', done: true },
        { id: 'c2', text: 'Webhook', done: true },
      ],
      expected_version: 4,
    },
    {
      checklist: [
        { id: 'c1', text: 'Partial refunds', done: true },
        { id: 'c2', text: 'Webhook', done: true },
      ],
      expected_version: 4,
    },
  ]);
  expect(sent.pop().checklist.map((item) => item.done)).toEqual([true, true]);
  expect(document.querySelector('#issue-title').value).toBe('Refunds, renamed');

  const add = document.querySelector('[data-check-new]');
  add.value = 'Email the customer';
  add.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
  await settle();
  expect(sent.pop().checklist.at(-1)).toEqual({ text: 'Email the customer' });

  document.querySelector('[data-check-remove="c1"]').click();
  await settle();
  expect(sent.pop().checklist.map((item) => item.id)).toEqual(['c2', undefined]);

  // The panel's own save carries the version the checklist moved it to.
  document.querySelector('#save-issue').click();
  await settle();
  expect(sent.pop()).toEqual({ title: 'Refunds, renamed', expected_version: 5 });
});
