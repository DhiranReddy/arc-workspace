/**
 * The backlog is ranked by hand: dragged, or moved with Alt+arrows. Only the
 * moved story is written, with a rank halfway between its new neighbours.
 */
import { expect, test, vi } from 'vitest';

const settle = async () => {
  for (let turn = 0; turn < 8; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

test('a story is ranked by keyboard and by dropping it on another', async () => {
  localStorage.setItem('aas_user', JSON.stringify({ id: 'u1', name: 'Ada' }));
  localStorage.setItem('aas_token', 'token');
  localStorage.setItem('aas_project', JSON.stringify({ id: 'p1', name: 'Atlas', key: 'ATL' }));
  localStorage.setItem('aas_view', JSON.stringify('backlog'));
  const story = (id, number) => ({
    id,
    sprint_id: null,
    title: id,
    description: '',
    issue_type: 'story',
    story_points: 3,
    status: 'todo',
    assignee_id: null,
    blocked_by: [],
    version: 1,
    number,
    rank: null,
  });
  const ranks = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, options = {}) => {
    if (options.method === 'PATCH') ranks.push(JSON.parse(options.body).rank);
    const body = String(url).includes('/backlog')
      ? [story('A', 1), story('B', 2), story('C', 3)]
      : /summary|narrative|standup|history/.test(String(url))
        ? null
        : [];
    return { ok: true, status: 200, headers: new Headers(), json: async () => body };
  });
  vi.resetModules();
  await import('../product.js');
  await settle();
  const order = () =>
    [...document.querySelectorAll('.backlog-row')].map((row) => row.dataset.issue).join('');
  expect(order()).toBe('ABC');

  document
    .querySelector('[data-open-issue="C"]')
    .dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true }));
  expect(order()).toBe('ACB');
  expect(document.activeElement.dataset.openIssue).toBe('C');
  await settle();

  const drop = new Event('drop');
  drop.dataTransfer = { getData: () => 'B' };
  document.querySelector('.backlog-row[data-issue="A"]').dispatchEvent(drop);
  expect(order()).toBe('BAC');
  expect(ranks).toEqual([1.5, 0]);
});
