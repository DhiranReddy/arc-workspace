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
const isCommentRequest = (path) => String(path).split('?')[0].endsWith('/comments');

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
    const endpoint = url.split('?')[0];
    let body = [];
    if (endpoint.endsWith('/comments') && init?.method === 'POST') {
      const { text } = JSON.parse(init.body);
      body = {
        id: 'c3',
        issue_id: 'i1',
        author_id: 'u1',
        author_name: 'Ada',
        text,
        created_at: '2026-09-25T09:00:00Z',
      };
    } else if (endpoint.endsWith('/comments')) {
      const params = new URL(url, 'http://arc.test').searchParams;
      const limit = Number(params.get('limit') || thread.length);
      const afterId = params.get('after_id');
      const afterIndex = afterId ? thread.findIndex((item) => item.id === afterId) : -1;
      body =
        afterIndex >= 0
          ? thread.slice(afterIndex + 1, afterIndex + 1 + limit)
          : thread.slice(0, limit);
    } else if (init?.method === 'DELETE') body = null;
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

  expect(requests()).toContainEqual(['GET', '/projects/p1/issues/i1/comments?limit=100']);
  const said = [...document.querySelectorAll('.comment')].map(
    (li) => li.querySelector('.comment-text').innerHTML,
  );
  // A line break in a comment stays one.
  expect(said).toEqual(['<p>Which provider version?<br>v1 or v2</p>', '<p>v2.</p>']);
  const drawer = document.querySelector('#issue-drawer');
  document.dispatchEvent(new Event('aas:synced'));
  expect(document.querySelector('#issue-drawer')).toBe(drawer);
});

test('large discussions load more records in stable chronological pages', async () => {
  thread = Array.from({ length: 101 }, (_, index) => ({
    id: `c${index + 1}`,
    issue_id: 'i1',
    author_id: 'u2',
    author_name: 'Grace',
    text: `Comment ${index + 1}`,
    created_at: new Date(Date.parse('2026-09-24T10:00:00Z') + index * 60_000).toISOString(),
  }));
  await open();
  expect(document.querySelectorAll('.comment')).toHaveLength(100);
  expect(document.querySelector('.comment').textContent).toContain('Comment 1');
  expect([...document.querySelectorAll('.comment')].at(-1).textContent).toContain('Comment 100');

  document.querySelector('#discussion-older').click();
  await settle();

  expect(document.querySelectorAll('.comment')).toHaveLength(101);
  expect([...document.querySelectorAll('.comment')].at(-1).textContent).toContain('Comment 101');
  expect(document.querySelector('#discussion-older')).toBeNull();
});

test('posting sends the words, shows them, and clears the box', async () => {
  await open();
  const box = document.querySelector('#comment-text');
  box.value = '  Shipping v2 then.  ';
  box.dispatchEvent(new Event('input'));
  document.querySelector('#post-comment').click();
  await settle();

  const posted = globalThis.fetch.mock.calls.find(([, init]) => init?.method === 'POST');
  expect(JSON.parse(posted[1].body)).toEqual({
    text: 'Shipping v2 then.',
    operation_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
  });
  expect(document.querySelectorAll('.comment')).toHaveLength(3);
  expect(document.querySelector('#comment-text').value).toBe('');
});

test('only your own comments offer Delete, and deleting takes it off the page', async () => {
  await open();

  expect(
    [...document.querySelectorAll('[data-delete-comment]')].map((b) => b.dataset.deleteComment),
  ).toEqual(['c2']);

  document.querySelector('[data-delete-comment="c2"]').click();
  expect(document.querySelector('#confirmation-cancel')).toBe(document.activeElement);
  document.querySelector('#confirmation-cancel').click();
  await settle();
  expect(requests().some(([method]) => method === 'DELETE')).toBe(false);
  document.querySelector('[data-delete-comment="c2"]').click();
  document.querySelector('#confirmation-accept').click();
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

const type = (text) => {
  const box = document.querySelector('#comment-text');
  box.value = text;
  box.dispatchEvent(new Event('input'));
};
const response = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
const success = (text, issueId = 'i1') =>
  response({
    id: 'posted',
    issue_id: issueId,
    author_id: 'u1',
    author_name: 'Ada',
    text,
    created_at: new Date().toISOString(),
  });
const posts = () =>
  requests().filter(([method, path]) => method === 'POST' && path.endsWith('/comments'));

test('closing and reopening recovers a draft; discard is deliberate and does not delete comments', async () => {
  await open();
  type('Unsent decision');
  document.querySelector('#close-issue').click();
  await open();
  expect(document.querySelector('#comment-text').value).toBe('Unsent decision');
  expect(document.querySelector('#comment-device-status').textContent).toContain(
    'syncs while connected',
  );
  document.querySelector('#comment-discard').click();
  document.querySelector('#confirmation-cancel').click();
  await settle();
  expect(document.querySelector('#comment-text').value).toBe('Unsent decision');
  document.querySelector('#comment-discard').click();
  document.querySelector('#confirmation-accept').click();
  await settle();
  expect(document.querySelector('#comment-text').value).toBe('');
  expect(document.querySelectorAll('.comment')).toHaveLength(2);
  expect(posts()).toHaveLength(0);
});

test('keyboard repeat and re-entry cannot double send; success preserves newer typing', async () => {
  await open();
  const fallback = globalThis.fetch.getMockImplementation();
  let finish;
  globalThis.fetch.mockImplementation((url, init) =>
    init?.method === 'POST' && isCommentRequest(url)
      ? new Promise((resolve) => {
          finish = resolve;
        })
      : fallback(url, init),
  );
  type('First');
  document.querySelector('#post-comment').click();
  document
    .querySelector('#comment-text')
    .dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true }));
  document.querySelector('#close-issue').click();
  await open();
  expect(document.querySelector('#post-comment').disabled).toBe(true);
  type('Second thought');
  document
    .querySelector('#comment-text')
    .dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true }));
  expect(posts()).toHaveLength(1);
  finish(success('First'));
  await settle();
  expect(document.querySelector('#comment-text').value).toBe('Second thought');
  expect(document.querySelector('.comment-list').textContent).toContain('First');
  expect(document.querySelector('#post-comment').disabled).toBe(false);
});

test('lost and malformed send results remain visible and never automatically repost', async () => {
  await open();
  const fallback = globalThis.fetch.getMockImplementation();
  globalThis.fetch.mockImplementation((url, init) =>
    init?.method === 'POST' && isCommentRequest(url)
      ? Promise.reject(new TypeError('lost response'))
      : fallback(url, init),
  );
  type('Possibly sent');
  document.querySelector('#post-comment').click();
  await settle();
  expect(document.querySelector('.comment-pending').textContent).toContain('wasn’t confirmed');
  document.querySelector('#close-issue').click();
  await open();
  expect(posts()).toHaveLength(1);
  document.querySelector('#post-comment').click();
  expect(document.querySelector('#confirmation').textContent).toContain(
    'cannot create a duplicate',
  );
  document.querySelector('#confirmation-cancel').click();
  await settle();
  expect(posts()).toHaveLength(1);
  globalThis.fetch.mockImplementation((url, init) =>
    init?.method === 'POST' && isCommentRequest(url)
      ? Promise.resolve(response({}))
      : fallback(url, init),
  );
  document.querySelector('#post-comment').click();
  document.querySelector('#confirmation-accept').click();
  await settle();
  expect(posts()).toHaveLength(2);
  const attempts = globalThis.fetch.mock.calls
    .filter(([url, init]) => init?.method === 'POST' && isCommentRequest(url))
    .map(([, init]) => JSON.parse(init.body));
  expect(attempts[1].operation_id).toBe(attempts[0].operation_id);
  expect(document.querySelector('.comment-pending pre').textContent).toBe('Possibly sent');
  expect(document.querySelector('#comment-text').value).toBe('Possibly sent');
});

test('known validation rejection keeps editable text without an unconfirmed-send warning', async () => {
  await open();
  const fallback = globalThis.fetch.getMockImplementation();
  globalThis.fetch.mockImplementation((url, init) =>
    init?.method === 'POST' && isCommentRequest(url)
      ? Promise.resolve(response({ detail: 'Text too long' }, 422))
      : fallback(url, init),
  );
  type('Rejected draft');
  document.querySelector('#post-comment').click();
  await settle();
  expect(document.querySelector('.comment-pending')).toBeNull();
  expect(document.querySelector('#comment-text').value).toBe('Rejected draft');
});

test('discussion read failure is not an empty thread and deliberate retry preserves typing', async () => {
  const fallback = globalThis.fetch.getMockImplementation();
  globalThis.fetch.mockImplementation((url, init) =>
    isCommentRequest(url)
      ? Promise.resolve(response({ detail: 'Discussion offline' }, 503))
      : fallback(url, init),
  );
  await open();
  expect(document.querySelector('.discussion').textContent).toContain('Discussion offline');
  expect(document.querySelector('.discussion').textContent).not.toContain('Nothing said yet');
  type('Keep my words');
  document
    .querySelector('#comment-text')
    .dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true }));
  expect(posts()).toHaveLength(0);
  globalThis.fetch.mockImplementation(fallback);
  document.querySelector('#discussion-retry').click();
  await settle();
  expect(document.querySelectorAll('.comment')).toHaveLength(2);
  expect(document.querySelector('#comment-text').value).toBe('Keep my words');
});

test('a failed refresh keeps loaded comments and explains why sending is disabled', async () => {
  await open();
  type('Keep this thought');
  globalThis.fetch.mockResolvedValue(response({ detail: 'Refresh unavailable' }, 503));
  document.querySelector('#discussion-retry').click();
  await settle();
  expect(document.querySelectorAll('.comment')).toHaveLength(2);
  expect(document.querySelector('.discussion').textContent).toContain(
    'Showing the last loaded discussion',
  );
  expect(document.querySelector('.discussion').textContent).toContain('Refresh unavailable');
  expect(document.querySelector('#post-comment').disabled).toBe(true);
  expect(document.querySelector('#comment-text').value).toBe('Keep this thought');
});

test('sign-out fences a late send response and clears all account drafts', async () => {
  await open();
  const fallback = globalThis.fetch.getMockImplementation();
  let finish;
  globalThis.fetch.mockImplementation((url, init) =>
    init?.method === 'POST' && isCommentRequest(url)
      ? new Promise((resolve) => {
          finish = resolve;
        })
      : fallback(url, init),
  );
  type('First account');
  document.querySelector('#post-comment').click();
  const { state, clearSession } = await import('../modules/state.js');
  clearSession();
  state.user = { id: 'u2', name: 'Grace' };
  state.token = 'new-token';
  state.project = { id: 'p2', name: 'Other', key: 'OTH' };
  state.openIssue = null;
  document.dispatchEvent(new Event('aas:synced'));
  finish(success('First account'));
  await settle();
  const { hasCommentDrafts } = await import('../modules/comment-drafts.js');
  expect(hasCommentDrafts('u1')).toBe(false);
  expect(state.user.id).toBe('u2');
  expect(state.commentDraft).toBe('');
});

test('a refresh begun before a confirmed send cannot erase the new comment', async () => {
  await open();
  const fallback = globalThis.fetch.getMockImplementation();
  let finishPost, finishRead;
  globalThis.fetch.mockImplementation((url, init) => {
    if (!isCommentRequest(url)) return fallback(url, init);
    return new Promise((resolve) => {
      if (init?.method === 'POST') finishPost = resolve;
      else finishRead = resolve;
    });
  });
  type('Newest comment');
  document.querySelector('#post-comment').click();
  document.querySelector('#discussion-retry').click();
  finishPost(success('Newest comment'));
  await settle();
  finishRead(response(thread));
  await settle();
  expect(document.querySelectorAll('.comment')).toHaveLength(3);
  expect(document.querySelector('.comment-list').textContent).toContain('Newest comment');
});

test('a late send cannot clear another story draft or its summary', async () => {
  await open();
  const fallback = globalThis.fetch.getMockImplementation();
  let finish;
  globalThis.fetch.mockImplementation(async (url, init) => {
    if (init?.method === 'POST' && isCommentRequest(url))
      return new Promise((resolve) => {
        finish = resolve;
      });
    const original = await fallback(url, init);
    if (String(url).endsWith('/sprints/s1/issues')) {
      const items = await original.json();
      return response([...items, { ...items[0], id: 'i2', title: 'Another story' }]);
    }
    return original;
  });
  type('For the first story');
  document.querySelector('#post-comment').click();
  const { state } = await import('../modules/state.js');
  state.issues.push({ ...state.issues[0], id: 'i2', title: 'Another story' });
  state.openIssue = 'i2';
  document.dispatchEvent(new Event('aas:synced'));
  await settle();
  type('For the second story');
  state.threadSummary = {
    issueId: 'i2',
    data: { summary: 'Keep this summary', decisions: [], generated_by: 'rules' },
  };
  finish(success('For the first story'));
  await settle();
  expect(state.openIssue).toBe('i2');
  expect(document.querySelector('#comment-text').value).toBe('For the second story');
  expect(state.threadSummary?.issueId).toBe('i2');
  expect(state.comments.items.some((comment) => comment.text === 'For the first story')).toBe(
    false,
  );
});

test('a late read from an earlier opening cannot replace a newer read of the same story', async () => {
  const fallback = globalThis.fetch.getMockImplementation();
  let finishOld;
  let reads = 0;
  globalThis.fetch.mockImplementation((url, init) => {
    if (isCommentRequest(url) && init?.method !== 'POST' && ++reads === 1)
      return new Promise((resolve) => {
        finishOld = resolve;
      });
    return fallback(url, init);
  });
  await open();
  document.querySelector('#close-issue').click();
  await open();
  finishOld(response([]));
  await settle();
  expect(document.querySelectorAll('.comment')).toHaveLength(2);
});

test('editing a draft while retry confirmation is open cancels the stale send', async () => {
  await open();
  const { beginCommentPost, writeCommentDraft } = await import('../modules/comment-drafts.js');
  const scope = { userId: 'u1', projectId: 'p1', issueId: 'i1' };
  type('Unconfirmed');
  const draft = writeCommentDraft(scope, 'Unconfirmed');
  beginCommentPost(scope, draft.draft.revision);
  document.dispatchEvent(new Event('aas:synced'));
  document.querySelector('#post-comment').click();
  writeCommentDraft(scope, 'Changed in another tab');
  document.querySelector('#confirmation-accept').click();
  await settle();
  expect(posts()).toHaveLength(0);
  expect(document.querySelector('#comment-text').value).toBe('Changed in another tab');
  expect(document.querySelector('.comment-pending pre').textContent).toBe('Unconfirmed');
});

test('a failed discussion summary remains visible and can be retried', async () => {
  await open();
  type('Preserve this comment draft');
  thread = [
    ...thread,
    {
      id: 'c3',
      issue_id: 'i1',
      author_id: 'u2',
      author_name: 'Grace',
      text: 'I can verify that change.',
      created_at: '2026-09-24T12:00:00Z',
    },
  ];
  document.querySelector('#discussion-retry').click();
  await settle();

  const fallback = globalThis.fetch.getMockImplementation();
  let summaries = 0;
  globalThis.fetch.mockImplementation(async (url, init) => {
    if (String(url).endsWith('/comments/summary')) {
      summaries += 1;
      return summaries === 1
        ? response({ detail: 'Summary service unavailable' }, 503)
        : response({
            summary: 'The provider version was confirmed and will be verified.',
            decisions: ['Use provider v2.'],
            generated_by: 'rules',
          });
    }
    return fallback(url, init);
  });

  document.querySelector('#catch-up').click();
  await settle();
  const error = document.querySelector('.thread-summary[role="alert"]');
  expect(error.textContent).toContain('Summary service unavailable');
  expect(error.querySelector('#catch-up').textContent).toContain('Retry summary');
  expect(document.querySelectorAll('.comment')).toHaveLength(3);
  expect(document.querySelector('#comment-text').value).toBe('Preserve this comment draft');

  error.querySelector('#catch-up').click();
  await settle();
  expect(document.querySelector('.thread-summary').textContent).toContain(
    'The provider version was confirmed',
  );
  expect(document.querySelector('#comment-text').value).toBe('Preserve this comment draft');
  expect(summaries).toBe(2);
});
