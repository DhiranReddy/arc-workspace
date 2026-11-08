import { beforeEach, expect, test, vi } from 'vitest';
import { state, clearSession } from '../modules/state.js';
import { activityKey, activityPanel, bindActivity } from '../modules/activity.js';

const event = (id) => ({
  id,
  at: '2026-10-11T08:00:00Z',
  actor_id: 'u1',
  collection: 'users',
  operation: 'updated',
  changed_fields: ['password_hash'],
  target_id: '<private-record>',
  request_id: '<request>',
});
const response = (body) => ({ ok: true, status: 200, json: async () => body });
beforeEach(() => {
  clearSession();
  state.token = crypto.randomUUID();
  state.user = { id: 'u1' };
  state.view = 'personal';
  state.organizationId = 'org1';
  state.workspaceData = {
    activityKey: activityKey(),
    activity: { durable: true, items: [event('one')], next_cursor: 'next' },
  };
});

test('activity escapes metadata, uses safe human labels and hides wrong scopes', () => {
  const content = activityPanel(true);
  expect(content).toContain('Your activity');
  expect(content).toContain('Password');
  expect(content).not.toContain('password_hash');
  expect(content).not.toContain('<private-record>');
  expect(content).toContain('&lt;private-record&gt;');
  state.view = 'organization';
  expect(activityPanel()).toBe('');
});

test('empty database history and non-PostgreSQL mode are honest states', () => {
  state.workspaceData.activity.items = [];
  expect(activityPanel(true)).toContain('History starts');
  state.workspaceData.activity.durable = false;
  expect(activityPanel(true)).toContain('unavailable in this storage mode');
  expect(activityPanel(true)).not.toContain('Load older activity');
});

test('filter selection requests a new scoped history snapshot', () => {
  document.body.innerHTML = activityPanel(true);
  const refresh = vi.fn();
  bindActivity(vi.fn(), refresh);
  const filter = document.querySelector('#activity-filter');
  filter.value = 'sessions';
  filter.dispatchEvent(new Event('change'));
  expect(state.activityFilter).toBe('sessions');
  expect(refresh).toHaveBeenCalledOnce();
  expect(activityPanel(true)).toContain('Loading filtered activity');
  expect(activityPanel(true)).not.toContain('Password');
  expect(activityPanel(true)).not.toContain('Load older activity');
});

test('a failed filter read shows an inline error and retry instead of loading forever', () => {
  state.activityFilter = 'sessions';
  state.workspaceError = 'Could not load filtered history.';
  document.body.innerHTML = activityPanel(true);
  expect(document.querySelector('[role="alert"]').textContent).toContain(
    'Could not load filtered history',
  );
  const refresh = vi.fn();
  bindActivity(vi.fn(), refresh);
  document.querySelector('[data-activity-filter-retry]').click();
  expect(refresh).toHaveBeenCalledOnce();
  expect(document.querySelector('[data-activity-filter-retry]').textContent).toBe('Retrying…');
});

test('older pages are deduplicated and old-account responses are rejected', async () => {
  document.body.innerHTML = activityPanel(true);
  const render = vi.fn();
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    response({ items: [event('one'), event('two')], next_cursor: null }),
  );
  bindActivity(render, vi.fn());
  document.querySelector('[data-activity-more]').click();
  await vi.waitFor(() => expect(render).toHaveBeenCalledOnce());
  expect(state.workspaceData.activity.items.map((row) => row.id)).toEqual(['one', 'two']);
  state.workspaceData.activity.next_cursor = 'next';
  document.body.innerHTML = activityPanel(true);
  let finish;
  globalThis.fetch.mockImplementation(
    () =>
      new Promise((done) => {
        finish = done;
      }),
  );
  bindActivity(render, vi.fn());
  document.querySelector('[data-activity-more]').click();
  clearSession();
  finish(response({ items: [event('private-old-account')], next_cursor: null }));
  await new Promise((done) => setTimeout(done, 0));
  expect(state.workspaceData).toBeNull();
  expect(render).toHaveBeenCalledOnce();
});

test('a failed older activity page stays visible and can be retried', async () => {
  const fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockRejectedValueOnce(new Error('Network unavailable'))
    .mockResolvedValueOnce(response({ items: [event('two')], next_cursor: null }));
  const refreshPanel = () => {
    document.body.innerHTML = activityPanel(true);
    bindActivity(refreshPanel, vi.fn());
  };
  refreshPanel();
  document.querySelector('[data-activity-more]').click();
  await vi.waitFor(() =>
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('Could not reach'),
  );
  expect(document.querySelector('[data-activity-more]').textContent).toBe('Retry older activity');

  document.querySelector('[data-activity-more]').click();
  await vi.waitFor(() =>
    expect(state.workspaceData.activity.items.map((row) => row.id)).toEqual(['one', 'two']),
  );
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(document.querySelector('[role="alert"]')).toBeNull();
});
