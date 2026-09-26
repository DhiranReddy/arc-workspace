/**
 * A first visit on a device has no last time to compare with, so no digest.
 */
import { expect, test, vi } from 'vitest';

const settle = async () => {
  for (let turn = 0; turn < 10; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

test('the first visit asks for nothing and remembers itself', async () => {
  localStorage.setItem('aas_user', JSON.stringify({ id: 'u1', name: 'Ada' }));
  localStorage.setItem('aas_token', 'token');
  localStorage.setItem('aas_project', JSON.stringify({ id: 'p1', name: 'Atlas', key: 'ATL' }));
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => ({
    ok: true,
    status: 200,
    json: async () => (/summary|narrative|standup|history/.test(String(url)) ? null : []),
  }));
  vi.resetModules();
  await import('../product.js');
  await settle();

  expect(globalThis.fetch.mock.calls.some(([url]) => String(url).includes('/digest'))).toBe(false);
  expect(localStorage.getItem('aas_seen_p1')).toBeTruthy();
});
