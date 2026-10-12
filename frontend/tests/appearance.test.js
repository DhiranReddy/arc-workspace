import { beforeEach, expect, test, vi } from 'vitest';
import { state, clearSession } from '../modules/state.js';
import { appearanceSnapshot, applyAppearance, saveAppearance } from '../modules/appearance.js';

const response = (theme) => ({ ok: true, status: 200, json: async () => ({ theme }) });
beforeEach(() => {
  clearSession();
  state.token = crypto.randomUUID();
  state.workspaceData = { workspace: {} };
  document.documentElement.dataset.theme = 'light';
});

test('saved account preference applies, but missing preference preserves the device choice', () => {
  applyAppearance({ theme: 'dark' }, appearanceSnapshot());
  expect(document.documentElement.dataset.theme).toBe('dark');
  applyAppearance(null, appearanceSnapshot());
  expect(document.documentElement.dataset.theme).toBe('dark');
});

test('old-account reads cannot change the current appearance', () => {
  const before = appearanceSnapshot();
  state.token = 'new-account';
  applyAppearance({ theme: 'dark' }, before);
  expect(document.documentElement.dataset.theme).toBe('light');
});

test('rapid toggles are serialized and background reads cannot undo a pending choice', async () => {
  const requests = [],
    resolvers = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation((path, options) => {
    requests.push(JSON.parse(options.body).theme);
    return new Promise((finish) => resolvers.push(finish));
  });
  const before = appearanceSnapshot();
  document.documentElement.dataset.theme = 'dark';
  const first = saveAppearance('dark');
  const second = saveAppearance('light');
  applyAppearance({ theme: 'light' }, before);
  applyAppearance({ theme: 'light' }, appearanceSnapshot());
  expect(document.documentElement.dataset.theme).toBe('dark');
  await vi.waitFor(() => expect(requests).toEqual(['dark']));
  resolvers[0](response('dark'));
  await first;
  await vi.waitFor(() => expect(requests).toEqual(['dark', 'light']));
  resolvers[1](response('light'));
  await second;
  expect(state.workspaceData.workspace.appearance.theme).toBe('light');
});

test('signout cancels queued writes and does not cache old-account responses', async () => {
  let finish;
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(
    () =>
      new Promise((done) => {
        finish = done;
      }),
  );
  const first = saveAppearance('dark');
  const second = saveAppearance('light');
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
  clearSession();
  finish(response('dark'));
  await first;
  await second;
  expect(fetch).toHaveBeenCalledOnce();
  expect(state.workspaceData).toBeNull();
});
