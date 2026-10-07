import { beforeEach, expect, test } from 'vitest';
import { state } from '../modules/state.js';
import { issuePanel, plan, work } from '../modules/views.js';

beforeEach(() => {
  state.user = { id: 'u1', name: 'Ada' };
  state.project = { id: 'p1', name: 'Atlas', key: 'ATL', owner_id: 'u1' };
  state.members = [{ id: 'u1', name: 'Ada', capacityPerDay: 8 }];
  state.sprints = [{ id: 's1', name: 'Archived', commitment: 3, closed_at: '2026-09-18' }];
  state.issues = [
    {
      id: 'i1',
      sprintId: 's1',
      title: 'Delivered story',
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
