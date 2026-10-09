/** The overview's dashboard and narrative, and the burndown (now in Analytics). */
import { beforeEach, expect, test, vi } from 'vitest';

const SUMMARY = {
  completed_story_points: 8,
  total_hours_worked: 40,
  members: [
    {
      member_id: 'u1',
      member_name: 'Ada',
      available_hours: 80,
      hours_worked: 40,
      story_points_completed: 8,
      utilization_percent: 50,
      holiday_days: 0,
    },
  ],
  burndown: [
    { day: '2026-09-07', ideal_remaining: 20, actual_remaining: 20 },
    { day: '2026-09-08', ideal_remaining: 15, actual_remaining: 17 },
    { day: '2026-09-09', ideal_remaining: 10, actual_remaining: 12 },
    { day: '2026-09-10', ideal_remaining: 5, actual_remaining: null },
    { day: '2026-09-11', ideal_remaining: 0, actual_remaining: null },
  ],
};

const NARRATIVE = {
  headline: 'Needs attention',
  narrative: 'The team is two points behind the line.',
  signals: [
    { level: 'risk', code: 'behind_pace', message: 'Burndown is 2 points behind.' },
    { level: 'watch', code: 'unassigned_work', message: '1 issue has no assignee.' },
  ],
  generated_by: 'claude-opus-5',
};

const seed = (extra = {}) => {
  localStorage.setItem('aas_user', JSON.stringify({ id: 'u1', name: 'Ada' }));
  localStorage.setItem('aas_token', 'token');
  localStorage.setItem('aas_project', JSON.stringify({ id: 'p1', name: 'Atlas', key: 'ATL' }));
  localStorage.setItem(
    'aas_sprints',
    JSON.stringify([
      {
        id: 's1',
        name: 'Sprint 06',
        commitment: 20,
        status: 'Current',
        start: '2026-09-07',
        end: '2026-09-11',
      },
    ]),
  );
  localStorage.setItem('aas_members', JSON.stringify([{ id: 'u1', name: 'Ada', focus: 'API' }]));
  for (const [key, value] of Object.entries(extra)) {
    localStorage.setItem(`aas_${key}`, JSON.stringify(value));
  }
};

beforeEach(() => {
  localStorage.clear();
  document.body.innerHTML = '';
  vi.spyOn(globalThis, 'fetch').mockResolvedValue({
    ok: false,
    status: 503,
    json: async () => ({}),
  });
});

test('the burndown is drawn from the server series, not invented', async () => {
  seed({ summary: SUMMARY, view: 'analytics' });
  vi.resetModules();
  await import('../product.js');

  const chart = document.querySelector('svg.burndown');
  expect(chart).not.toBeNull();
  // Ideal is dashed across all five days; actual stops at the three elapsed ones.
  expect(chart.querySelectorAll('circle.dot:not(.today)')).toHaveLength(3);
  // One marker on the last elapsed day: where the team is right now.
  expect(chart.querySelectorAll('circle.today')).toHaveLength(1);
  expect(chart.querySelector('path.actual').getAttribute('d').split('L')).toHaveLength(3);
  expect(chart.querySelector('path.ideal').getAttribute('d').split('L')).toHaveLength(5);
  // Each working day named under the chart, the first and last with their dates.
  const days = [...document.querySelectorAll('.burndown-days span')].map((d) => d.textContent);
  expect(days).toHaveLength(5);
  expect(days[0]).toMatch(/^D1 \(.*7.*\)$/);
  expect(days[4]).toMatch(/^D5 \(.*11.*\)$/);
});

test('a sprint with no burndown says so instead of drawing a flat line', async () => {
  seed({ summary: { ...SUMMARY, burndown: [] }, view: 'analytics' });
  vi.resetModules();
  await import('../product.js');

  expect(document.querySelector('svg.burndown')).toBeNull();
  expect(document.querySelector('.chart-empty')).not.toBeNull();
});

test('the narrative and its signals render, attributed to their source', async () => {
  seed({ summary: SUMMARY, narrative: NARRATIVE });
  vi.resetModules();
  await import('../product.js');

  const panel = document.querySelector('.panel.insight');
  expect(panel.textContent).toContain('Needs attention');
  expect(panel.textContent).toContain('two points behind the line');
  expect(panel.textContent).toContain('Written by claude-opus-5');
  const levels = [...panel.querySelectorAll('.signal')].map((el) => el.className);
  expect(levels).toEqual(['signal risk', 'signal watch']);
});

test('a rule-written narrative is labelled as coming from the data', async () => {
  seed({ summary: SUMMARY, narrative: { ...NARRATIVE, generated_by: 'rules' } });
  vi.resetModules();
  await import('../product.js');

  expect(document.querySelector('.panel.insight').textContent).toContain('Written from your data');
});

test('a hostile sprint name cannot inject markup', async () => {
  seed({
    sprints: [
      {
        id: 's1',
        name: '<img src=x onerror=alert(1)>',
        commitment: 20,
        status: 'Current',
        start: '2026-09-07',
        end: '2026-09-11',
      },
    ],
    summary: SUMMARY,
  });
  vi.resetModules();
  await import('../product.js');

  // The only picture on the page is the logo; the name's markup stayed text.
  expect(document.querySelector('img[onerror]')).toBeNull();
  expect(document.body.textContent).toContain('<img src=x onerror=alert(1)>');
});

test('the headline figures are the ones the server counted, not work-log points', async () => {
  // Hours logged without points is normal; it used to read 0% beside a full board.
  seed({ summary: SUMMARY, logs: [{ id: 'l1', sprintId: 's1', points: 0, hours: 40 }] });
  vi.resetModules();
  await import('../product.js');

  // The commitment leads, in deep green; what the server counted done is next.
  const [commitment, completed] = document.querySelectorAll('.stat-card');
  expect(commitment.classList).toContain('hero');
  expect(completed.querySelector('strong').textContent).toBe('8');
  expect(completed.textContent.replace(/\s+/g, ' ')).toContain('Finished this week');
});

test('the dashboard shows each day, who is on what, and the sprint as a gauge', async () => {
  seed({
    summary: SUMMARY,
    issues: [
      { id: 'i1', sprintId: 's1', title: 'Refunds', points: 5, status: 'done', assignee: 'u1' },
      {
        id: 'i2',
        sprintId: 's1',
        title: 'Disputes',
        points: 3,
        status: 'in_progress',
        assignee: 'u1',
      },
      { id: 'i3', sprintId: 's1', title: 'Receipts', points: 2, status: 'todo', assignee: null },
    ],
  });
  vi.resetModules();
  await import('../product.js');

  // Five working days: none, 3 and 5 points finished, then two to come.
  const days = [...document.querySelectorAll('.day-bars .day')];
  expect(days).toHaveLength(5);
  expect(days.filter((day) => day.classList.contains('ahead'))).toHaveLength(2);
  expect(days.slice(0, 3).map((day) => day.title.split(': ')[1])).toEqual([
    '0 points finished',
    '3 points finished',
    '5 points finished',
  ]);
  // Ada's story in hand is the one in progress.
  const line = document.querySelector('.work-lines li').textContent.replace(/\s+/g, ' ');
  expect(line).toContain('Working on Disputes');
  expect(line).toContain('In progress');
  // 5 of 10 points done.
  expect(document.querySelector('.gauge p strong').textContent).toBe('50%');
});
