/** Subscribing to the calendar: the address is shown, copied, and can be replaced. */
import { expect, test, vi } from 'vitest';

const settle = async () => {
  for (let turn = 0; turn < 8; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

test('the address is shown, and resetting replaces it', async () => {
  localStorage.setItem('aas_user', JSON.stringify({ id: 'u1', name: 'Ada' }));
  localStorage.setItem('aas_token', 'token');
  localStorage.setItem('aas_project', JSON.stringify({ id: 'p1', name: 'Atlas', key: 'ATL' }));
  localStorage.setItem('aas_view', JSON.stringify('calendar'));
  let version = 1;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, options = {}) => {
    const path = String(url);
    if (path.includes('/calendar-feed/reset')) version += 1;
    const body = path.includes('/calendar-feed')
      ? { url: `https://scrum.example.com/calendar/key-${version}.ics` }
      : /summary|narrative|standup|history/.test(path)
        ? null
        : [];
    return { ok: true, status: 200, json: async () => body };
  });
  vi.resetModules();
  await import('../product.js');
  await settle();

  document.querySelector('#calendar-subscribe').click();
  await settle();
  expect(document.querySelector('#feed-url').value).toBe(
    'https://scrum.example.com/calendar/key-1.ics',
  );
  document.querySelector('#feed-reset').click();
  await settle();
  expect(document.querySelector('#feed-url').value).toBe(
    'https://scrum.example.com/calendar/key-2.ics',
  );
});
