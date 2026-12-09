/**
 * Following a link to a story while signed out: sign in, and land on it.
 */
import { expect, test, vi } from 'vitest';

const settle = async () => {
  for (let turn = 0; turn < 10; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

const ID = '11111111-2222-3333-4444-555555555555';

test('the story opens once you have signed in', async () => {
  localStorage.clear();
  window.history.replaceState({}, '', `/stories/${ID}`);
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
    const path = String(url);
    let body = [];
    if (path === '/auth/login') {
      body = { access_token: 'token', user: { id: 'u1', name: 'Ada', email: 'ada@example.com' } };
    } else if (path === '/projects')
      body = [{ id: 'p1', name: 'Atlas', key: 'ATL', owner_id: 'u1' }];
    else if (path === `/issues/${ID}`) {
      body = {
        id: ID,
        project_id: 'p1',
        sprint_id: null,
        title: 'Waiting in the backlog',
        description: '',
        issue_type: 'story',
        story_points: 3,
        status: 'todo',
        assignee_id: null,
        blocked_by: [],
        version: 1,
        number: 3,
      };
    } else if (/summary|narrative|standup|history/.test(path)) body = null;
    return { ok: true, status: 200, json: async () => body };
  });
  vi.resetModules();
  await import('../product.js');
  await settle();
  expect(document.querySelector('#auth-form')).not.toBeNull();

  document.querySelector('input[name="email"]').value = 'ada@example.com';
  document.querySelector('#auth-form').dispatchEvent(new Event('submit', { cancelable: true }));
  document.querySelector('input[name="password"]').value = 'correct horse battery';
  document.querySelector('#auth-form').dispatchEvent(new Event('submit', { cancelable: true }));
  await settle();

  expect(document.querySelector('#modal')).toBeNull();
  expect(document.querySelector('#issue-title').value).toBe('Waiting in the backlog');
  expect(window.location.pathname).toBe('/app'); // the workspace's own address, not the homepage
});
