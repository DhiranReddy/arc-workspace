/**
 * The emailed reset link, on its own page load.
 *
 * It used to land on a 404, so a forgotten password could not be reset from
 * the product. Kept apart from the other link tests because each boot of the
 * shell in one file leaves its document listeners behind.
 */
import { afterEach, expect, test, vi } from 'vitest';

const settle = async () => {
  for (let turn = 0; turn < 6; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

const posted = (path) =>
  globalThis.fetch.mock.calls
    .filter(([url, init]) => String(url) === path && init?.method === 'POST')
    .map(([, init]) => JSON.parse(init.body || 'null'));

const boot = async (at) => {
  window.history.replaceState({}, '', at);
  vi.resetModules();
  await import('../product.js');
  await settle();
};

afterEach(() => window.history.replaceState({}, '', '/'));

test('the emailed reset link opens a form that sets the password and signs in', async () => {
  localStorage.clear();
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => ({
    ok: true,
    status: 200,
    json: async () =>
      String(url) === '/auth/reset-password'
        ? { access_token: 'fresh', user: { id: 'u1', name: 'Ada', email: 'ada@example.com' } }
        : [],
  }));
  await boot('/reset-password?token=abc123');

  expect(document.querySelector('#auth-form').dataset.mode).toBe('reset');
  document.querySelector('input[name="password"]').value = 'a new password';
  document.querySelector('#auth-form').dispatchEvent(new Event('submit', { cancelable: true }));
  await settle();

  expect(posted('/auth/reset-password')).toEqual([{ token: 'abc123', password: 'a new password' }]);
  expect(localStorage.getItem('aas_token')).toBe('fresh');
  // The token is spent and must not stay in the address bar or the history.
  expect(window.location.pathname).toBe('/');
  expect(document.querySelector('#auth-form')?.dataset.mode).not.toBe('reset');
});
