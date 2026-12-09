/** Declining an invitation. Separate file for the same reason as invitation.test.js. */
import { beforeEach, expect, test, vi } from 'vitest';

beforeEach(() => {
  localStorage.clear();
  document.body.innerHTML = '';
  vi.spyOn(globalThis, 'fetch').mockResolvedValue({
    ok: false,
    status: 503,
    json: async () => ({}),
  });
});

test('declining stops showing the invitation and cleans the url', async () => {
  localStorage.setItem('aas_user', JSON.stringify({ id: 'u1', name: 'Grace' }));
  localStorage.setItem('aas_token', 'token');
  localStorage.setItem('aas_project', JSON.stringify({ id: 'p1', name: 'Atlas', key: 'ATL' }));
  window.history.pushState({}, '', '/invitations/abc-123/accept');
  await import('../product.js');

  expect(document.querySelector('#accept-invite')).not.toBeNull();
  document.querySelector('#decline-invite').click();
  await new Promise((resolve) => setTimeout(resolve, 0));

  expect(document.querySelector('#accept-invite')).toBeNull();
  expect(window.location.pathname).toBe('/app'); // the workspace's own address, not the homepage
});
