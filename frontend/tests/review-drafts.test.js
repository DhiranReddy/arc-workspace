import { beforeEach, expect, test, vi } from 'vitest';

let drafts;
const scope = { userId: 'u1', projectId: 'p1' };
const parts = [
  { title: 'Authorize', description: 'Once', story_points: 2, acceptance: ['Safe'] },
  { title: 'Capture', description: '', story_points: 1, acceptance: [] },
];
const split = {
  kind: 'split',
  entityId: 'i1',
  title: 'Payments',
  version: 1,
  parts,
  keepOriginal: false,
  request: null,
};
const triage = {
  kind: 'triage',
  entityId: 't1',
  title: 'Refunds',
  source: 'github',
  url: 'https://example.com/report',
  version: 1,
  request: null,
  fields: {
    title: 'Edited refund',
    description: 'My scope',
    story_points: '3',
    issue_type: 'bug',
    acceptance: 'Safe\nAudit',
  },
};
const request = () => ({
  operation_id: crypto.randomUUID(),
  expected_version: 1,
  keep_original: false,
  parts: structuredClone(parts),
});
beforeEach(async () => {
  localStorage.clear();
  vi.resetModules();
  drafts = await import('../modules/review-drafts.js');
});

test('both kinds survive reload, preserving the exact operation body and review edits', async () => {
  const body = request();
  drafts.saveReviewDraft(scope, { ...split, request: body });
  drafts.saveReviewDraft(scope, triage);
  vi.resetModules();
  drafts = await import('../modules/review-drafts.js');
  expect(drafts.getReviewDraft(scope, 'split', 'i1').record.request).toEqual(body);
  expect(drafts.getReviewDraft(scope, 'triage', 't1').record.fields).toEqual(triage.fields);
  expect(drafts.listReviewDrafts(scope)).toHaveLength(2);
});

test('newer server drafts merge across devices without overwriting newer local work', () => {
  const local = drafts.saveReviewDraft(scope, triage).record;
  const remote = {
    ...local,
    revision: 'remote-newer',
    updatedAt: local.updatedAt + 1,
    fields: { ...local.fields, title: 'Edited elsewhere' },
  };
  expect(drafts.mergeReviewDraft(scope, remote).record.fields.title).toBe('Edited elsewhere');
  expect(
    drafts.mergeReviewDraft(scope, {
      ...remote,
      revision: 'remote-older',
      updatedAt: local.updatedAt,
    }).record.revision,
  ).toBe('remote-newer');
});

test('origin storage is scoped further by account, project, kind and escaped entity identity', () => {
  drafts.saveReviewDraft(scope, split);
  expect(drafts.listReviewDrafts({ ...scope, userId: 'u2' })).toEqual([]);
  expect(drafts.listReviewDrafts({ ...scope, projectId: 'p2' })).toEqual([]);
  expect(drafts.getReviewDraft(scope, 'triage', 'i1')).toBeNull();
  drafts.saveReviewDraft({ userId: 'a:b', projectId: 'c' }, split);
  expect(drafts.listReviewDrafts({ userId: 'a', projectId: 'b:c' })).toEqual([]);
});

test('pending bodies cannot be replaced, edited, or rebased by a different tab', () => {
  const body = request();
  const first = drafts.saveReviewDraft(scope, { ...split, request: body }).record;
  for (const data of [
    split,
    { ...split, request: request() },
    { ...split, request: { ...body, expected_version: 2 } },
  ])
    expect(drafts.saveReviewDraft(scope, data).blocked).toBe(true);
  expect(drafts.getReviewDraft(scope, 'split', 'i1').record.request).toEqual(body);
  const newer = drafts.saveReviewDraft(scope, { ...split, request: body }).record;
  expect(drafts.removeReviewDraft(scope, first)).toBe(false);
  expect(drafts.removeReviewDraft(scope, newer)).toBe(true);
});

test('only a matching settled operation unlocks the editable draft after known rejection', () => {
  const body = request();
  drafts.saveReviewDraft(scope, { ...split, request: body });
  expect(drafts.saveReviewDraft(scope, split, { settledOperation: 'wrong' }).blocked).toBe(true);
  expect(
    drafts.saveReviewDraft(scope, split, { settledOperation: body.operation_id }).record.request,
  ).toBeNull();
});

test('editable drafts expire, but unconfirmed operations never silently expire or get evicted', () => {
  drafts.saveReviewDraft(scope, { ...split, request: request() });
  drafts.saveReviewDraft(scope, triage);
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    const record = JSON.parse(localStorage.getItem(key));
    localStorage.setItem(key, JSON.stringify({ ...record, updatedAt: 1 }));
  }
  expect(drafts.listReviewDrafts(scope)).toHaveLength(1);
  expect(drafts.listReviewDrafts(scope)[0].record.request).not.toBeNull();
  for (let i = 0; i < 30; i++) drafts.saveReviewDraft(scope, { ...triage, entityId: `t${i}` });
  expect(localStorage.length).toBe(24);
  expect(drafts.getReviewDraft(scope, 'split', 'i1').record.request).not.toBeNull();
});

test('invalid records, unsafe URLs and credential-shaped payloads cannot enter recovery', () => {
  drafts.saveReviewDraft(scope, { ...triage, url: 'javascript:alert(1)', token: 'never persist' });
  expect(drafts.getReviewDraft(scope, 'triage', 't1').record.url).toBe('');
  expect(localStorage.getItem(localStorage.key(0))).not.toContain('never persist');
  const key = localStorage.key(0);
  for (const raw of [
    '{bad',
    'a'.repeat(100001),
    JSON.stringify({
      ...triage,
      updatedAt: Date.now(),
      revision: 'r',
      error: '',
      request: { ...request(), token: 'no' },
    }),
  ]) {
    localStorage.setItem(key, raw);
    expect(drafts.listReviewDrafts(scope)).toEqual([]);
  }
  expect(
    drafts.saveReviewDraft(scope, { ...split, request: { ...request(), token: 'no' } }).record,
  ).toBeNull();
  expect(
    drafts.saveReviewDraft(scope, {
      ...split,
      request: { ...request(), parts: [{ ...parts[0], password: 'no' }] },
    }).record,
  ).toBeNull();
});

test('blocked storage supports tab-only recovery and account clearing leaves other data alone', () => {
  localStorage.setItem('unrelated', 'keep');
  drafts.saveReviewDraft({ ...scope, userId: 'u2' }, triage);
  vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
    throw new Error('quota');
  });
  vi.spyOn(localStorage, 'removeItem').mockImplementation(() => {
    throw new Error('blocked');
  });
  const saved = drafts.saveReviewDraft(scope, { ...split, request: request() });
  expect(saved.persistent).toBe(false);
  expect(drafts.listReviewDrafts(scope)).toHaveLength(1);
  drafts.clearAccountReviewDrafts('u1');
  expect(drafts.listReviewDrafts(scope)).toEqual([]);
  expect(drafts.listReviewDrafts({ ...scope, userId: 'u2' })).toHaveLength(1);
  expect(localStorage.getItem('unrelated')).toBe('keep');
});

test('a failed new write cannot evict an older editable review to make room', () => {
  for (let i = 0; i < 24; i++) drafts.saveReviewDraft(scope, { ...triage, entityId: `t${i}` });
  const before = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i));
  vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
    throw new Error('quota');
  });
  expect(drafts.saveReviewDraft(scope, { ...triage, entityId: 'new' }).persistent).toBe(false);
  expect(Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i))).toEqual(
    before,
  );
});
