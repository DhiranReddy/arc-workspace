/**
 * The epic timeline: worked on up to today, dashed on to when it is likely
 * done, and a finished epic's bar stopping at today.
 */
import { expect, test, vi } from 'vitest';
import { localDay } from '../modules/format.js';

const settle = async () => {
  for (let turn = 0; turn < 8; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

const shift = (days) => localDay(new Date(Date.now() + days * 86400000));

test('each epic is drawn from its sprints to its forecast', async () => {
  localStorage.setItem('aas_user', JSON.stringify({ id: 'u1', name: 'Ada' }));
  localStorage.setItem('aas_token', 'token');
  localStorage.setItem('aas_project', JSON.stringify({ id: 'p1', name: 'Atlas', key: 'ATL' }));
  localStorage.setItem('aas_view', JSON.stringify('backlog'));
  const sprint = {
    sprint_id: 's1',
    name: 'S1',
    start_date: shift(-10),
    end_date: shift(4),
    points: 8,
    done_points: 3,
  };
  const epics = [
    {
      id: 'e1',
      name: 'Payments',
      stories: 3,
      done_stories: 1,
      points: 8,
      done_points: 3,
      sprints: [sprint],
      finish_if_typical: shift(20),
      forecast_note: 'At 10 points a sprint.',
    },
    {
      id: 'e2',
      name: 'Checkout',
      stories: 1,
      done_stories: 1,
      points: 3,
      done_points: 3,
      sprints: [sprint],
      finish_if_typical: null,
      forecast_note: 'Done.',
    },
    {
      id: 'e3',
      name: 'Empty',
      stories: 0,
      done_stories: 0,
      points: 0,
      done_points: 0,
      sprints: [],
      finish_if_typical: null,
      forecast_note: 'No stories yet.',
    },
  ];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => ({
    ok: true,
    status: 200,
    headers: new Headers(),
    json: async () =>
      String(url).endsWith('/epics')
        ? epics
        : /summary|narrative|standup|history/.test(String(url))
          ? null
          : [],
  }));
  vi.resetModules();
  await import('../product.js');
  await settle();

  const rows = [...document.querySelectorAll('.timeline-row')];
  expect(rows.map((row) => row.querySelector('.epic-chip').textContent)).toEqual([
    'Payments',
    'Checkout',
  ]);
  const [payments, checkout] = rows;
  expect(payments.querySelector('.ahead')).not.toBeNull();
  expect(payments.querySelector('small').textContent).toMatch(/^Likely done /);
  expect(checkout.querySelector('.ahead')).toBeNull();
  // Finished: the bar ends where today's line is.
  const today = checkout.querySelector('.today').dataset.left;
  const bar = checkout.querySelector('.worked').dataset;
  expect(parseFloat(bar.left) + parseFloat(bar.width)).toBeCloseTo(parseFloat(today), 1);
});
