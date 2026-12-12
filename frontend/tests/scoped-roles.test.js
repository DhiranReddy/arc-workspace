import { beforeEach, expect, test } from 'vitest';
import {
  state,
  resetWorkspace,
  isLead,
  isManager,
  isOrgAdmin,
  canReview,
} from '../modules/state.js';
import { appTemplate, plan, team, memory, sprints } from '../modules/views.js';

beforeEach(() => {
  resetWorkspace();
  state.user = { id: 'u1', name: 'Ada' };
  state.project = {
    id: 'p1',
    name: 'Atlas',
    owner_id: 'u0',
    access_policy: 2,
    lead_ids: [],
    manager_ids: [],
    reporting_lines: { u2: 'u1' },
  };
  state.members = [
    { id: 'u1', name: 'Ada', role: 'Member' },
    { id: 'u2', name: 'Grace', role: 'Member' },
  ];
});

test('delivery, people management and organization administration are independent', () => {
  state.project.lead_ids = ['u1'];
  expect(isLead()).toBe(true);
  expect(isManager()).toBe(false);
  expect(canReview('u2')).toBe(false);
  state.project.manager_ids = ['u1'];
  expect(canReview('u2')).toBe(true);
  expect(canReview('u3')).toBe(false);
  expect(isOrgAdmin()).toBe(false);
  state.access = { project_id: 'p1', roles: ['org_admin'] };
  expect(isOrgAdmin()).toBe(true);
  state.access.project_id = 'other';
  expect(isOrgAdmin()).toBe(false);
});

test('members have no planning action or role editor', () => {
  document.body.innerHTML = appTemplate();
  expect(document.querySelector('.side-nav [data-view="plan"]')).toBeNull();
  expect(plan()).toContain('Your team lead manages sprint planning');
  expect(team()).not.toContain('data-member-access');
  document.body.innerHTML = team();
  expect(document.querySelector('[data-save-member="u1"]')).not.toBeNull();
  expect(document.querySelector('[data-save-member="u2"]')).toBeNull();
});

test('scoped sprint edits and closure controls are available only to delivery leads', () => {
  state.year = 2026;
  state.sprints = [
    { id: 's1', name: 'Sprint', start: '2026-10-05', end: '2026-10-16', commitment: 20 },
  ];
  document.body.innerHTML = sprints();
  expect(document.querySelector('[data-edit-sprint]')).toBeNull();
  expect(document.querySelector('[data-close-sprint]')).toBeNull();
  expect(document.querySelector('[data-delete-sprint]')).toBeNull();
  state.project.lead_ids = ['u1'];
  document.body.innerHTML = sprints();
  expect(document.querySelector('[data-edit-sprint]')).not.toBeNull();
  expect(document.querySelector('[data-close-sprint]')).not.toBeNull();
});

test('project leads can edit planning profiles while managers and org admins cannot edit peers', () => {
  for (const role of ['manager', 'org_admin']) {
    state.project.manager_ids = role === 'manager' ? ['u1'] : [];
    state.access = { project_id: 'p1', roles: [role] };
    document.body.innerHTML = team();
    expect(document.querySelector('[data-save-member="u2"]')).toBeNull();
  }
  state.project.lead_ids = ['u1'];
  document.body.innerHTML = team();
  expect(document.querySelector('[data-save-member="u2"]')).not.toBeNull();
});

test('organization admins have a scoped, multi-role editor with stable input IDs', () => {
  state.access = { project_id: 'p1', roles: ['org_admin'] };
  document.body.innerHTML = team();
  expect(document.querySelector('[data-member-access="u2"]')).not.toBeNull();
  expect(document.querySelector('#access-manager-u2')).not.toBeNull();
  expect(document.querySelector('#access-reports-u2')).not.toBeNull();
});

test('sustainability flags repeated work pressure without producing a people score', () => {
  state.history = {
    sprints: [],
    hours_by_member: {},
    sustainability: [
      {
        sprint_id: 's1',
        member_id: 'u1',
        utilization_percent: 112,
        story_count: 5,
        workstreams: 4,
        maintenance_points: 3,
      },
      {
        sprint_id: 's2',
        member_id: 'u1',
        utilization_percent: 108,
        story_count: 4,
        workstreams: 3,
        maintenance_points: 5,
      },
    ],
  };
  state.issues = [
    { id: 'i1', assignee: 'u1', status: 'todo', points: 5, type: 'bug', labels: ['payments'] },
    { id: 'i2', assignee: 'u1', status: 'todo', points: 3, type: 'task', labels: ['ops'] },
  ];
  document.body.innerHTML = team();

  const panel = document.querySelector('.sustainability');
  expect(panel.textContent).toContain('2 sprints above recorded capacity');
  expect(panel.textContent).toContain('bugs or maintenance');
  expect(panel.textContent).toContain('does not infer burnout');
  expect(panel.textContent).not.toContain('performance score:');
});

test('skill growth recommends only a candidate with related delivery evidence and capacity', () => {
  state.members[0].skills = 'Payments';
  state.summary = {
    members: [
      { member_id: 'u1', utilization_percent: 70 },
      { member_id: 'u2', utilization_percent: 55 },
    ],
  };
  state.issues = [
    {
      id: 'done-1',
      assignee: 'u2',
      status: 'done',
      title: 'Payments reconciliation support',
      description: '',
      labels: [],
    },
  ];
  document.body.innerHTML = team();

  const growth = document.querySelector('.skill-growth');
  expect(growth.textContent).toContain('Payments');
  expect(growth.textContent).toContain('Grace');
  expect(growth.textContent).toContain('1 related completed story');
  expect(growth.textContent).toContain('development opportunities');
});

test('a cached review becomes unavailable after its reporting permission is revoked', () => {
  state.memoryTab = 'reviews';
  state.review = { member_id: 'u2', summary: 'Sensitive old review' };
  expect(memory()).toContain('This review is no longer available');
  expect(memory()).not.toContain('Sensitive old review');
});

test('a manager is offered the whole-team review only once someone reports to them', () => {
  state.memoryTab = 'reviews';
  state.project.manager_ids = ['u1'];
  state.project.reporting_lines = {};
  expect(memory()).not.toContain('Whole team');
  state.project.reporting_lines = { u2: 'u1' };
  expect(memory()).toContain('Whole team');
});

test('scoped access and private people data reset when changing workspace', () => {
  state.access = { project_id: 'p1', roles: ['org_admin'] };
  state.recognitions = [{ message: 'Private appreciation' }];
  state.leaveRequests = [{ reason: 'Private reason' }];
  resetWorkspace();
  expect(state.access).toBeNull();
  expect(state.recognitions).toEqual([]);
  expect(state.leaveRequests).toEqual([]);
});
