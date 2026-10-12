/**
 * A team's own board columns: cards sit in them, a limit shows when passed,
 * dropping a card sends its column, and a lead edits them in place.
 */
import { expect, test, vi } from 'vitest';

const settle = async () => {
  for (let turn = 0; turn < 8; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

test('cards sit in the team’s columns, and a lead adds one', async () => {
  const columns = [
    { id: 'todo', name: 'To do', status: 'todo', limit: null },
    { id: 'done', name: 'Done', status: 'done', limit: null },
    { id: 'doing', name: 'Doing', status: 'in_progress', limit: null },
    { id: 'review', name: 'In review', status: 'in_progress', limit: 1 },
  ];
  const project = { id: 'p1', name: 'Atlas', key: 'ATL', owner_id: 'u1', columns };
  localStorage.setItem('aas_user', JSON.stringify({ id: 'u1', name: 'Ada' }));
  localStorage.setItem('aas_token', 'token');
  localStorage.setItem('aas_project', JSON.stringify(project));
  localStorage.setItem('aas_projects', JSON.stringify([project]));
  localStorage.setItem('aas_view', JSON.stringify('work'));
  const story = (id, status, column) => ({
    id,
    sprint_id: 's1',
    title: id,
    description: '',
    issue_type: 'story',
    story_points: 3,
    status,
    column,
    assignee_id: null,
    blocked_by: [],
    version: 1,
    number: 1,
  });
  const sent = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, options = {}) => {
    const path = String(url);
    if (options.method === 'PATCH') {
      sent.push(JSON.parse(options.body));
      return { ok: true, status: 200, json: async () => project };
    }
    let body = [];
    if (path.endsWith('/sprints/s1/issues'))
      body = [
        story('A', 'in_progress', 'review'),
        story('B', 'in_progress', 'review'),
        story('C', 'in_progress', null),
        // Its column belongs to another state now: it shows in its state's first.
        story('D', 'todo', 'review'),
      ];
    else if (path.endsWith('/projects')) body = [project];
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

  const inColumn = (id) =>
    [...document.querySelectorAll(`[data-column="${id}"] .issue-card`)].map(
      (card) => card.dataset.issue,
    );
  // In state order, whatever order they were saved in.
  expect([...document.querySelectorAll('.board-column')].map((c) => c.dataset.column)).toEqual([
    'todo',
    'doing',
    'review',
    'done',
  ]);
  expect(inColumn('review')).toEqual(['A', 'B']);
  expect(inColumn('doing')).toEqual(['C']);
  expect(inColumn('todo')).toEqual(['D']);
  expect(document.querySelector('[data-column="review"]').classList).toContain('over-limit');

  // Background organization/project reads must not detach a native drag source.
  const source = document.querySelector('[data-issue="D"]');
  const drag = new Event('dragstart', { bubbles: true });
  drag.dataTransfer = { setData: () => {} };
  source.dispatchEvent(drag);
  document.dispatchEvent(new Event('aas:synced'));
  expect(source.isConnected).toBe(true);
  expect(document.querySelector('[data-issue="D"]')).toBe(source);
  source.dispatchEvent(new Event('dragend', { bubbles: true }));
  expect(source.isConnected).toBe(false);

  const drop = new Event('drop');
  drop.dataTransfer = { getData: () => 'C' };
  document.querySelector('[data-drop="review"]').dispatchEvent(drop);
  await settle();
  expect(sent.shift()).toEqual({ column: 'review' });

  document.querySelector('#edit-columns').click();
  document.querySelector('#column-add').click();
  document.querySelector('[data-col-name="4"]').value = 'QA check';
  document.querySelector('#columns-save').click();
  await settle();
  const saved = sent.shift().columns;
  expect(saved.at(-1)).toEqual({
    id: 'qa-check',
    name: 'QA check',
    status: 'in_progress',
    limit: null,
  });
  expect(saved.find((column) => column.id === 'review').limit).toBe(1);
});
