/**
 * The journal and the reviews written from it.
 *
 * Five things done today are five lines, so they have to arrive as five
 * entries on the chosen day. And a review is for the person and their lead:
 * only a lead is offered anyone else's.
 */
import { beforeAll, beforeEach, expect, test, vi } from 'vitest';

const settle = async () => {
  for (let turn = 0; turn < 6; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

const calls = (method, fragment) =>
  globalThis.fetch.mock.calls
    .filter(([path, init]) => (init?.method || 'GET') === method && String(path).includes(fragment))
    .map(([path, init]) => ({ path: String(path), body: init?.body && JSON.parse(init.body) }));

const review = {
  member_id: 'u2',
  member_name: 'Grace',
  period: '2026-Q3',
  start: '2026-07-01',
  end: '2026-09-30',
  entries_logged: 2,
  days_logged: 1,
  working_days: 56,
  leave_days: 10,
  stories_completed: 1,
  points_completed: 5,
  hours_logged: 6,
  completed_titles: ['Checkout form'],
  summary: 'Grace recorded 2 pieces of work.',
  developer: '',
  team_player: '',
  highlights: [],
  generated_by: 'rules',
  entries: [
    {
      id: 'e1',
      day: '2026-07-01',
      text: 'Fixed the flaky test',
      created_at: '2026-07-01T10:00:00Z',
    },
    {
      id: 'e2',
      day: '2026-07-01',
      text: 'Reviewed billing PR',
      created_at: '2026-07-01T11:00:00Z',
    },
  ],
};

const mockApi = () =>
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (path, init) => ({
    ok: true,
    status: init?.method === 'DELETE' ? 204 : 200,
    json: async () => {
      const url = String(path);
      if (init?.method === 'POST' && url.endsWith('/work-entries')) {
        return JSON.parse(init.body).map((item, index) => ({
          ...item,
          id: `new${index}`,
          created_at: `2026-09-17T10:0${index}:00Z`,
        }));
      }
      if (url.endsWith('/work-entries')) return [];
      if (url.endsWith('/goals') && init?.method === 'POST') {
        return { id: 'g1', ...JSON.parse(init.body), member_id: 'u2' };
      }
      if (url.endsWith('/goals')) return [];
      if (url.includes('/reviews/') && init?.method === 'POST') {
        return {
          id: 's1',
          period: '2026-Q3',
          member_id: 'u2',
          review,
          self_review: 'Good quarter',
          lead_comment: '',
          saved_at: '2026-09-30T10:00:00Z',
        };
      }
      if (url.includes('/reviews/') && init?.method === 'PATCH') {
        return {
          id: 's1',
          period: '2026-Q3',
          member_id: 'u2',
          review,
          self_review: 'Good quarter',
          ...JSON.parse(init.body),
          saved_at: '2026-09-30T10:00:00Z',
        };
      }
      if (url.endsWith('/reviews')) return [];
      if (url.includes('/review?')) return review;
      if (url.endsWith('/members')) {
        return [
          { id: 'u1', name: 'Ada', capacity_hours_per_day: 8 },
          { id: 'u2', name: 'Grace', capacity_hours_per_day: 8 },
        ];
      }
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

test('each line becomes its own entry on the chosen day, bullets and blanks dropped', async () => {
  const day = document.querySelector('#journal-day');
  day.value = '2026-09-15';
  day.dispatchEvent(new Event('change'));
  document.querySelector('#journal-text').value =
    '- Fixed the flaky checkout test\n\n* Reviewed the billing PR\n  Paired with Grace  ';
  document.querySelector('#journal-form').requestSubmit();
  await settle();

  expect(calls('POST', '/work-entries')[0].body).toEqual([
    { day: '2026-09-15', text: 'Fixed the flaky checkout test', shared: true },
    { day: '2026-09-15', text: 'Reviewed the billing PR', shared: true },
    { day: '2026-09-15', text: 'Paired with Grace', shared: true },
  ]);
  const shown = [...document.querySelectorAll('.journal-day li span')].map((el) => el.textContent);
  expect(shown).toEqual([
    'Fixed the flaky checkout test',
    'Reviewed the billing PR',
    'Paired with Grace',
  ]);
  // The day stays chosen for the next batch.
  expect(document.querySelector('#journal-day').value).toBe('2026-09-15');
});

test('unticking "show in standup" keeps those lines private', async () => {
  document.querySelector('#journal-shared').click();
  document.querySelector('#journal-text').value = 'Interview prep';
  document.querySelector('#journal-form').requestSubmit();
  await settle();

  expect(calls('POST', '/work-entries')[0].body).toEqual([
    { day: '2026-09-15', text: 'Interview prep', shared: false },
  ]);
  expect(document.querySelector('.journal-day li').textContent).toContain('private');
});

test('a lead can review a teammate, and the counts and record are shown', async () => {
  document.querySelector('[data-memory-tab="reviews"]').click();
  await settle();
  const person = document.querySelector('#review-member');
  person.value = 'u2';
  person.dispatchEvent(new Event('change'));
  document.querySelector('#review-period').value = '2026-Q3';
  document.querySelector('#write-review').click();
  await settle();

  expect(calls('GET', '/review?').map(({ path }) => path)).toEqual([
    '/projects/p1/members/u2/review?period=2026-Q3',
  ]);
  const page = document.querySelector('.content').textContent;
  expect(page).toContain('on 1 of 56 working days');
  expect(page).toContain('Reviewed billing PR');
  expect(page).toContain('Written remarks need a model');
});

test('a lead sets a goal, saves the review, and writes only the lead comment', async () => {
  document.querySelector('#goal-text').value = 'Own billing';
  document.querySelector('#goal-form').requestSubmit();
  await settle();
  const goalCall = globalThis.fetch.mock.calls.find(
    ([path, init]) => String(path).endsWith('/members/u2/goals') && init?.method === 'POST',
  );
  expect(JSON.parse(goalCall[1].body)).toEqual({ period: '2026-Q3', text: 'Own billing' });
  expect(document.querySelector('.goal-list').textContent).toContain('Own billing');

  document.querySelector('#save-review').click();
  await settle();
  expect(calls('POST', '/members/u2/reviews/2026-Q3')).toHaveLength(1);
  // Grace's self-review is shown to the lead, not offered for editing.
  expect(document.querySelector('#self-review')).toBeNull();
  expect(document.querySelector('.review-notes').textContent).toContain('Good quarter');

  document.querySelector('#lead-comment').value = 'Agreed, strong quarter';
  document.querySelector('#save-review-notes').click();
  await settle();
  expect(calls('PATCH', '/members/u2/reviews/2026-Q3')[0].body).toEqual({
    lead_comment: 'Agreed, strong quarter',
  });
});

test('a lead can review the whole team', async () => {
  const person = document.querySelector('#review-member');
  person.value = 'team';
  person.dispatchEvent(new Event('change'));
  document.querySelector('#review-period').value = '2026-H2';
  document.querySelector('#write-review').click();
  await settle();

  expect(calls('GET', '/review?').at(-1).path).toBe('/projects/p1/review?period=2026-H2');
});

test('someone who does not lead the project is not offered anyone else', async () => {
  const { state } = await import('../modules/state.js');
  state.project = { ...state.project, owner_id: 'someone-else' };
  document.querySelector('[data-memory-tab="journal"]').click();
  document.querySelector('[data-memory-tab="reviews"]').click();
  await settle();

  expect(document.querySelector('#review-member')).toBeNull();
});

// Imported inside the tests: loading views at the top would load state before the
// signed-in user is stored above, and the page would boot signed out.
test('review periods roll back across the new year', async () => {
  const { periodOptions } = await import('../modules/views.js');
  const [quarters, halves, years] = periodOptions(new Date(2026, 1, 10));
  // Next quarter first, so its goals can be set before it starts.
  expect(quarters[1].map(([value]) => value)).toEqual([
    '2026-Q2',
    '2026-Q1',
    '2025-Q4',
    '2025-Q3',
    '2025-Q2',
  ]);
  expect(periodOptions(new Date(2026, 10, 3))[0][1][0][0]).toBe('2027-Q1');
  expect(halves[1].map(([value]) => value)).toEqual(['2026-H1', '2025-H2']);
  expect(years[1].map(([value]) => value)).toEqual(['2026', '2025']);
});

test('a copied review carries the counts, the stories and every entry', async () => {
  const { reviewAsText } = await import('../modules/views.js');
  const text = reviewAsText(review);
  expect(text).toContain('Grace, 2026-Q3 (2026-07-01 to 2026-09-30)');
  expect(text).toContain('2 journal entries on 1 of 56 working days');
  expect(text).toContain('- Checkout form');
  expect(text).toContain('2026-07-01  Reviewed billing PR');
  expect(text).not.toContain('As a developer');
});

test('reminders skip weekends, leave, today, and days before the journal began', async () => {
  const { unwrittenDays } = await import('../modules/views.js');
  const journal = [{ day: '2026-09-09' }, { day: '2026-09-14' }];
  const leave = [{ member_id: 'u1', start_date: '2026-09-11', end_date: '2026-09-11' }];

  // Wednesday 16th: looks at Tue 15, Mon 14, Fri 11 -- written, missing, on leave.
  expect(unwrittenDays(journal, leave, 'u1', '2026-09-16')).toEqual(['2026-09-15']);
  // Someone else's leave is not yours.
  expect(unwrittenDays(journal, leave, 'u2', '2026-09-16')).toEqual(['2026-09-11', '2026-09-15']);
  // Nothing before the first entry, and nothing at all for an empty journal.
  expect(unwrittenDays([{ day: '2026-09-15' }], [], 'u1', '2026-09-16')).toEqual([]);
  expect(unwrittenDays([], [], 'u1', '2026-09-16')).toEqual([]);
});

test('finished stories are offered to the journal until written up or dismissed', async () => {
  const { journalSuggestions } = await import('../modules/views.js');
  const issues = [
    {
      id: 'a',
      title: 'Refund webhooks',
      assignee: 'u1',
      status: 'done',
      completedOn: '2026-09-15',
    },
    { id: 'b', title: 'Search index', assignee: 'u1', status: 'done', completedOn: '2026-09-14' },
    { id: 'c', title: 'Old work', assignee: 'u1', status: 'done', completedOn: '2026-09-01' },
    { id: 'd', title: 'Not mine', assignee: 'u2', status: 'done', completedOn: '2026-09-15' },
    { id: 'e', title: 'Still going', assignee: 'u1', status: 'in_progress' },
    { id: 'f', title: 'Dismissed', assignee: 'u1', status: 'done', completedOn: '2026-09-15' },
  ];
  const journal = [{ day: '2026-09-14', text: 'Finished the search index rebuild' }];

  const offered = journalSuggestions(issues, journal, ['f'], 'u1', '2026-09-16');

  expect(offered.map((issue) => issue.id)).toEqual(['a']);
});
