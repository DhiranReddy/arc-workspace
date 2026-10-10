/**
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

test('someone with a project lands in it, not in "Create a project"', async () => {
  projects = [{ id: 'p1', name: 'Atlas', key: 'ATL', owner_id: 'u1', lead_ids: [] }];
  await signIn();

  expect(document.querySelector('#modal')).toBeNull();
  expect(document.querySelector('.project-select').textContent).toContain('Atlas');
  expect(document.querySelector('#auth-form')).toBeNull();
});
