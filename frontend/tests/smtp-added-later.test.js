/**
 * Someone who signed up before SMTP was set up is asked to confirm once it is.
 *
 * Without a mail server nobody is asked -- no link could reach them. But this
 * browser caches the account, and it used to re-read it only while a
 * confirmation was already pending, so adding SMTP later changed nothing for
 * them until they happened to sign in again.
 */
import { expect, test, vi } from 'vitest';

const settle = async () => {
  for (let turn = 0; turn < 8; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

test('the banner appears once the server can send the link', async () => {
  localStorage.setItem(
    'aas_user',
    JSON.stringify({
      id: 'u1',
      name: 'Ada',
      email: 'ada@example.com',
      email_verified: false,
      confirmation_pending: false,
    }),
  );
  localStorage.setItem('aas_token', 'token');
  localStorage.setItem('aas_project', JSON.stringify({ id: 'p1', name: 'Atlas', key: 'ATL' }));
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
    const path = String(url);
    let body = [];
    if (path === '/projects') body = [{ id: 'p1', name: 'Atlas', key: 'ATL', owner_id: 'u1' }];
    else if (path === '/auth/me') {
      body = {
        id: 'u1',
        name: 'Ada',
        email: 'ada@example.com',
        email_verified: false,
        confirmation_pending: true,
      };
    } else if (/summary|narrative|standup|history/.test(path)) body = null;
    return { ok: true, status: 200, json: async () => body };
  });
  vi.resetModules();
  await import('../product.js');
  await settle();

  expect(document.querySelector('.verify-banner')).not.toBeNull();
});
