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

test('leads can review legacy completion dates before repairing burndown history', async () => {
  seed({ summary: SUMMARY, view: 'analytics' });
  vi.resetModules();
  await import('../product.js');
  const { state } = await import('../modules/state.js');
  state.completionGaps = [
    {
      issue_id: 'i-old',
      number: 12,
      title: 'Legacy refund work',
      version: 1,
      sprint_name: 'Sprint 05',
      start_date: '2026-08-24',
      end_date: '2026-09-04',
      suggested_on: '2026-09-04',
    },
  ];
  document.dispatchEvent(new Event('aas:synced'));

  const repair = document.querySelector('[data-completion-repair="i-old"]');
  expect(repair).not.toBeNull();
  expect(document.querySelector('[data-completion-date="i-old"]').value).toBe('2026-09-04');
  expect(repair.closest('.card').textContent).toContain('never applied automatically');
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

test('leads get an evidence-backed Sprint Commander queue with reviewable actions', async () => {
  seed({
    project: { id: 'p1', name: 'Atlas', key: 'ATL', owner_id: 'u1' },
    summary: SUMMARY,
    narrative: NARRATIVE,
  });
  vi.resetModules();
  await import('../product.js');

  const commander = document.querySelector('.sprint-commander');
  expect(commander).not.toBeNull();
  expect(commander.textContent).toContain('Today’s decisions, in order.');
  expect(commander.textContent).toContain('Burndown is 2 points behind.');
  expect(commander.textContent).toContain('no change is automatic');
  expect(commander.querySelector('.tag[title^="claude-opus-5"]')?.textContent).toBe('AI');
  expect(commander.querySelector('[data-rebalance]')).not.toBeNull();
  expect(commander.querySelector('[data-view="plan"]')).not.toBeNull();
});

test('Sprint Commander stays lead-only', async () => {
  seed({ summary: SUMMARY, narrative: NARRATIVE });
  vi.resetModules();
  await import('../product.js');

  expect(document.querySelector('.sprint-commander')).toBeNull();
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
  // 5 of the 20 committed points done: the gauge measures the commitment, like the cards.
  expect(document.querySelector('.gauge p strong').textContent).toBe('25%');
});

test('analytics explains predictive sprint and story risks with reviewable interventions', async () => {
  seed({
    view: 'analytics',
    summary: {
      ...SUMMARY,
      finish_chance: {
        probability: 38,
        remaining_points: 8,
        days_left: 2,
        days_sampled: 18,
      },
    },
    issues: [
      { id: 'blocker', sprintId: 's1', title: 'Gateway contract', points: 3, status: 'todo' },
      {
        id: 'checkout',
        sprintId: 's1',
        title: 'Checkout recovery',
        points: 5,
        status: 'in_progress',
        assignee: 'u1',
        blockedBy: ['blocker'],
      },
    ],
  });
  vi.resetModules();
  await import('../product.js');

  const radar = document.querySelector('.predictive-risk');
  expect(radar.textContent).toContain('38%');
  expect(radar.textContent).toContain('2,000 replays of 18 actual delivery days');
  expect(radar.textContent).toContain('Checkout recovery');
  expect(radar.textContent).toContain('unfinished dependency');
  expect(radar.querySelector('[data-rebalance]')).not.toBeNull();
  expect(radar.querySelector('[data-open-issue="checkout"]')).not.toBeNull();
  expect(radar.textContent).toContain('not sentiment or employee surveillance');
  const rescue = radar.querySelector('.rescue-plans');
  expect(rescue.textContent).toContain('Three recovery paths');
  expect(rescue.textContent).toContain('Rebalance ownership');
  expect(rescue.textContent).toContain('Reduce lower-priority scope');
  expect(rescue.textContent).toContain('Split the riskiest story');
  expect(rescue.querySelectorAll('article')).toHaveLength(3);
  expect(rescue.textContent).toContain('nothing applied');
  const release = document.querySelector('.release-readiness');
  expect(release.textContent).toContain('38% on-time chance');
  expect(release.textContent).toContain('unfinished dependencies');
  expect(release.textContent).toContain('Arc cannot approve or execute a release');
  expect(release.querySelector('[data-view="work"]')).not.toBeNull();
});

test('dependency intelligence proposes an explicit text match without changing the graph', async () => {
  seed({
    view: 'work',
    summary: SUMMARY,
    issues: [
      {
        id: 'gateway',
        sprintId: 's1',
        title: 'Payment gateway contract',
        description: '',
        points: 3,
        status: 'in_progress',
        blockedBy: [],
      },
      {
        id: 'checkout',
        sprintId: 's1',
        title: 'Checkout recovery',
        description: 'Requires the payment gateway contract before implementation.',
        points: 5,
        status: 'todo',
        blockedBy: [],
      },
    ],
  });
  vi.resetModules();
  await import('../product.js');

  const intelligence = document.querySelector('.dependency-intelligence');
  expect(intelligence.textContent).toContain('Checkout recovery');
  expect(intelligence.textContent).toContain('Payment gateway contract');
  expect(intelligence.textContent).toContain('1 story downstream');
  expect(intelligence.textContent).toContain('graph is never changed automatically');
  expect(intelligence.querySelector('[data-open-issue="checkout"]')).not.toBeNull();
  const { state } = await import('../modules/state.js');
  expect(state.issues.find((issue) => issue.id === 'checkout').blockedBy).toEqual([]);
});
