/**
 * One-to-ones: booked from the reviews page, shown in the prep brief, and what
 * was agreed in one added to the backlog in that person's name.
 */
import { beforeAll, beforeEach, expect, test, vi } from 'vitest';

const settle = async () => {
  for (let turn = 0; turn < 6; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

const soon = new Date(Date.now() + 3600_000).toISOString();
const review = {
  member_id: 'u2',
  member_name: 'Grace',
  period: '2026-Q3',
  start: '2026-07-01',
  end: '2026-09-30',
  entries_logged: 0,
  days_logged: 0,
  working_days: 56,
  leave_days: 0,
  stories_completed: 0,
  points_completed: 0,
  hours_logged: 0,
  completed_titles: [],
  summary: 'Grace recorded nothing yet.',
  developer: '',
  team_player: '',
  highlights: [],
  generated_by: 'rules',
  entries: [],
};

const posted = (fragment) =>
  globalThis.fetch.mock.calls
    .filter(([path, init]) => init?.method === 'POST' && String(path).includes(fragment))
    .map(([, init]) => JSON.parse(init.body));

const mockApi = () =>
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (path, init) => ({
    ok: true,
    status: 200,
    json: async () => {
      const url = String(path);
      if (url.endsWith('/one-on-ones') && !init?.method)
        return [{ id: 'm1', member_id: 'u2', booked_by: 'u1', at: soon, where: 'Google Meet' }];
      if (url.endsWith('/one-on-ones')) return { id: 'm2', ...JSON.parse(init.body) };
      if (url.includes('/review?')) return review;
      if (url.endsWith('/members'))
        return [
          { id: 'u1', name: 'Ada', capacity_hours_per_day: 8 },
          { id: 'u2', name: 'Grace', capacity_hours_per_day: 8 },
        ];
      if (url.endsWith('/issues') && init?.method === 'POST') return { id: 'new' };
      if (url.endsWith('/sprints')) return null;
      return [];
    },
  }));

beforeEach(mockApi);

beforeAll(async () => {
  localStorage.clear();
  localStorage.setItem('aas_user', JSON.stringify({ id: 'u1', name: 'Ada' }));
  localStorage.setItem('aas_token', 'token');
  localStorage.setItem(
    'aas_project',
    JSON.stringify({ id: 'p1', name: 'Atlas', key: 'ATL', owner_id: 'u1' }),
  );
  localStorage.setItem('aas_view', JSON.stringify('memory'));
  mockApi();
  await import('../product.js');
  await settle();
});

test('the next 1-on-1 is in the prep brief, and what was agreed goes to the backlog', async () => {
  document.querySelector('[data-memory-tab="reviews"]').click();
  await settle();
  const person = document.querySelector('#review-member');
  person.value = 'u2';
  person.dispatchEvent(new Event('change'));
  document.querySelector('#write-review').click();
  await settle();

  expect(document.querySelector('.brief-card .tag').textContent).toMatch(/^(Today|Tomorrow), /);
  expect(document.querySelector('.session-card').textContent).toContain('Google Meet');

  document.querySelector('#agreed-text').value = 'Pair on the billing runbook';
  document.querySelector('#agreed-form').requestSubmit();
  await settle();
  expect(posted('/issues')).toEqual([
    { title: 'Pair on the billing runbook', assignee_id: 'u2', labels: ['1-on-1'] },
  ]);
});

test('scheduling sends the chosen local time with its offset', async () => {
  document.querySelector('#schedule-one').click();
  const form = document.querySelector('#modal-form');
  form.querySelector('[name="at"]').value = '2030-01-15T14:30';
  form.requestSubmit();
  await settle();

  const [booked] = posted('/members/u2/one-on-ones');
  expect(booked.at).toBe(new Date('2030-01-15T14:30').toISOString());
});
