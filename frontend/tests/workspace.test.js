import { beforeEach, expect, test, vi } from 'vitest';
import { clearSession, state } from '../modules/state.js';
import {
  actionDashboard,
  impactDashboard,
  personalDashboard,
  refreshWorkspace,
  bindWorkspace,
  organizationPulse,
} from '../modules/workspace.js';

const prefs = () => ({
  id: 'u1',
  user_id: 'u1',
  timezone: 'UTC',
  workday_start: 9,
  quiet_start: 18,
  quiet_end: 9,
  reminders: false,
});
const data = () => ({
  workspace: { preferences: prefs(), focus: [], onboarding: [], organization_admin: false },
  actions: {
    unread: 1,
    items: [
      {
        key: 'a:1',
        title: 'Launch',
        detail: 'Team announcement',
        kind: 'announcement',
        view: 'actions',
        read: false,
      },
    ],
  },
  calendars: [
    { provider: 'google', configured: false, connected: false },
    { provider: 'microsoft', configured: false, connected: false },
  ],
  impact: { month: '2026-10', draft: '', version: 0, evidence: [] },
  month: '2026-10',
  org: 'org1',
  activityScope: 'personal',
});
const response = (body) => ({ ok: true, status: 200, json: async () => body });

beforeEach(() => {
  clearSession();
  state.token = crypto.randomUUID();
  state.user = { id: 'u1', name: 'Ada' };
  state.organizationId = 'org1';
  state.impactMonth = '2026-10';
  state.view = 'impact';
  state.workspaceData = data();
});

test('all personal screens have real empty states and escape evidence', () => {
  expect(actionDashboard()).toContain('Launch');
  expect(personalDashboard()).toContain('Not set up for this workspace yet');
  expect(personalDashboard()).toContain('No automatic event write-back');
  expect(personalDashboard()).toContain('Coming soon');
  state.workspaceData.impact.evidence = [
    { title: '<script>secret</script>', project: 'Craft', kind: 'shipped' },
  ];
  expect(impactDashboard()).not.toContain('<script>');
  expect(impactDashboard()).toContain('&lt;script&gt;');
  state.workspaceData = null;
  state.workspaceError = 'Network unavailable';
  expect(actionDashboard()).toContain('Network unavailable');
  expect(personalDashboard()).not.toContain('All caught up');
});

test('account fencing rejects completed reads from the old account', async () => {
  const resolvers = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(
    () => new Promise((done) => resolvers.push(done)),
  );
  const pending = refreshWorkspace();
  clearSession();
  resolvers.forEach((resolve) => resolve(response({ private: 'old account' })));
  await pending;
  expect(state.workspaceData).toBeNull();
});

test('transient refresh failures keep same-scope personal data visible with retry', async () => {
  const cached = state.workspaceData;
  vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'));

  const pending = refreshWorkspace();
  expect(state.workspaceLoading).toBe(true);
  expect(actionDashboard()).toContain('Refreshing your workspace');
  await pending;

  expect(state.workspaceData).toBe(cached);
  expect(state.workspaceError).toBeTruthy();
  expect(actionDashboard()).toContain('Launch');
  expect(actionDashboard()).toContain('last loaded information is still shown');
  expect(actionDashboard()).toContain('Retry refresh');
});

test('workspace access failures clear the cached personal data', async () => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue({
    ok: false,
    status: 403,
    json: async () => ({ detail: 'Forbidden' }),
  });

  await refreshWorkspace();

  expect(state.workspaceData).toBeNull();
  expect(state.workspaceError).toBeTruthy();
  expect(actionDashboard()).toContain(state.workspaceError);
  expect(actionDashboard()).not.toContain('Launch');
});

test('a hydration fence change is retried without waiting for the polling interval', async () => {
  const resolvers = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(
    () => new Promise((done) => resolvers.push(done)),
  );
  const pending = refreshWorkspace();
  state.organizationId = 'org2';
  resolvers.forEach((resolve) => resolve(response({})));
  await pending;
  // The original snapshot remains; it was not populated with this stale read.
  expect(state.workspaceData.org).toBe('org1');
});

test('a different organization never renders a stale pulse', () => {
  state.workspaceData.pulse = { projects: [{ name: 'Private old team' }] };
  state.organizationId = 'org2';
  expect(organizationPulse()).toBe('');
});

test('impact save carries the version that was reviewed', async () => {
  document.body.innerHTML = impactDashboard();
  state.workspaceData.impact.version = 7;
  const writes = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (path, options) => {
    if (options.method === 'PUT') {
      writes.push([path, JSON.parse(options.body)]);
      return response({ version: 8 });
    }
    if (path === '/auth/me/workspace') return response(data().workspace);
    if (path === '/auth/me/actions') return response(data().actions);
    if (path === '/auth/me/calendars') return response(data().calendars);
    return response(data().impact);
  });
  bindWorkspace(() => {});
  document.querySelector('#impact-text').value = 'My story';
  document
    .querySelector('#impact-form')
    .requestSubmit(document.querySelector('#impact-form button'));
  for (let i = 0; i < 12; i++) await Promise.resolve();
  expect(writes).toEqual([['/auth/me/impact/2026-10', { text: 'My story', version: 7 }]]);
});

test('an unsaved impact edit retains its baseline after a background version change', () => {
  document.body.innerHTML = impactDashboard();
  bindWorkspace(() => {});
  const input = document.querySelector('#impact-text');
  input.value = 'My unsaved story';
  input.dispatchEvent(new Event('input'));
  expect(state.impactEdits['2026-10'].version).toBe(0);
  state.workspaceData.impact = { draft: 'Saved on another device', version: 1, evidence: [] };
  document.body.innerHTML = impactDashboard();
  bindWorkspace(() => {});
  expect(document.querySelector('#impact-text').value).toBe('My unsaved story');
  expect(document.querySelector('#impact-form [type="submit"]').disabled).toBe(true);
  expect(document.body.textContent).toContain('Your saved summary changed');
  clearSession();
  expect(state.impactEdits).toEqual({});
});
