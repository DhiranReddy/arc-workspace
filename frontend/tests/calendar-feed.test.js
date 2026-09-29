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
  // With the address in hand, each app's link subscribes to it.
  const links = [...document.querySelectorAll('.app-links a')].map((a) => a.href);
  expect(links[0]).toContain(encodeURIComponent('webcal://scrum.example.com/calendar/key-2.ics'));
  expect(links[2]).toBe('webcal://scrum.example.com/calendar/key-2.ics');
});

test('the timeline has a row a person, and a day a column', async () => {
  const { state } = await import('../modules/state.js');
  state.members = [
    { id: 'u1', name: 'Ada' },
    { id: 'u2', name: 'Grace' },
  ];
  state.holidays = [
    { id: 'h1', member_id: 'u2', start_date: `${state.month}-03`, end_date: `${state.month}-04` },
  ];
  document.querySelector('[data-calendar-view="timeline"]').click();
  await settle();

  const rows = [...document.querySelectorAll('.tl-row:not(.tl-head)')];
  expect(rows.map((row) => row.querySelector('.tl-who b').textContent)).toEqual(['Ada', 'Grace']);
  expect(rows[1].querySelectorAll('.tl-cell.pto')).toHaveLength(2);
  expect(rows[0].querySelectorAll('.tl-cell.pto')).toHaveLength(0);
});
