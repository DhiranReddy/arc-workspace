/**
 * Arriving from an invitation link.
 *
 * In its own file on purpose: product.js registers capturing listeners on
 * `document` at module load, and vi.resetModules() re-imports stack another set
 * without removing the old ones. The oldest listener calls
 * stopImmediatePropagation() and wins, holding a stale module state. One import
 * per file keeps that from happening.
 */
import { beforeEach, expect, test, vi } from 'vitest';

const settle = async () => {
  for (let turn = 0; turn < 10; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

beforeEach(() => {
  localStorage.clear();
  document.body.innerHTML = '';
  window.history.pushState({}, '', '/invitations/abc-123/accept');
});

test('signing up on an invitation link lands on the invitation, not project setup', async () => {
  // The auth handler used to force the "create a project" modal regardless, so
  // someone invited to a project never actually joined one.
  vi.spyOn(globalThis, 'fetch').mockResolvedValue({
    ok: true,
    status: 201,
    json: async () => ({
      access_token: 'token',
      user: { id: 'u2', name: 'Grace Hopper', email: 'grace@example.com' },
    }),
  });
  await import('../product.js');

  document.querySelector('[data-auth="signup"]').click();
  document.querySelector('[name="name"]').value = 'Grace Hopper';
  document.querySelector('[name="email"]').value = 'grace@example.com';
  document.querySelector('[name="password"]').value = 'correct horse battery staple';
  document.querySelector('#auth-form').requestSubmit();
  await settle();

  expect(document.querySelector('#accept-invite')).not.toBeNull();
  expect(document.querySelector('#modal')).toBeNull();
});
