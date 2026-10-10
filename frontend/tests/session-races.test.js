import { beforeAll, beforeEach, expect, test, vi } from 'vitest';

let state, resetWorkspace, persist;
const settle = async () => {
  for (let i = 0; i < 8; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};
const render = () => document.dispatchEvent(new Event('aas:synced'));

beforeAll(async () => {
  localStorage.clear();
  vi.spyOn(globalThis, 'fetch').mockResolvedValue({
    ok: false,
    status: 503,
    json: async () => ({}),
  });
  await import('../product.js');
  ({ state, resetWorkspace, persist } = await import('../modules/state.js'));
  await settle();
});
beforeEach(() => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue({
    ok: false,
    status: 503,
    json: async () => ({}),
  });
  resetWorkspace();
  state.user = { id: 'u1', name: 'Ada', email: 'ada@example.com' };
  state.token = 'old-token';
  state.project = { id: 'p1', name: 'Atlas', key: 'ATL', owner_id: 'u1' };
  persist();
  render();
});

test('an account save completing after sign-out cannot restore the previous user', async () => {
  let finish;
  globalThis.fetch.mockImplementation((url, options = {}) =>
    String(url) === '/auth/me' && options.method === 'PATCH'
      ? new Promise((resolve) => {
          finish = resolve;
        })
      : Promise.resolve({ ok: false, status: 503, json: async () => ({}) }),
  );
  document.querySelector('#account').click();
  document.querySelector('#modal-form [name="digest"]').value = 'weekly';
  document.querySelector('#modal-form').dispatchEvent(new Event('submit', { cancelable: true }));
  resetWorkspace();
  state.token = 'new-token';
  state.user = { id: 'u2', name: 'Grace' };
  state.project = { id: 'p2', name: 'Next workspace', key: 'NEXT' };
  persist();
  render();
  finish({
    ok: true,
    status: 200,
    json: async () => ({ id: 'u1', name: 'Ada', digest: 'weekly' }),
  });
  await settle();
  expect(state.user.id).toBe('u2');
  expect(state.token).toBe('new-token');
  expect(document.body.textContent).not.toContain('Emails are');
});

test('a sprint saved after switching projects is not inserted into the new workspace', async () => {
  let finish;
  globalThis.fetch.mockImplementation((url, options = {}) =>
    String(url) === '/projects/p1/sprints' && options.method === 'POST'
      ? new Promise((resolve) => {
          finish = resolve;
        })
      : Promise.resolve({ ok: false, status: 503, json: async () => ({}) }),
  );
  state.view = 'sprints';
  render();
  document.querySelector('#new-sprint').click();
  document.querySelector('#modal-form').dispatchEvent(new Event('submit', { cancelable: true }));
  resetWorkspace();
  state.project = { id: 'p2', name: 'Next workspace', key: 'NEXT' };
  render();
  finish({
    ok: true,
    status: 201,
    json: async () => ({
      id: 's1',
      name: 'Old workspace sprint',
      start_date: '2026-10-01',
      end_date: '2026-10-14',
      committed_story_points: 20,
    }),
  });
  await settle();
  expect(state.project.id).toBe('p2');
  expect(state.sprints).toEqual([]);
  expect(state.planningSprintId).toBe('');
});
