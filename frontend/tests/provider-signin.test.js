/**
 * Sign in with a provider: offered only where the server has it, and a session
 * coming back in the address is used once and taken out of it.
 */
import { expect, test, vi } from 'vitest';

const settle = async () => {
  for (let turn = 0; turn < 8; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

test('the offered providers show, and coming back signs in', async () => {
  window.history.replaceState({}, '', '/invitations/inv1#oauth=the-token');
  const asked = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, options = {}) => {
    const path = String(url);
    asked.push([path, new Headers(options.headers).get('Authorization')]);
    let body = [];
    if (path === '/auth/providers') body = { providers: ['github', 'google', 'myspace'] };
    else if (path === '/auth/me') body = { id: 'u1', name: 'Ada', email: 'ada@example.com' };
    else if (path.startsWith('/invitations/'))
      body = { id: 'inv1', project_name: 'Atlas', status: 'pending' };
    return { ok: true, status: 200, json: async () => body };
  });
  vi.resetModules();
  await import('../product.js');
  await settle();

  expect(asked).toContainEqual(['/auth/me', 'Bearer the-token']);
  expect(location.hash).toBe(''); // the session is not left in the address
  expect(location.pathname).toBe('/invitations/inv1'); // nor are they sent elsewhere
  expect(localStorage.getItem('aas_token')).toBe('the-token');
});

test('signed out, the sign-in page offers what the server has', async () => {
  localStorage.clear();
  window.history.replaceState({}, '', '/');
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => ({
    ok: true,
    status: 200,
    json: async () =>
      String(url) === '/auth/providers' ? { providers: ['github', 'google'] } : [],
  }));
  vi.resetModules();
  await import('../product.js');
  await settle();

  const links = [...document.querySelectorAll('.auth-provider')];
  expect(links.map((link) => link.textContent)).toEqual([
    'Continue with GitHub',
    'Continue with Google',
  ]);
  expect(links[0].getAttribute('href')).toBe('/auth/oauth/github/start?next=%2F');
});
