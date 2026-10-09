import { expect, test } from 'vitest';
import { reviewPlan } from '../modules/planning.js';

const draft = () => ({
  hours_per_point: 6,
  headroom_percent: 15,
  assignments: [{ issue_id: 'i1', assignee_id: 'a', story_points: 3 }],
  unplanned: [],
  workload: [
    {
      member_id: 'a',
      existing_hours: 12,
      current_hours: 12,
      available_hours: 40,
      assigned_points: 5,
    },
    {
      member_id: 'b',
      existing_hours: 0,
      current_hours: 0,
      available_hours: 20,
      assigned_points: 0,
    },
  ],
});

test('owner and point edits update load while retaining fixed work and the original proposal', () => {
  const proposal = draft();
  proposal.edits = { i1: { assignee_id: 'b', story_points: 2 } };
  const review = reviewPlan(proposal);
  expect(review.workload.map((row) => [row.assigned_hours, row.assigned_points])).toEqual([
    [12, 2],
    [12, 2],
  ]);
  expect(review.headroomKept).toBe(true);
  expect(review.needsOverride).toBe(false);
  expect(proposal.assignments[0]).toMatchObject({ assignee_id: 'a', story_points: 3 });
});

test('a reduced buffer is distinguished from an overload and zero availability is flagged', () => {
  const proposal = draft();
  proposal.edits = { i1: { assignee_id: 'b', story_points: 3 } };
  let review = reviewPlan(proposal);
  expect(review.headroomKept).toBe(false);
  expect(review.needsOverride).toBe(false);
  proposal.workload[1].available_hours = 0;
  review = reviewPlan(proposal);
  expect(review.needsOverride).toBe(true);
  expect(review.workload[1].over_capacity).toBe(true);
});

test('fractional and blank estimates cannot be accepted', () => {
  const proposal = draft();
  for (const points of [null, -1, 2.5]) {
    proposal.edits = { i1: { story_points: points } };
    expect(reviewPlan(proposal).invalid).toBe(true);
  }
});
