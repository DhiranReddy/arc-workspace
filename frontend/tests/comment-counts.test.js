/**
 * What has been said on a story shows on the board, and mentions stand out.
 */
import { beforeEach, expect, test, vi } from 'vitest';

const settle = async () => {
  for (let turn = 0; turn < 8; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

const story = (id, title, count) => ({
  id,
  sprint_id: 's1',
  title,
  description: '',
  issue_type: 'story',
  story_points: 3,
  status: 'todo',
  assignee_id: null,
  blocked_by: [],
  version: 1,
  number: 1,
  comment_count: count,
});

beforeEach(async () => {
  localStorage.clear();
  document.body.innerHTML = '';
  localStorage.setItem('aas_user', JSON.stringify({ id: 'u1', name: 'Ada Lovelace' }));
  localStorage.setItem('aas_token', 'token');
  localStorage.setItem('aas_project', JSON.stringify({ id: 'p1', name: 'Atlas', key: 'ATL' }));
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    const path = String(url);
    const endpoint = path.split('?')[0];
    let body = [];
    if (endpoint.endsWith('/comments') && init?.method === 'POST') {
      body = {
        id: 'c9',
        issue_id: 'i1',
        author_id: 'u1',
        author_name: 'Ada Lovelace',
        text: 'Done',
        mentions: [],
        created_at: '2026-09-26T09:00:00Z',
      };
    } else if (endpoint.endsWith('/comments')) {
      body = [
        {
          id: 'c1',
          issue_id: 'i1',
          author_id: 'u1',
          author_name: 'Ada Lovelace',
          text: '@Grace Hopper and @grace -- is <script>alert(1)</script> fixed?',
          mentions: ['u2'],
          created_at: '2026-09-25T09:00:00Z',
        },
        {
          id: 'c2',
          issue_id: 'i1',
          author_id: 'u2',
          author_name: 'Grace Hopper',
          text: 'Yes, fixed.',
          mentions: [],
          created_at: '2026-09-25T10:00:00Z',
        },
      ];
    } else if (path.endsWith('/sprints/s1/issues')) {
      body = [story('i1', 'Talked about', 2), story('i2', 'Quiet', 0)];
    } else if (path.endsWith('/sprints')) {
      body = [
        {
          id: 's1',
          project_id: 'p1',
          name: 'S1',
          goal: '',
          start_date: '2020-01-01',
          end_date: '2099-12-31',
          committed_story_points: 20,
          closed_at: null,
        },
      ];
    } else if (path.endsWith('/members')) {
      body = [
        { id: 'u1', name: 'Ada Lovelace', capacity_hours_per_day: 8 },
        { id: 'u2', name: 'Grace Hopper', capacity_hours_per_day: 8 },
      ];
    } else if (/summary|narrative|standup|history/.test(path)) body = null;
    return { ok: true, status: 200, json: async () => body };
  });
  vi.resetModules();
  await import('../product.js');
  await settle();
  document.querySelector('[data-view="work"]').click();
  await settle();
});

const count = (title) =>
  [...document.querySelectorAll('.issue-card')]
    .find((card) => card.textContent.includes(title))
    .querySelector('.issue-comments')
    ?.textContent.trim();

test('a card says how much has been said on it, and nothing when nothing has', () => {
  expect(count('Talked about')).toBe('2');
  expect(count('Quiet')).toBeUndefined();
});

test('mentions are picked out, and nothing anyone writes becomes markup', async () => {
  document.querySelector('[data-issue="i1"]').click();
  await settle();

  const text = document.querySelector('.comment-text');
  expect([...text.querySelectorAll('.mention')].map((b) => b.textContent)).toEqual([
    '@Grace Hopper',
    '@grace',
  ]);
  expect(text.querySelector('script')).toBeNull();
  expect(text.textContent).toContain('<script>alert(1)</script>');
});

test('posting a comment raises the count on the card behind the panel', async () => {
  document.querySelector('[data-issue="i1"]').click();
  await settle();
  const box = document.querySelector('#comment-text');
  box.value = 'Done';
  box.dispatchEvent(new Event('input'));
  document.querySelector('#post-comment').click();
  await settle();
  document.querySelector('#close-issue').click();
  await settle();

  expect(count('Talked about')).toBe('3');
});
