/**
 * render() paints; commit() paints and refetches.
 *
 * Before that split, render() synced, so every tab click and every keystroke in
 * the board search box refetched the whole workspace.
 */
import { beforeEach, expect, test, vi } from 'vitest';

const projectPaths = () =>
  globalThis.fetch.mock.calls
    .map(([path]) => String(path))
    .filter((p) => p.startsWith('/projects'));

const boot = async () => {
  localStorage.setItem('aas_user', JSON.stringify({ id: 'u1', name: 'Ada' }));
  localStorage.setItem('aas_token', 'token');
  localStorage.setItem('aas_project', JSON.stringify({ id: 'p1', name: 'Atlas', key: 'ATL' }));
  localStorage.setItem(
    'aas_sprints',
    JSON.stringify([
      {
        id: 's1',
        name: 'S6',
        commitment: 20,
        status: 'Current',
        start: '2026-09-07',
        end: '2026-09-11',
      },
    ]),
  );
  localStorage.setItem('aas_members', JSON.stringify([{ id: 'u1', name: 'Ada', focus: 'API' }]));
  vi.resetModules();
  await import('../product.js');
  await Promise.resolve();
};

beforeEach(() => {
  localStorage.clear();
  document.body.innerHTML = '';
  // Fail every request: the point is which calls are attempted, not their results.
  vi.spyOn(globalThis, 'fetch').mockResolvedValue({
    ok: false,
    status: 500,
    json: async () => ({}),
  });
});

test('booting hydrates the workspace once', async () => {
  await boot();
  expect(projectPaths().length).toBeGreaterThan(0);
});

test('switching view does not refetch anything', async () => {
  await boot();
  globalThis.fetch.mockClear();

  document.querySelector('[data-view="team"]').click();
  await Promise.resolve();

  expect(projectPaths()).toEqual([]);
  expect(document.querySelector('[data-view="team"]').className).toContain('active');
});

test('typing in the board search does not refetch per keystroke', async () => {
  await boot();
  document.querySelector('[data-view="work"]').click();
  await Promise.resolve();
  globalThis.fetch.mockClear();

  document.querySelector('#issue-search').focus();
  for (const value of ['c', 'ch', 'che', 'chec']) {
    // Re-query each time: the previous keystroke replaced the whole document.
    const search = document.querySelector('#issue-search');
    search.value = value;
    search.dispatchEvent(new Event('input', { bubbles: true }));
  }
  await Promise.resolve();

  expect(projectPaths()).toEqual([]);
  // The query still took effect, and the caret survived the repaints.
  expect(document.querySelector('#issue-search').value).toBe('chec');
  expect(document.activeElement.id).toBe('issue-search');
});

test('paging the sprint year does not refetch', async () => {
  await boot();
  document.querySelector('[data-view="sprints"]').click();
  await Promise.resolve();
  globalThis.fetch.mockClear();

  document.querySelector('#next-year').click();
  document.querySelector('#prev-year').click();
  await Promise.resolve();

  expect(projectPaths()).toEqual([]);
});
