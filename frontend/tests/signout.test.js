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
  expect(logouts()).toEqual([]);
  expect(localStorage.getItem('aas_token')).toBe('token');
  expect(document.querySelector('[role="alertdialog"]')).not.toBeNull();
  document.querySelector('#confirmation-accept').click();
  await settle();

  expect(logouts()).toEqual(['/auth/logout']);
  expect(localStorage.getItem('aas_token')).toBeNull();
  expect(JSON.parse(localStorage.getItem('aas_backlog'))).toEqual([]);
  expect(JSON.parse(localStorage.getItem('aas_plan'))).toBeNull();
  expect(JSON.parse(localStorage.getItem('aas_inbox'))).toEqual({ unread: 0, items: [] });
});

test('"Sign out everywhere" asks the server to end every session', async () => {
  document.querySelector('#logout-everywhere').click();
  expect(document.querySelector('#confirmation-title').textContent).toBe('Sign out everywhere?');
  document.querySelector('#confirmation-accept').click();
  await settle();

  expect(logouts()).toEqual(['/auth/logout?everywhere=true']);
  expect(localStorage.getItem('aas_token')).toBeNull();
});

test('cancelling keeps the session and returns focus to the account action', async () => {
  const button = document.querySelector('#logout');
  button.focus();
  button.click();
  expect(document.activeElement.id).toBe('confirmation-cancel');
  document.querySelector('#confirmation-cancel').click();
  await settle();
  expect(logouts()).toEqual([]);
  expect(localStorage.getItem('aas_token')).toBe('token');
  expect(document.querySelector('#modal')).not.toBeNull();
  expect(document.activeElement.id).toBe('logout');
});

test('confirmation warns about running timers and uncertain saves without stopping them', async () => {
  const { state } = await import('../modules/state.js');
  state.timer = { running: true, label: 'Important work' };
  state.timerRequest = { operation_id: 'pending' };
  document.querySelector('#logout').click();
  expect(document.querySelector('#confirmation-details').textContent).toContain('keep running');
  expect(document.querySelector('#confirmation-details').textContent).toContain(
    'needs confirmation',
  );
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await settle();
  expect(state.timer.running).toBe(true);
  expect(logouts()).toEqual([]);
  expect(document.querySelector('#modal')).not.toBeNull();
});

test('double clicks produce one dialog and one logout request', async () => {
  const button = document.querySelector('#logout');
  button.click();
  button.click();
  expect(document.querySelectorAll('#confirmation')).toHaveLength(1);
  document.querySelector('#confirmation-accept').click();
  await settle();
  expect(logouts()).toEqual(['/auth/logout']);
});

test('a server failure still clears this device and reports unconfirmed remote sign-out', async () => {
  globalThis.fetch.mockRejectedValue(new TypeError('Offline'));
  document.querySelector('#logout-everywhere').click();
  document.querySelector('#confirmation-accept').click();
  await settle();
  expect(localStorage.getItem('aas_token')).toBeNull();
  expect(document.querySelector('#auth-form')).not.toBeNull();
  expect(document.querySelector('.entry-description').textContent).toContain(
    'couldn’t confirm sign-out',
  );
});

test('a late logout response cannot clear a newer session', async () => {
  let finish;
  globalThis.fetch.mockImplementation((path) =>
    String(path).startsWith('/auth/logout')
      ? new Promise((resolve) => {
          finish = resolve;
        })
      : Promise.resolve({ ok: true, status: 204 }),
  );
  document.querySelector('#logout').click();
  document.querySelector('#confirmation-accept').click();
  await settle();
  expect(localStorage.getItem('aas_token')).toBeNull();
  const { state, persist } = await import('../modules/state.js');
  state.token = 'new-session';
  state.user = { id: 'new-user', name: 'Grace' };
  persist();
  finish({ ok: true, status: 204 });
  await settle();
  expect(state.token).toBe('new-session');
  expect(state.user.id).toBe('new-user');
  expect(localStorage.getItem('aas_token')).toBe('new-session');
});
