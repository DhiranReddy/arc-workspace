/**
 * Signing in with no project yet offers to make one -- over the workspace.
 *
 * Its own file: each boot of the shell leaves document listeners behind, so a
 * second sign-in in one file is handled by the first page.
 *
 * Signing in on a new device, or after signing out, opens the workspace.
 *
 * It opened "Create a project" instead, over a sign-in form frozen on
 * "Connecting...": the shell asked this browser whether there was a project,
 * and a browser that has never seen one says no. Filling it in made a
 * duplicate; cancelling left a dead page.
 */
import { beforeEach, expect, test, vi } from 'vitest';

const settle = async () => {
  for (let turn = 0; turn < 8; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

let projects;
beforeEach(async () => {
  localStorage.clear();
  document.body.innerHTML = '';
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
    const path = String(url);
    let body = [];
    if (path === '/auth/login') {
      body = { access_token: 'token', user: { id: 'u1', name: 'Ada', email: 'ada@example.com' } };
    } else if (path === '/projects') body = projects;
    else if (/summary|narrative|standup|history/.test(path)) body = null;
    return { ok: true, status: 200, json: async () => body };
  });
  vi.resetModules();
  await import('../product.js');
  await settle();
});

const signIn = async () => {
  document.querySelector('input[name="email"]').value = 'ada@example.com';
  document.querySelector('#auth-form').dispatchEvent(new Event('submit', { cancelable: true }));
  document.querySelector('input[name="password"]').value = 'correct horse battery';
  document.querySelector('#auth-form').dispatchEvent(new Event('submit', { cancelable: true }));
  await settle();
};

test('someone with none is offered one, over the workspace rather than a frozen form', async () => {
  projects = [];
  await signIn();

  expect(document.querySelector('#modal')).not.toBeNull();
  expect(document.querySelector('#auth-form')).toBeNull();
});

test('company invitations are discovered with the newly signed-in session', async () => {
  projects = [];
  const original = fetch.getMockImplementation();
  fetch.mockImplementation((path, options) =>
    path === '/company-invitations'
      ? Promise.resolve({ ok: true, status: 200, json: async () => [{ id: 'invite1' }] })
      : original(path, options),
  );
  await signIn();
  const call = fetch.mock.calls.find(([path]) => path === '/company-invitations');
  expect(new Headers(call[1].headers).get('Authorization')).toBe('Bearer token');
  const { state } = await import('../modules/state.js');
  expect(state.view).toBe('company');
  expect(document.querySelector('#modal')).toBeNull();
});
