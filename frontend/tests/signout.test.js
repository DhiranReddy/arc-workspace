/**
 * Signing out ends this device; "everywhere" ends them all.
 *
 * There was one button and it ended every session the account had, so signing
 * out on a phone signed the laptop out too.
 */
import { beforeEach, expect, test, vi } from 'vitest';

const settle = async () => {
  for (let turn = 0; turn < 6; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

const logouts = () =>
  globalThis.fetch.mock.calls
    .map(([path]) => String(path))
    .filter((path) => path.startsWith('/auth/logout'));

beforeEach(async () => {
  localStorage.clear();
  document.body.innerHTML = '';
  localStorage.setItem('aas_user', JSON.stringify({ id: 'u1', name: 'Ada' }));
  localStorage.setItem('aas_token', 'token');
  localStorage.setItem('aas_project', JSON.stringify({ id: 'p1', name: 'Atlas', key: 'ATL' }));
  localStorage.setItem('aas_backlog', JSON.stringify([{ id: 'private-story' }]));
  localStorage.setItem(
    'aas_plan',
    JSON.stringify({ assignments: [{ issue_id: 'private-story' }] }),
  );
  localStorage.setItem('aas_inbox', JSON.stringify({ unread: 1, items: [{ id: 'private-note' }] }));
  vi.spyOn(globalThis, 'fetch').mockResolvedValue({
    ok: true,
    status: 204,
    json: async () => null,
  });
  vi.resetModules();
  await import('../product.js');
  await settle();
  document.querySelector('#account').click();
  await settle();
});

test('"Sign out" ends only this session', async () => {
  document.querySelector('#logout').click();
  await settle();

  expect(logouts()).toEqual(['/auth/logout']);
  expect(localStorage.getItem('aas_token')).toBeNull();
  expect(JSON.parse(localStorage.getItem('aas_backlog'))).toEqual([]);
  expect(JSON.parse(localStorage.getItem('aas_plan'))).toBeNull();
  expect(JSON.parse(localStorage.getItem('aas_inbox'))).toEqual({ unread: 0, items: [] });
});

test('"Sign out everywhere" asks the server to end every session', async () => {
  document.querySelector('#logout-everywhere').click();
  await settle();

  expect(logouts()).toEqual(['/auth/logout?everywhere=true']);
  expect(localStorage.getItem('aas_token')).toBeNull();
});
