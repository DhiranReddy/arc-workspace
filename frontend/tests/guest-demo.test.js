/**
 * "Try the demo" signs in a guest with a filled workspace, no sign-up, and the
 * workspace says plainly that it is a demo.
 */
import { expect, test, vi } from 'vitest';

const settle = async () => {
  for (let turn = 0; turn < 8; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

const PROJECT = { id: 'p1', name: 'Northstar Studio', key: 'DEMO', owner_id: 'g1' };

test('the demo button opens a guest workspace with a demo banner', async () => {
  localStorage.clear();
  document.body.innerHTML = '';
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
    const path = String(url);
    let body = [];
    if (path === '/auth/demo')
      body = {
        access_token: 'token',
        user: { id: 'g1', name: 'Demo Guest', email: 'guest-1@example.com', guest: true },
      };
    else if (path === '/projects') body = [PROJECT];
    else if (/summary|narrative|standup|history|sprints/.test(path)) body = null;
    return { ok: true, status: 200, json: async () => body };
  });
  vi.resetModules();
  await import('../product.js');
  await settle();

  document.querySelector('#try-demo').click();
  await settle();

  expect(globalThis.fetch.mock.calls.some(([path]) => String(path) === '/auth/demo')).toBe(true);
  expect(document.body.textContent).toContain('demo workspace');
  expect(document.querySelector('#guest-signup')).not.toBeNull();
});
