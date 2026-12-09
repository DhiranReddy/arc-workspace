/** The first-run checklist reads real state, so it cannot claim false progress. */
import { beforeEach, expect, test } from 'vitest';

import { setupPending, setupSteps } from '../modules/setup.js';
import { state } from '../modules/state.js';

const done = (id) => setupSteps().find((step) => step.id === id).done;

beforeEach(() => {
  Object.assign(state, {
    user: { id: 'u1', name: 'Nina' },
    project: null,
    members: [],
    invites: [],
    sprints: [],
    issues: [],
    setupDismissed: false,
  });
});

test('a brand new workspace has everything left to do', () => {
  expect(setupSteps().every((step) => !step.done)).toBe(true);
  expect(setupPending()).toBe(true);
});

test('each step turns on only when its own state exists', () => {
  state.project = { id: 'p1' };
  expect(done('project')).toBe(true);
  expect(done('profile')).toBe(false);

  state.members = [{ id: 'u1', name: 'Nina', skills: '' }];
  expect(done('profile')).toBe(false); // present, but no skills recorded
  state.members = [{ id: 'u1', name: 'Nina', skills: 'Python' }];
  expect(done('profile')).toBe(true);

  expect(done('team')).toBe(false);
  state.invites = [{ email: 'a@b.com' }];
  expect(done('team')).toBe(true);

  state.sprints = [{ id: 's1' }];
  expect(done('sprint')).toBe(true);
});

test('adding work is not the same as having it assigned', () => {
  state.issues = [{ id: 'i1', assignee: null }];
  expect(done('stories')).toBe(true);
  expect(done('plan')).toBe(false);

  state.issues = [
    { id: 'i1', assignee: 'u1' },
    { id: 'i2', assignee: null },
  ];
  expect(done('plan')).toBe(false); // one story still unowned

  state.issues = [
    { id: 'i1', assignee: 'u1' },
    { id: 'i2', assignee: 'u2' },
  ];
  expect(done('plan')).toBe(true);
});

test('an empty board does not count as a planned sprint', () => {
  state.issues = [];
  expect(done('plan')).toBe(false);
});

test('closing a sprint does not send the checklist backwards', () => {
  state.sprints = [{ id: 's1', closed_at: '2026-12-01T00:00:00Z' }];
  state.issues = [];
  expect(done('sprint')).toBe(true);
  expect(done('stories')).toBe(true);
  expect(done('plan')).toBe(true);
});

test('the checklist goes away when finished', () => {
  Object.assign(state, {
    project: { id: 'p1' },
    members: [
      { id: 'u1', name: 'Nina', skills: 'Python' },
      { id: 'u2', name: 'Sam' },
    ],
    sprints: [{ id: 's1' }],
    issues: [{ id: 'i1', assignee: 'u1' }],
  });
  expect(setupSteps().every((step) => step.done)).toBe(true);
  expect(setupPending()).toBe(false);
});

test('a solo lead can hide it without finishing it', () => {
  state.project = { id: 'p1' };
  expect(setupPending()).toBe(true);
  state.setupDismissed = true;
  expect(setupPending()).toBe(false);
});

test('a scoped member gets personal next steps, never invite or planning actions', () => {
  state.project = { id: 'p1', access_policy: 2, owner_id: 'lead', lead_ids: [] };
  const steps = setupSteps();
  expect(steps.map((step) => step.action)).toEqual(['go-team', 'go-personal', 'go-work']);
  expect(steps.map((step) => step.id)).not.toContain('plan');
  state.workspaceData = { workspace: { onboarding: [{ complete: true }] } };
  expect(done('rhythm')).toBe(true);
});
