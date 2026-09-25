/**
 * ⌘K finds any story in the project, not only the ones the page has loaded.
 *
 * The page holds the running sprint and the backlog's first hundred, so story
 * 300 of an import, or anything in a closed sprint, could not be found by name.
 */
import { expect, test, vi } from 'vitest';

const settle = async () => {
  for (let turn = 0; turn < 8; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

const farAway = {
  id: 'old',
  sprint_id: 's0',
  title: 'Ledger reconciliation',
  description: 'Matches payouts against the bank statement',
  issue_type: 'story',
  story_points: 8,
  status: 'done',
  assignee_id: null,
  blocked_by: [],
  version: 4,
  number: 12,
};

test('typing searches the server, and what it finds opens and saves like any story', async () => {
  // jsdom lays nothing out, so it has no scrolling to do.
  Element.prototype.scrollIntoView = () => {};
  localStorage.setItem('aas_user', JSON.stringify({ id: 'u1', name: 'Ada' }));
  localStorage.setItem('aas_token', 'token');
  localStorage.setItem('aas_project', JSON.stringify({ id: 'p1', name: 'Atlas', key: 'ATL' }));
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    const path = String(url);
    let body = [];
    if (path.includes('/issues?q=')) body = [farAway];
    else if (init?.method === 'PATCH') body = farAway;
    else if (/summary|narrative|standup|history/.test(path)) body = null;
    return { ok: true, status: 200, json: async () => body };
  });
  vi.resetModules();
  await import('../product.js');
  await settle();

  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true }));
  const input = document.querySelector('#palette-input');
  input.value = 'bank statement'; // In its description, which the list does not show.
  input.dispatchEvent(new Event('input'));
  await new Promise((resolve) => setTimeout(resolve, 260));
  await settle();

  const asked = globalThis.fetch.mock.calls.map(([url]) => String(url));
  expect(asked).toContain('/projects/p1/issues?q=bank%20statement&limit=20');
  const item = [...document.querySelectorAll('.palette-item')].find((row) =>
    row.textContent.includes('Ledger reconciliation'),
  );
  expect(item.textContent).toContain('ATL-12');
  item.click();
  await settle();

  expect(document.querySelector('#issue-title').value).toBe('Ledger reconciliation');
  document.querySelector('#issue-points').value = '5';
  document.querySelector('#save-issue').click();
  await settle();

  const [, init] = globalThis.fetch.mock.calls.find(([, i]) => i?.method === 'PATCH');
  expect(JSON.parse(init.body)).toEqual({ story_points: 5, expected_version: 4 });
});
