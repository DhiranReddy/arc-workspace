/**
 * News shown by the operating system: through the desktop app when the page
 * runs inside it, through the browser otherwise -- and only once asked for.
 */
import { expect, test, vi } from 'vitest';

const settle = async () => {
  for (let turn = 0; turn < 10; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

const note = (id, title) => ({
  id,
  user_id: 'u1',
  project_id: 'p1',
  issue_id: '11111111-2222-3333-4444-555555555555',
  kind: 'reply',
  title,
  excerpt: 'No, v2 only.',
  read: false,
  created_at: new Date().toISOString(),
});

test('turned on, new news appears as a system notification -- old news does not replay', async () => {
  localStorage.setItem('aas_user', JSON.stringify({ id: 'u1', name: 'Ada' }));
  localStorage.setItem('aas_token', 'token');
  localStorage.setItem('aas_project', JSON.stringify({ id: 'p1', name: 'Atlas', key: 'ATL' }));
  let items = [note('old', 'Already here when the page opened')];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => ({
    ok: true,
    status: 200,
    json: async () =>
      String(url) === '/auth/me/notifications'
        ? { unread: items.length, items }
        : /summary|narrative|standup|history/.test(String(url))
          ? null
          : [],
  }));
  // Inside the desktop app, the page is given Tauri's notifications.
  const sent = [];
  window.__TAURI__ = {
    notification: {
      isPermissionGranted: async () => false,
      requestPermission: async () => 'granted',
      sendNotification: (options) => sent.push(options),
    },
  };
  const every = [];
  vi.spyOn(globalThis, 'setInterval').mockImplementation((fn, ms) => every.push([fn, ms]));
  vi.resetModules();
  await import('../product.js');
  await settle();

  document.querySelector('#inbox').click();
  await settle();
  const toggle = document.querySelector('#inbox-native');
  toggle.checked = true;
  toggle.dispatchEvent(new Event('change'));
  await settle();

  items = [note('new', 'Grace replied on ATL-7 Refund webhooks'), ...items];
  const [check, ms] = every.find(([, wait]) => wait === 60_000);
  expect(ms).toBe(60_000);
  await check();
  await settle();

  expect(sent).toEqual([{ title: 'Grace replied on ATL-7 Refund webhooks', body: 'No, v2 only.' }]);
  delete window.__TAURI__;
});
