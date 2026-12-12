/**
 * The bell: what happened to you, and a click away from the story it is about.
 */
import { beforeEach, expect, test, vi } from 'vitest';

const settle = async () => {
  for (let turn = 0; turn < 10; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

const NOTE = {
  id: 'n1',
  user_id: 'u1',
  project_id: 'p1',
  issue_id: '11111111-2222-3333-4444-555555555555',
  kind: 'mention',
  title: 'Grace mentioned you on ATL-7 Refund webhooks',
  excerpt: '@Ada can you check the retries?',
  read: false,
  created_at: new Date(Date.now() - 5 * 60000).toISOString(),
};

const posts = (path) =>
  globalThis.fetch.mock.calls
    .filter(([url, init]) => String(url) === path && init?.method === 'POST')
    .map(([, init]) => JSON.parse(init.body));

beforeEach(async () => {
  localStorage.clear();
  document.body.innerHTML = '';
  localStorage.setItem('aas_user', JSON.stringify({ id: 'u1', name: 'Ada' }));
  localStorage.setItem('aas_token', 'token');
  localStorage.setItem('aas_project', JSON.stringify({ id: 'p1', name: 'Atlas', key: 'ATL' }));
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    const path = String(url);
    let body = [];
    if (path === '/auth/me/notifications') body = { unread: 1, items: [NOTE] };
    else if (path === '/auth/me/notifications/read') {
      body = { unread: 0, items: [{ ...NOTE, read: true }] };
    } else if (path === `/issues/${NOTE.issue_id}`) {
      body = {
        id: NOTE.issue_id,
        project_id: 'p1',
        sprint_id: 's1',
        title: 'Refund webhooks',
        description: '',
        issue_type: 'story',
        story_points: 5,
        status: 'todo',
        assignee_id: null,
        blocked_by: [],
        version: 1,
        number: 7,
      };
    } else if (path === '/projects')
      body = [{ id: 'p1', name: 'Atlas', key: 'ATL', owner_id: 'u1' }];
    else if (/summary|narrative|standup|history/.test(path)) body = null;
    return { ok: true, status: 200, json: async () => body };
  });
  vi.resetModules();
  await import('../product.js');
  await settle();
});

test('the bell says how much is unread', () => {
  expect(document.querySelector('.inbox-count').textContent).toBe('1');
  // Named by hidden text, not aria-label: the badge shows "9+" past nine, and
  // a label that omits the visible text fails WCAG 2.5.3.
  expect(document.querySelector('#inbox').hasAttribute('aria-label')).toBe(false);
  expect(document.querySelector('#inbox .sr-only').textContent).toBe('Notifications, 1 unread');
});

test('opening one marks it read and opens its story', async () => {
  document.querySelector('#inbox').click();
  await settle();
  const item = document.querySelector('[data-note="n1"]');
  expect(item.textContent).toContain('Grace mentioned you on ATL-7 Refund webhooks');
  expect(item.textContent).toContain('5m');

  item.click();
  await settle();

  expect(posts('/auth/me/notifications/read')).toEqual([{ ids: ['n1'] }]);
  expect(document.querySelector('#issue-title').value).toBe('Refund webhooks');
  expect(document.querySelector('.inbox-count')).toBeNull();
});

test('"mark all read" asks for all of them', async () => {
  document.querySelector('#inbox').click();
  await settle();
  document.querySelector('#inbox-read-all').click();
  await settle();

  expect(posts('/auth/me/notifications/read')).toEqual([{}]);
});
