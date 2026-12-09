/**
 * Every way into planning actually asks for a plan.
 *
 * They used to open the plan view and click its "Plan this sprint" button,
 * which only exists while no plan is on screen. With an old plan showing,
 * planning from the backlog silently did nothing. And the one fix for leave
 * booked after planning -- rebalancing -- had no button at all.
 */
import { beforeAll, beforeEach, expect, test, vi } from 'vitest';

const settle = async () => {
  for (let turn = 0; turn < 6; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

const planRequests = () =>
  globalThis.fetch.mock.calls
    .filter(([path, init]) => init?.method === 'POST' && String(path).includes('/plan'))
    .map(([path]) => String(path).split('/plan')[1]);

const emptyPlan = {
  revision: 'a'.repeat(64),
  sprint_id: 's1',
  headroom_percent: 15,
  generated_by: 'rules',
  hours_per_point: 6,
  assignments: [],
  unplanned: [],
  workload: [],
};

// Mocks are restored after every test (vitest.config.js), and the page is
// booted only once, so each test puts the fake API back.
const mockApi = () => {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (path, init) => ({
    ok: true,
    status: 200,
    json: async () => {
      const url = String(path);
      if (init?.method === 'POST' && url.includes('rebalance')) {
        return {
          ...emptyPlan,
          assignments: [
            {
              issue_id: 'i1',
              title: 'Moved',
              story_points: 5,
              estimated_hours: 30,
              assignee_id: 'u1',
              assignee_name: 'Ada',
              reason: 'Has the most room.',
              alternatives: [
                {
                  assignee_id: 'u2',
                  assignee_name: 'Grace',
                  reason: 'Relevant payments experience.',
                  confidence: 'high',
                  match_evidence: ['Skill: payments'],
                },
              ],
            },
          ],
          unplanned: [
            { issue_id: 'i2', title: 'No room', story_points: 3, reason: 'No one has 18h free.' },
          ],
        };
      }
      if (init?.method === 'POST' && url.includes('/apply')) return [];
      if (init?.method === 'POST' && url.includes('/plan')) return emptyPlan;
      if (url.endsWith('/issues/i2/split')) {
        return {
          parts: [
            {
              title: 'No room · first slice',
              description: 'Small enough to schedule independently.',
              story_points: 2,
              issue_type: 'story',
              acceptance: ['First outcome is usable'],
            },
            {
              title: 'No room · second slice',
              description: 'The remaining independently valuable outcome.',
              story_points: 1,
              issue_type: 'story',
              acceptance: ['Second outcome is usable'],
            },
          ],
          note: 'Review before applying.',
          generated_by: 'rules',
        };
      }
      if (url.endsWith('/sprints/s1/issues')) {
        return [
          {
            id: 'i1',
            sprint_id: 's1',
            title: 'Checkout rollback',
            issue_type: 'story',
            story_points: 5,
            status: 'todo',
            version: 1,
          },
          {
            id: 'i2',
            sprint_id: 's1',
            title: 'No room',
            description: 'Too large for remaining capacity.',
            issue_type: 'story',
            story_points: 3,
            status: 'todo',
            version: 1,
          },
        ];
      }
      if (url.endsWith('/members'))
        return [
          { id: 'u1', name: 'Ada', capacity_hours_per_day: 8 },
          { id: 'u2', name: 'Grace', capacity_hours_per_day: 8, skills: 'Payments' },
        ];
      if (url.endsWith('/sprints')) {
        return [
          {
            id: 's1',
            name: 'S6',
            goal: 'Stabilize checkout payments',
            start_date: '2026-09-07',
            end_date: '2026-09-18',
            committed_story_points: 20,
            closed_at: null,
          },
        ];
      }
      if (url.endsWith('/backlog')) {
        return [{ id: 'b1', title: 'Later', issue_type: 'story', story_points: 3, status: 'todo' }];
      }
      if (url.endsWith('/memories')) {
        return [
          {
            id: 'memory-decision',
            kind: 'decision',
            summary: 'Never release checkout changes without rollback support',
          },
          {
            id: 'memory-1',
            kind: 'event',
            summary: 'Planner review for S5.',
            plan_feedback: {
              sprint_name: 'S5',
              accepted_unchanged: 4,
              owner_changes: 2,
              estimate_changes: 1,
              rejected: 1,
              items: [
                {
                  issue_id: 'story-1',
                  suggested_owner_id: 'u1',
                  suggested_points: 3,
                  confidence: 'high',
                  applied_owner_id: 'u1',
                  applied_points: 3,
                },
                {
                  issue_id: 'story-2',
                  suggested_owner_id: 'u1',
                  suggested_points: 5,
                  confidence: 'high',
                  applied_owner_id: 'u2',
                  applied_points: 8,
                },
                {
                  issue_id: 'story-3',
                  suggested_owner_id: 'u2',
                  suggested_points: 2,
                  confidence: 'medium',
                  applied_owner_id: 'u2',
                  applied_points: 2,
                },
              ],
            },
          },
          {
            id: 'memory-2',
            kind: 'event',
            summary: 'Planner outcome for S4.',
            plan_outcome: {
              sprint_name: 'S4',
              sprint_id: 's4',
              reviewed_suggestions: 5,
              completed: 4,
              carried_over: 1,
              reassigned_after_review: 1,
              estimate_changed_after_review: 2,
            },
          },
        ];
      }
      if (url.includes('/narrative')) {
        return {
          headline: 'Needs attention',
          narrative: 'Ada is away.',
          generated_by: 'rules',
          signals: [
            {
              level: 'risk',
              code: 'over_assigned',
              message: 'Ada owns 10 points, about 60 hours, but has 8 hours this sprint.',
            },
          ],
        };
      }
      if (url.includes('/summary') || url.includes('/standup') || url.includes('/forecast')) {
        return null;
      }
      return [];
    },
  }));
};

beforeEach(mockApi);

beforeAll(async () => {
  localStorage.clear();
  localStorage.setItem('aas_user', JSON.stringify({ id: 'u1', name: 'Ada' }));
  localStorage.setItem('aas_token', 'token');
  localStorage.setItem('aas_project', JSON.stringify({ id: 'p1', name: 'Atlas', key: 'ATL' }));
  // A plan left over from earlier, which is what hid the button.
  localStorage.setItem('aas_plan', JSON.stringify(emptyPlan));
  localStorage.setItem('aas_view', JSON.stringify('backlog'));
  mockApi();
  await import('../product.js');
  await settle();
});

test('planning from the backlog asks for a plan even with an old one on screen', async () => {
  document.querySelector('#plan-from-backlog').click();
  await settle();

  expect(planRequests()).toEqual(['?headroom=0.15&include_backlog=true']);
  expect(document.querySelector('.page-head h1').textContent).toMatch(/^Plan /);
});

test('re-planning keeps the backlog stories in', async () => {
  document.querySelector('#make-plan').click();
  await settle();

  expect(planRequests().at(-1)).toBe('?headroom=0.15&include_backlog=true');
});

test('an over-assigned signal leads straight to a rebalance', async () => {
  document.querySelector('[data-view="overview"]').click();
  await settle();
  document.querySelector('[data-rebalance]').click();
  await settle();

  expect(planRequests().at(-1)).toBe('?headroom=0.15&rebalance=true');
  expect(document.querySelector('.plan-summary').textContent).toContain('Rebalanced');
  const alignment = document.querySelector('.goal-intelligence');
  expect(alignment.textContent).toContain('Stabilize checkout payments');
  expect(alignment.textContent).toContain('Checkout rollback');
  expect(alignment.textContent).toContain('Review against approved decisions');
  expect(alignment.textContent).toContain('not automatic conflict judgments');
});

test('an unplanned story leads directly into an editable AI split review', async () => {
  document.querySelector('[data-view="overview"]').click();
  await settle();
  document.querySelector('[data-rebalance]').click();
  await settle();

  const split = document.querySelector('[data-plan-split="i2"]');
  expect(split.textContent).toContain('Split with AI');
  split.click();
  await settle();

  expect(document.querySelector('#issue-drawer')).not.toBeNull();
  expect(document.querySelector('[data-split-field="title"]').value).toBe('No room · first slice');
  expect(document.querySelector('#split-apply')).not.toBeNull();
});

test('what-if disruption changes the projection without applying the plan', async () => {
  document.querySelector('[data-view="overview"]')?.click();
  await settle();
  document.querySelector('[data-view="plan"]')?.click();
  await settle();
  const before = planRequests().length;
  const urgent = document.querySelector('[data-simulation="urgentPoints"]');
  urgent.value = '20';
  urgent.dispatchEvent(new Event('change', { bubbles: true }));
  await settle();

  expect(document.querySelector('.simulation-result').textContent).toMatch(
    /beyond current spare capacity|spare after this scenario/,
  );
  expect(planRequests()).toHaveLength(before);
});

test('planner review history shows decision counts without claiming accuracy', async () => {
  document.querySelector('[data-view="overview"]')?.click();
  await settle();
  document.querySelector('[data-view="plan"]')?.click();
  await settle();

  const scorecard = document.querySelector('.planning-scorecard');
  expect(scorecard.textContent).toContain('4accepted unchanged');
  expect(scorecard.textContent).toContain('2owner changes');
  expect(scorecard.textContent).toContain('not an AI accuracy score');
  expect(scorecard.textContent).toContain('2 of 20 reviewed suggestions in this band');
  expect(scorecard.textContent).toContain('1 of 20 reviewed suggestions in this band');
  expect(scorecard.textContent).not.toContain('% review stability');
  expect(scorecard.textContent).toContain('not an AI accuracy score or employee score');
  expect(scorecard.textContent).toContain('4 of 5 reviewed suggestions completed');
  expect(scorecard.textContent).toContain('2 resized later');
  expect(scorecard.textContent).toContain('40% were resized after planning');
  expect(scorecard.querySelector('[data-use-scenario="safe"]')).not.toBeNull();
});

test('readiness exposes weak planning inputs without blocking a preview', async () => {
  document.querySelector('[data-view="plan"]')?.click();
  await settle();

  const readiness = document.querySelector('.sprint-readiness');
  expect(readiness.textContent).toContain('Needs review');
  expect(readiness.textContent).toContain('Stabilize checkout payments');
  expect(readiness.textContent).toContain('You can plan with warnings showing');
  expect(document.querySelector('#make-plan')).not.toBeNull();
});

test('accepting a rebalance takes what did not fit off its owner', async () => {
  document.querySelector('[data-rebalance]')?.click();
  await settle();
  expect(document.querySelector('.plan-unplanned').textContent).toContain(
    'off their current owners',
  );

  document.querySelector('#apply-plan').click();
  await settle();

  const [, init] = globalThis.fetch.mock.calls.find(([path]) => String(path).endsWith('/apply'));
  expect(JSON.parse(init.body).assignments).toEqual([
    { issue_id: 'i1', story_points: 5, assignee_id: 'u1' },
    { issue_id: 'i2', assignee_id: null },
  ]);
});

test('a reviewed backup owner can replace the proposal from its evidence', async () => {
  document.querySelector('[data-view="overview"]').click();
  await settle();
  document.querySelector('[data-rebalance]').click();
  await settle();
  const backup = document.querySelector('.plan-alternatives');
  expect(backup.textContent).toContain('Grace');
  expect(backup.textContent).toContain('Skill: payments');
  backup.querySelector('[data-plan-alternative="u2"]').click();
  await settle();
  expect(document.querySelector('#plan-owner-i1').value).toBe('u2');
});

test('lost approval responses freeze review edits and retry the same operation', async () => {
  document.querySelector('[data-view="overview"]').click();
  await settle();
  document.querySelector('[data-rebalance]').click();
  await settle();
  const originalFetch = globalThis.fetch.getMockImplementation();
  let failed = false;
  globalThis.fetch.mockImplementation(async (path, init) => {
    if (String(path).endsWith('/plan/apply') && !failed) {
      failed = true;
      throw new TypeError('Response lost after commit');
    }
    return originalFetch(path, init);
  });
  document.querySelector('#apply-plan').click();
  await settle();
  expect(document.querySelector('#apply-plan').disabled).toBe(false);
  expect(document.querySelector('#apply-plan').textContent).toContain('retry');
  expect(document.querySelector('#make-plan').disabled).toBe(true);
  document.querySelector('#apply-plan').click();
  await settle();
  const requests = globalThis.fetch.mock.calls
    .filter(([path]) => String(path).endsWith('/plan/apply'))
    .map(([, init]) => JSON.parse(init.body));
  expect(requests).toHaveLength(2);
  expect(requests[1]).toEqual(requests[0]);
  expect(requests[0].operation_id).toMatch(/^[0-9a-f-]{36}$/);
});

test('a calibration recommendation replans with its reserve only after confirmation', async () => {
  document.querySelector('[data-view="plan"]')?.click();
  await settle();
  document.querySelector('[data-use-scenario="safe"]').click();
  await settle();

  expect(planRequests().at(-1)).toMatch(/^\?headroom=0\.25(?:&|$)/);
});
