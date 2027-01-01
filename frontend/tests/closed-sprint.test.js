import { beforeEach, expect, test } from 'vitest';
import { state } from '../modules/state.js';
import { burndownChart, issuePanel, plan, sprints, work } from '../modules/views.js';

beforeEach(() => {
  state.user = { id: 'u1', name: 'Ada' };
  state.project = { id: 'p1', name: 'Atlas', key: 'ATL', owner_id: 'u1' };
  state.members = [{ id: 'u1', name: 'Ada', capacityPerDay: 8 }];
  state.sprints = [
    {
      id: 's1',
      name: 'Archived',
      commitment: 3,
      closed_at: '2026-09-18',
      start: '2026-09-07',
      end: '2026-09-18',
      status: 'Closed',
    },
  ];
  state.issues = [
    {
      id: 'i1',
      sprintId: 's1',
      title: 'Delivered story',
      number: 1,
      description: 'Original scope',
      status: 'done',
      points: 3,
      assignee: 'u1',
      labels: [],
      blockedBy: [],
      checklist: [{ text: 'Delivered', done: true }],
    },
  ];
  state.backlog = [];
  state.found = [];
  state.epics = [];
  state.openIssue = 'i1';
  state.comments = { issueId: 'i1', items: [] };
  state.summary = null;
  state.narrative = null;
  state.history = {
    sprints: [{ sprint_id: 's1', stories: 1, done_stories: 1, delivered_points: 3 }],
    hours_by_member: {},
  };
  state.memories = [];
  state.forecast = null;
  state.retro = null;
  state.sprintReview = null;
  state.sprintLedger = null;
  state.year = 2026;
  state.plan = { assignments: [{ issue_id: 'i1' }] };
});

test('archived story details are disabled while discussion remains usable', () => {
  document.body.innerHTML = issuePanel();
  expect(document.querySelector('.closed-story-note').textContent).toContain('read-only');
  for (const id of ['issue-title', 'issue-points', 'issue-state', 'issue-owner', 'issue-labels'])
    expect(document.getElementById(id).matches(':disabled')).toBe(true);
  expect(document.querySelector('[data-check-item]').matches(':disabled')).toBe(true);
  expect(document.querySelector('#save-issue')).toBeNull();
  expect(document.querySelector('#edit-description')).toBeNull();
  expect(document.querySelector('#comment-text').matches(':disabled')).toBe(false);
  expect(document.querySelector('#cancel-issue').textContent).toBe('Close');
});

test('a story surfaces relevant approved decision memory as context', () => {
  state.issues[0].title = 'Retry checkout failures';
  state.memories = [
    { id: 'm1', kind: 'decision', summary: 'Checkout failures retry three times' },
    { id: 'm2', kind: 'decision', summary: 'Use quarterly planning for hiring' },
  ];
  document.body.innerHTML = issuePanel();

  const context = document.querySelector('.decision-context');
  expect(context.textContent).toContain('Checkout failures retry three times');
  expect(context.textContent).not.toContain('quarterly planning');
  expect(context.querySelector('[data-view="memory"]')).not.toBeNull();
});

test('closed board and cached plan offer creating the next sprint', () => {
  document.body.innerHTML = work();
  expect(document.querySelector('.issue-card').getAttribute('draggable')).toBe('false');
  expect(document.querySelector('#new-issue')).toBeNull();
  expect(document.querySelector('#rebalance')).toBeNull();
  expect(document.querySelector('[data-new-story]')).toBeNull();
  expect(document.querySelector('#new-sprint')).not.toBeNull();
  document.body.innerHTML = plan();
  expect(document.body.textContent).toContain('read-only');
  expect(document.querySelector('#make-plan')).toBeNull();
  expect(document.querySelector('#new-sprint')).not.toBeNull();
});

test('open stories still provide editing and planning controls', () => {
  state.sprints[0].closed_at = null;
  state.plan = null;
  document.body.innerHTML = issuePanel();
  expect(document.querySelector('#issue-title').matches(':disabled')).toBe(false);
  expect(document.querySelector('#save-issue')).not.toBeNull();
  document.body.innerHTML = work();
  expect(document.querySelector('.issue-card').getAttribute('draggable')).toBe('true');
  expect(document.querySelector('#new-issue')).not.toBeNull();
  document.body.innerHTML = plan();
  expect(document.querySelector('#make-plan')).not.toBeNull();
});

test('sprint history offers a read-only story ledger with delivery facts', () => {
  document.body.innerHTML = sprints();
  expect(document.querySelector('[data-sprint-ledger="s1"]')).not.toBeNull();

  state.sprintLedger = { sprintId: 's1', loading: false, error: '', issues: state.issues };
  document.body.innerHTML = sprints();
  const ledger = document.querySelector('.sprint-ledger-detail');
  expect(ledger.textContent).toContain('Archived story ledger');
  expect(ledger.textContent).toContain('ATL-1 · Delivered story');
  expect(ledger.textContent).toContain('3 pts · Delivered');
  expect(ledger.querySelector('[data-open-story="i1"]')).not.toBeNull();
});

test('sprint review storytelling stays editable and cites delivered work', () => {
  document.body.innerHTML = sprints();
  expect(document.querySelector('[data-sprint-review="s1"]')).not.toBeNull();

  state.sprintReview = {
    sprintId: 's1',
    loading: false,
    draft: 'Demo the delivered story, then explain what remains.',
    stories: state.issues,
  };
  document.body.innerHTML = sprints();
  const review = document.querySelector('.sprint-review-story');
  expect(review.querySelector('#sprint-review-draft').value).toContain('Demo the delivered story');
  expect(review.querySelector('[data-open-story="i1"]')).not.toBeNull();
  expect(review.textContent).toContain('nothing is sent, published or presented automatically');
});

test('a sprint closed on its first day says so instead of waiting for working days', () => {
  state.summary = { burndown: [{ day: '2026-09-07', ideal_remaining: 3, actual_remaining: 0 }] };
  expect(burndownChart()).toContain('Archived closed on day 1 with 3 points finished.');
  document.body.innerHTML = sprints();
  expect(document.body.textContent).toContain('1 of 1 story');
  expect(document.querySelector('.sprint-card .tag').textContent).toMatch(/closed/);
});

test('a sprint that runs over New Year is listed in both years', () => {
  Object.assign(state.sprints[0], { start: '2026-12-28', end: '2027-01-08' });
  const listed = (year) => {
    state.year = year;
    document.body.innerHTML = sprints();
    return document.querySelectorAll('.sprint-card').length;
  };
  expect([2025, 2026, 2027, 2028].map(listed)).toEqual([0, 1, 1, 0]);
});
