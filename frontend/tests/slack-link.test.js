/** Arriving from /standup's link, signed in: the Slack account is joined to this one. */
import { expect, test, vi } from 'vitest';

test('the link is used once and taken out of the address', async () => {
  window.history.replaceState({}, '', '/slack-link?token=the-token');
  localStorage.setItem('aas_user', JSON.stringify({ id: 'u1', name: 'Ada' }));
  localStorage.setItem('aas_token', 'token');
  localStorage.setItem('aas_project', JSON.stringify({ id: 'p1', name: 'Atlas', key: 'ATL' }));
  const linked = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, options = {}) => {
    if (String(url) === '/slack/link') linked.push(JSON.parse(options.body));
    return {
      ok: true,
      status: 200,
      json: async () => (String(url) === '/slack/link' ? { project: 'Atlas' } : []),
    };
  });
  vi.resetModules();
  await import('../product.js');
  for (let turn = 0; turn < 8; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));

  expect(linked).toEqual([{ token: 'the-token' }]);
  expect(location.pathname).toBe('/app'); // the workspace's own address, not the homepage
  expect(document.querySelector('#toasts').textContent).toContain('Slack is linked for Atlas');
});
