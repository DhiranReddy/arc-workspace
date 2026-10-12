import { beforeEach, expect, test } from 'vitest';
import {
  state,
  resetWorkspace,
  isLead,
  isManager,
  isOrgAdmin,
  canReview,
} from '../modules/state.js';
import { appTemplate, plan, team, memory } from '../modules/views.js';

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
});

test('organization admins have a scoped, multi-role editor with stable input IDs', () => {
  state.access = { project_id: 'p1', roles: ['org_admin'] };
  document.body.innerHTML = team();
  expect(document.querySelector('[data-member-access="u2"]')).not.toBeNull();
  expect(document.querySelector('#access-manager-u2')).not.toBeNull();
  expect(document.querySelector('#access-reports-u2')).not.toBeNull();
});

test('a cached review becomes unavailable after its reporting permission is revoked', () => {
  state.memoryTab = 'reviews';
  state.review = { member_id: 'u2', summary: 'Sensitive old review' };
  expect(memory()).toContain('This review is no longer available');
  expect(memory()).not.toContain('Sensitive old review');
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
