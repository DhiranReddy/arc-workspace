/**
 * Discussion on a story, in its side panel.
 *
 * Read when the story opens, not with the workspace: every story's comments on
 * every re-read would put back the cost the sync has just shed.
 */
import { beforeEach, expect, test, vi } from 'vitest';

const settle = async () => {
  for (let turn = 0; turn < 8; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

let thread;
const requests = () =>
  globalThis.fetch.mock.calls.map(([path, init]) => [init?.method || 'GET', String(path)]);

beforeEach(async () => {
  localStorage.clear();
  document.body.innerHTML = '';
  thread = [
    {
      id: 'c1',
      issue_id: 'i1',
      author_id: 'u2',
      author_name: 'Grace',
      text: 'Which provider version?\nv1 or v2',
      created_at: '2026-09-24T10:00:00Z',
    },
    {
      id: 'c2',
      issue_id: 'i1',
      author_id: 'u1',
      author_name: 'Ada',
      text: 'v2.',
      created_at: '2026-09-24T11:00:00Z',
    },
  ];
  localStorage.setItem('aas_user', JSON.stringify({ id: 'u1', name: 'Ada' }));
  localStorage.setItem('aas_token', 'token');
  localStorage.setItem('aas_project', JSON.stringify({ id: 'p1', name: 'Atlas', key: 'ATL' }));
  const story = {
    id: 'i1',
    sprint_id: 's1',
    title: 'Refund webhooks',
    description: '',
    issue_type: 'story',
    story_points: 5,
    status: 'todo',
    assignee_id: 'u1',
    version: 1,
  };
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (path, init) => {
    const url = String(path);
    let body = [];
    if (url.endsWith('/comments') && init?.method === 'POST') {
      const { text } = JSON.parse(init.body);
      body = {
        id: 'c3',
        issue_id: 'i1',
        author_id: 'u1',
        author_name: 'Ada',
        text,
        created_at: '2026-09-25T09:00:00Z',
      };
    } else if (url.endsWith('/comments')) body = thread;
    else if (init?.method === 'DELETE') body = null;
    else if (url.endsWith('/issues')) body = [story];
    else if (url.endsWith('/sprints')) {
      body = [
        {
          id: 's1',
          project_id: 'p1',
          name: 'S6',
          goal: '',
          start_date: '2020-01-01',
          end_date: '2099-12-31',
          committed_story_points: 20,
          closed_at: null,
        },
      ];
    } else if (url.endsWith('/members')) {
      body = [{ id: 'u1', name: 'Ada', capacity_hours_per_day: 8 }];
    } else if (/summary|narrative|standup|history/.test(url)) body = null;
    return { ok: true, status: init?.method === 'DELETE' ? 204 : 200, json: async () => body };
  });
  vi.resetModules();
  await import('../product.js');
  await settle();
  document.querySelector('[data-view="work"]').click();
  await settle();
});

const open = async () => {
  document.querySelector('.issue-card').click();
  await settle();
};

test('the workspace sync never reads comments; opening a story does', async () => {
  expect(requests().some(([, path]) => path.includes('/comments'))).toBe(false);

  await open();

  expect(requests()).toContainEqual(['GET', '/projects/p1/issues/i1/comments']);
  const said = [...document.querySelectorAll('.comment')].map(
    (li) => li.querySelector('.comment-text').innerHTML,
  );
  // A line break in a comment stays one.
  expect(said).toEqual(['<p>Which provider version?<br>v1 or v2</p>', '<p>v2.</p>']);
});

test('posting sends the words, shows them, and clears the box', async () => {
  await open();
  const box = document.querySelector('#comment-text');
  box.value = '  Shipping v2 then.  ';
  box.dispatchEvent(new Event('input'));
  document.querySelector('#post-comment').click();
  await settle();

  const posted = globalThis.fetch.mock.calls.find(([, init]) => init?.method === 'POST');
  expect(JSON.parse(posted[1].body)).toEqual({ text: 'Shipping v2 then.' });
  expect(document.querySelectorAll('.comment')).toHaveLength(3);
  expect(document.querySelector('#comment-text').value).toBe('');
});

test('only your own comments offer Delete, and deleting takes it off the page', async () => {
  await open();

  expect(
    [...document.querySelectorAll('[data-delete-comment]')].map((b) => b.dataset.deleteComment),
  ).toEqual(['c2']);

  document.querySelector('[data-delete-comment="c2"]').click();
  await settle();

  expect(requests()).toContainEqual(['DELETE', '/projects/p1/issues/i1/comments/c2']);
  expect(document.querySelectorAll('.comment')).toHaveLength(1);
});

test('a half-written comment survives the page being repainted underneath it', async () => {
  await open();
  const box = document.querySelector('#comment-text');
  box.value = 'Still thinking about';
  box.dispatchEvent(new Event('input'));

  document.dispatchEvent(new CustomEvent('aas:synced'));
  await settle();

  expect(document.querySelector('#comment-text').value).toBe('Still thinking about');
});

test('a blank comment is never sent', async () => {
  await open();
  document.querySelector('#post-comment').click();
  await settle();

  expect(requests().some(([method]) => method === 'POST')).toBe(false);
});
