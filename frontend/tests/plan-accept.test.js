/**
 * "Accept" is offered only when accepting would write something.
 *
 * A plan that placed nothing still offered it, and accepting reported
 * "0 stories assigned".
 */
import { beforeEach, expect, test } from 'vitest';
import { state } from '../modules/state.js';
import { plan } from '../modules/views.js';

const tooBig = {
  issue_id: 'i2',
  title: 'Billing rewrite',
  story_points: 21,
  reason: 'fits nobody',
};

beforeEach(() => {
  state.user = { id: 'u1', name: 'Ada' };
  state.project = { id: 'p1', name: 'Atlas', key: 'ATL', owner_id: 'u1' };
  state.sprints = [
    { id: 's1', name: 'S1', start: '2020-01-01', end: '2099-12-31', commitment: 20 },
  ];
  state.issues = [
    { id: 'i2', sprintId: 's1', title: 'Billing rewrite', points: 21, status: 'todo' },
  ];
  state.members = [{ id: 'u1', name: 'Ada' }];
});

const proposal = (extra) => ({
  sprint_id: 's1',
  headroom_percent: 15,
  generated_by: 'rules',
  hours_per_point: 6,
  assignments: [],
  unplanned: [tooBig],
  workload: [],
  ...extra,
});

test('a plan that places nothing offers no Accept, and says what to do instead', () => {
  state.plan = proposal();
  document.body.innerHTML = plan();

  expect(document.querySelector('#apply-plan')).toBeNull();
  expect(document.querySelector('#discard-plan')).not.toBeNull();
  expect(document.body.textContent).toContain('Nothing here to accept');
});

test('a rebalance with nothing placed still offers Accept: it takes work off someone', () => {
  state.plan = proposal({ rebalance: true });
  document.body.innerHTML = plan();

  expect(document.querySelector('#apply-plan')).not.toBeNull();
});

test('a plan that places something offers Accept', () => {
  state.plan = proposal({
    assignments: [
      {
        issue_id: 'i2',
        title: 'Billing rewrite',
        story_points: 5,
        estimated_hours: 30,
        assignee_id: 'u1',
        assignee_name: 'Ada',
        reason: 'room',
      },
    ],
    unplanned: [],
  });
  document.body.innerHTML = plan();

  expect(document.querySelector('#apply-plan')).not.toBeNull();
});
