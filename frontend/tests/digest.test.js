/**
 * "Since you were last here": only when there was a last time to compare with.
 */
import { expect, test, vi } from 'vitest';

const settle = async () => {
  for (let turn = 0; turn < 10; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

test('a returning visit shows what others did since the one before', async () => {
  localStorage.setItem('aas_user', JSON.stringify({ id: 'u1', name: 'Ada' }));
  localStorage.setItem('aas_token', 'token');
  localStorage.setItem('aas_project', JSON.stringify({ id: 'p1', name: 'Atlas', key: 'ATL' }));
  localStorage.setItem('aas_seen_p1', '2026-09-20T09:00:00.000Z');
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
    const path = String(url);
    let body = [];
    if (path.startsWith('/projects/p1/digest')) {
      body = {
        count: 3,
        items: ['Grace finished Refunds', 'Priya added Ledger', 'Marcus joined Atlas'],
        summary: 'Grace finished Refunds and Marcus joined.',
        generated_by: 'Qwen2.5-7B-Instruct-4bit (local)',
      };
    } else if (/summary|narrative|standup|history/.test(path)) body = null;
    return { ok: true, status: 200, json: async () => body };
  });
  vi.resetModules();
  await import('../product.js');
  await settle();

  const asked = globalThis.fetch.mock.calls
    .map(([url]) => String(url))
    .find((u) => u.includes('/digest'));
  expect(asked).toBe('/projects/p1/digest?since=2026-09-20T09%3A00%3A00.000Z');
  expect(document.querySelector('.digest').textContent).toContain('3 things happened');
  expect(document.querySelector('.digest-summary').textContent).toBe(
    'Grace finished Refunds and Marcus joined.',
  );
  // This visit is the next one's "last time".
  expect(localStorage.getItem('aas_seen_p1')).not.toBe('2026-09-20T09:00:00.000Z');

  document.querySelector('#digest-done').click();
  await settle();
  expect(document.querySelector('.digest')).toBeNull();
});
