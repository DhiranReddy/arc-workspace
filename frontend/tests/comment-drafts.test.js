import { beforeEach, expect, test, vi } from 'vitest';
import {
  beginCommentPost,
  clearAccountCommentDrafts,
  hasCommentDrafts,
  mergeCommentDraft,
  readCommentDraft,
  removeCommentDraft,
  settleCommentPost,
  writeCommentDraft,
} from '../modules/comment-drafts.js';

const scope = { userId: 'u1', projectId: 'p1', issueId: 'i1' };
beforeEach(() => {
  localStorage.clear();
  vi.useRealTimers();
});

test('drafts are story/workspace/account scoped and survive module reload', async () => {
  writeCommentDraft(scope, 'A private draft');
  vi.resetModules();
  const fresh = await import('../modules/comment-drafts.js');
  expect(fresh.readCommentDraft(scope)).toMatchObject({
    persistent: true,
    draft: { text: 'A private draft' },
  });
  for (const field of ['userId', 'projectId', 'issueId'])
    expect(readCommentDraft({ ...scope, [field]: 'different' }).draft).toBeNull();
  expect(hasCommentDrafts('u1')).toBe(true);
  expect(hasCommentDrafts('u2')).toBe(false);
});

test('a newer remote draft merges without replacing newer local typing', () => {
  const local = writeCommentDraft(scope, 'Local').draft;
  const remote = { ...local, text: 'Remote', revision: 'remote', updatedAt: local.updatedAt + 1 };
  expect(mergeCommentDraft(scope, remote).draft.text).toBe('Remote');
  expect(
    mergeCommentDraft(scope, { ...remote, text: 'Older', updatedAt: local.updatedAt }).draft.text,
  ).toBe('Remote');
});

test('settling a send preserves edits made while in flight and refuses stale attempts', () => {
  const first = writeCommentDraft(scope, '  Sent text  ');
  const begun = beginCommentPost(scope, first.draft.revision);
  writeCommentDraft(scope, 'A newer thought');
  expect(readCommentDraft(scope).draft.pending).toEqual(begun.draft.pending);
  const retry = beginCommentPost(scope, readCommentDraft(scope).draft.revision);
  expect(retry.draft.pending).toEqual(begun.draft.pending);
  settleCommentPost(scope, { id: 'old', text: 'ignored' }, true);
  expect(readCommentDraft(scope).draft.pending).not.toBeNull();
  settleCommentPost(scope, begun.draft.pending, true);
  expect(readCommentDraft(scope).draft).toMatchObject({ text: 'A newer thought', pending: null });
  const draft = readCommentDraft(scope).draft;
  const again = beginCommentPost(scope, draft.revision);
  settleCommentPost(scope, again.draft.pending, true);
  expect(readCommentDraft(scope).draft).toBeNull();
});

test('known rejection unlocks without clearing text, and late discard cannot erase newer edits', () => {
  const first = writeCommentDraft(scope, 'Keep me');
  const begun = beginCommentPost(scope, first.draft.revision);
  settleCommentPost(scope, begun.draft.pending, false);
  expect(readCommentDraft(scope).draft).toMatchObject({ text: 'Keep me', pending: null });
  writeCommentDraft(scope, 'Newer');
  expect(removeCommentDraft(scope, first.draft.revision)).toBe(false);
  expect(beginCommentPost(scope, first.draft.revision)).toBeNull();
});

test('editable drafts expire, unconfirmed sends remain and are never evicted for room', () => {
  vi.useFakeTimers();
  const start = Date.now();
  writeCommentDraft(scope, 'Editable');
  const pendingScope = { ...scope, issueId: 'pending' };
  const saved = writeCommentDraft(pendingScope, 'Possibly sent');
  beginCommentPost(pendingScope, saved.draft.revision);
  vi.setSystemTime(start + 8 * 24 * 60 * 60 * 1000);
  expect(readCommentDraft(scope).draft).toBeNull();
  expect(readCommentDraft(pendingScope).draft.pending.text).toBe('Possibly sent');
  for (let i = 0; i < 30; i++) writeCommentDraft({ ...scope, issueId: `room-${i}` }, 'Draft');
  expect(localStorage.length).toBe(24);
  expect(readCommentDraft(pendingScope).draft.pending).not.toBeNull();
});

test('malformed and oversized drafts are not restored; unavailable storage is honest', () => {
  const key = 'arc_comment_draft_v1:u1:p1:i1';
  localStorage.setItem(key, '{not json');
  expect(readCommentDraft(scope).draft).toBeNull();
  expect(writeCommentDraft(scope, 'x'.repeat(4001)).draft).toBeNull();
  vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
    throw new Error('quota');
  });
  const fallbackScope = { ...scope, issueId: 'quota' };
  expect(writeCommentDraft(fallbackScope, 'Tab only').persistent).toBe(false);
  expect(readCommentDraft(fallbackScope).draft.text).toBe('Tab only');
  clearAccountCommentDrafts('u1');
  expect(readCommentDraft(fallbackScope).draft).toBeNull();
});

test('sign-out purges only this account across workspaces and stories', () => {
  writeCommentDraft(scope, 'One');
  writeCommentDraft({ ...scope, projectId: 'p2' }, 'Two');
  writeCommentDraft({ ...scope, userId: 'u2' }, 'Someone else');
  clearAccountCommentDrafts('u1');
  expect(hasCommentDrafts('u1')).toBe(false);
  expect(readCommentDraft({ ...scope, userId: 'u2' }).draft.text).toBe('Someone else');
});
