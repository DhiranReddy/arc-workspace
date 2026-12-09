/**
 * Loads the real module graph the browser loads. If an import and an export
 * ever disagree, this fails at import time rather than silently in a browser.
 */
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

// Seed localStorage first, then boot: the module reads it at import time.
const freshShell = async () => {
  vi.resetModules();
  return import('../product.js');
};

beforeEach(() => {
  localStorage.clear();
  document.body.innerHTML = '';
  vi.spyOn(globalThis, 'fetch').mockResolvedValue({
    ok: false,
    status: 503,
    json: async () => ({}),
  });
});

afterEach(() => {
  window.history.pushState({}, '', '/');
});

test('a signed-out visitor gets the sign-in page', async () => {
  await freshShell();

  expect(document.querySelector('#auth-form')).not.toBeNull();
  expect(document.querySelector('[name="email"]')).not.toBeNull();
  expect(document.querySelector('[name="password"]')).toBeNull();
  expect(document.querySelector('.auth-submit').textContent).toBe('Continue with email');
  // Sign-in, not sign-up: no name field until you switch.
  expect(document.querySelector('[name="name"]')).toBeNull();
});

test('a signed-in user gets the workspace shell', async () => {
  localStorage.setItem('aas_user', JSON.stringify({ id: 'u1', name: 'Ada Lovelace' }));
  localStorage.setItem('aas_token', 'token');
  localStorage.setItem('aas_project', JSON.stringify({ id: 'p1', name: 'Atlas', key: 'ATL' }));
  await freshShell();

  expect(document.querySelector('.app')).not.toBeNull();
  expect(document.querySelector('#auth-form')).toBeNull();
  expect(document.body.textContent).toContain('Atlas');
  const views = [...document.querySelectorAll('[data-view]')].map((el) => el.dataset.view);
  expect(views).toEqual(
    expect.arrayContaining(['overview', 'work', 'analytics', 'sprints', 'team']),
  );
});

test('an invitation link renders the accept page instead of the workspace', async () => {
  localStorage.setItem('aas_user', JSON.stringify({ id: 'u1', name: 'Ada' }));
  window.history.pushState({}, '', '/invitations/abc-123/accept');
  await freshShell();

  expect(document.querySelector('#accept-invite')).not.toBeNull();
});

test('signing out revokes the token and clears the cached workspace', async () => {
  localStorage.setItem('aas_user', JSON.stringify({ id: 'u1', name: 'Ada' }));
  localStorage.setItem('aas_token', 'token');
  localStorage.setItem('aas_project', JSON.stringify({ id: 'p1', name: 'Atlas', key: 'ATL' }));
  localStorage.setItem('aas_summary', JSON.stringify({ members: [], burndown: [] }));
  globalThis.fetch.mockResolvedValue({ ok: true, status: 204, json: async () => null });
  await freshShell();

  document.querySelector('#account').click();
  document.querySelector('#logout').click();
  document.querySelector('#confirmation-accept').click();
  await new Promise((resolve) => setTimeout(resolve, 0));

  expect(globalThis.fetch).toHaveBeenCalledWith(
    '/auth/logout',
    expect.objectContaining({ method: 'POST' }),
  );
  expect(localStorage.getItem('aas_token')).toBeNull();
  expect(JSON.parse(localStorage.getItem('aas_summary'))).toBeNull();
  expect(document.querySelector('#auth-form')).not.toBeNull();
});

test('signing out still ends the session when the revoke call fails', async () => {
  localStorage.setItem('aas_user', JSON.stringify({ id: 'u1', name: 'Ada' }));
  localStorage.setItem('aas_token', 'token');
  globalThis.fetch.mockRejectedValue(new Error('offline'));
  await freshShell();

  document.querySelector('#account').click();
  document.querySelector('#logout').click();
  document.querySelector('#confirmation-accept').click();
  await new Promise((resolve) => setTimeout(resolve, 0));

  expect(localStorage.getItem('aas_token')).toBeNull();
  expect(document.querySelector('#auth-form')).not.toBeNull();
});

test('the page is in the address, so Back, refresh and links land on it', async () => {
  localStorage.setItem('aas_user', JSON.stringify({ id: 'u1', name: 'Ada Lovelace' }));
  localStorage.setItem('aas_token', 'token');
  localStorage.setItem('aas_project', JSON.stringify({ id: 'p1', name: 'Atlas', key: 'ATL' }));
  window.history.pushState({}, '', '/login#backlog');
  await freshShell();

  // A link to a page opens that page, under the workspace's own address.
  expect(location.pathname).toBe('/app');
  expect(location.hash).toBe('#backlog');
  document.querySelector('.side-nav [data-view="team"]').click();
  expect(location.hash).toBe('#team');

  window.history.back();
  await new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));
  expect(location.hash).toBe('#backlog');
  expect(
    document.querySelector('.side-nav [data-view="backlog"]').getAttribute('aria-current'),
  ).toBe('page');
});
