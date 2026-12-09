/**
 * The links in emails, and the screens they lead to.
 *
 * A forgotten password could not be reset from the product: there was no link
 * to ask for one, and the emailed link landed on a 404. Confirming an address
 * arrives the same way, so both are handled here.
 */
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const settle = async () => {
  for (let turn = 0; turn < 6; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

const posted = (path) =>
  globalThis.fetch.mock.calls
    .filter(([url, init]) => String(url) === path && init?.method === 'POST')
    .map(([, init]) => JSON.parse(init.body || 'null'));

const boot = async (at = '/') => {
  window.history.replaceState({}, '', at);
  vi.resetModules();
  await import('../product.js');
  await settle();
};

const signedIn = (user) => {
  localStorage.setItem('aas_user', JSON.stringify(user));
  localStorage.setItem('aas_token', 'token');
  localStorage.setItem('aas_project', JSON.stringify({ id: 'p1', name: 'Atlas', key: 'ATL' }));
};

beforeEach(() => {
  localStorage.clear();
  document.body.innerHTML = '';
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
    const path = String(url);
    let body = [];
    if (path === '/auth/forgot-password')
      body = { status: 'If that address has an account, a reset link is on its way.' };
    else if (path === '/auth/reset-password') {
      body = { access_token: 'fresh', user: { id: 'u1', name: 'Ada', email: 'ada@example.com' } };
    } else if (path === '/auth/verify-email') {
      body = { id: 'u1', name: 'Ada', email: 'ada@example.com', email_verified: true };
    } else if (path === '/auth/verify-email/resend')
      body = { status: 'A new link is on its way to ada@example.com.' };
    else if (path.includes('/summary') || path.includes('/narrative')) body = null;
    return { ok: true, status: 200, json: async () => body };
  });
});

afterEach(() => window.history.replaceState({}, '', '/'));

test('signing in offers a way back in for a forgotten password', async () => {
  await boot();
  document.querySelector('input[name="email"]').value = 'ada@example.com';
  document.querySelector('#auth-form').dispatchEvent(new Event('submit', { cancelable: true }));
  document.querySelector('[data-auth="forgot"]').click();
  await settle();

  document.querySelector('input[name="email"]').value = 'ada@example.com';
  document.querySelector('#auth-form').dispatchEvent(new Event('submit', { cancelable: true }));
  await settle();

  expect(posted('/auth/forgot-password')).toEqual([{ email: 'ada@example.com' }]);
  expect(document.querySelector('#auth-error').textContent).toContain('a reset link is on its way');
});

test('the confirmation link confirms, and the banner asking for it goes', async () => {
  signedIn({
    id: 'u1',
    name: 'Ada',
    email: 'ada@example.com',
    email_verified: false,
    confirmation_pending: true,
  });
  await boot('/verify-email?token=xyz');

  expect(posted('/auth/verify-email')).toEqual([{ token: 'xyz' }]);
  expect(window.location.pathname).toBe('/app'); // the workspace's own address, not the homepage
  expect(document.querySelector('.verify-banner')).toBeNull();
});

test('an unconfirmed address is pointed out, with a way to get the link again', async () => {
  signedIn({
    id: 'u1',
    name: 'Ada',
    email: 'ada@example.com',
    email_verified: false,
    confirmation_pending: true,
  });
  await boot();

  expect(document.querySelector('.verify-banner').textContent).toContain('ada@example.com');
  document.querySelector('#resend-verification').click();
  await settle();

  expect(
    globalThis.fetch.mock.calls.some(([url]) => String(url) === '/auth/verify-email/resend'),
  ).toBe(true);
});

test('an account from before confirmation existed sees no banner', async () => {
  signedIn({ id: 'u1', name: 'Ada', email: 'ada@example.com' });
  await boot();

  expect(document.querySelector('.verify-banner')).toBeNull();
});

test('with no mail server there is nothing to ask for, so no banner', async () => {
  signedIn({
    id: 'u1',
    name: 'Ada',
    email: 'ada@example.com',
    email_verified: false,
    confirmation_pending: false,
  });
  await boot();

  expect(document.querySelector('.verify-banner')).toBeNull();
});
