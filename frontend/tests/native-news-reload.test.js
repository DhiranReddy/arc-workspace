/**
 * Reloading the page, with system notifications on, does not replay the
 * bell: everything unread when the page opens is already known, not news.
 */
import { expect, test, vi } from 'vitest';

const settle = async () => {
  for (let turn = 0; turn < 10; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

test('a reload with notifications on shows nothing it has shown before', async () => {
  localStorage.setItem('aas_user', JSON.stringify({ id: 'u1', name: 'Ada' }));
  localStorage.setItem('aas_token', 'token');
  localStorage.setItem('aas_project', JSON.stringify({ id: 'p1', name: 'Atlas', key: 'ATL' }));
  localStorage.setItem('aas_nativeNews', 'true');
  const unread = {
    id: 'n1',
    user_id: 'u1',
    project_id: 'p1',
    issue_id: '11111111-2222-3333-4444-555555555555',
    kind: 'mention',
    title: 'Grace mentioned you',
    excerpt: '',
    read: false,
    created_at: new Date().toISOString(),
  };
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => ({
    ok: true,
    status: 200,
    json: async () =>
      String(url) === '/auth/me/notifications'
        ? { unread: 1, items: [unread] }
        : /summary|narrative|standup|history/.test(String(url))
          ? null
          : [],
  }));
  const sent = [];
  window.__TAURI__ = {
    notification: {
      isPermissionGranted: async () => true,
      requestPermission: async () => 'granted',
      sendNotification: (options) => sent.push(options),
    },
  };
  vi.resetModules();
  await import('../product.js');
  await settle();

  expect(sent).toEqual([]);
  delete window.__TAURI__;
});
