import { beforeEach, expect, test, vi } from 'vitest';

let drafts;
const scope = { userId: 'u1', projectId: 'p1' };
const note = { text: 'A private reflection', day: '2026-09-15', shared: false, pending: null };
beforeEach(async () => {
  localStorage.clear();
  vi.resetModules();
  drafts = await import('../modules/drafts.js');
});

test('a reload restores text, date, privacy and an unconfirmed save, without any token', async () => {
  const pending = { text: 'Previous entry', day: '2026-09-14', shared: true };
  drafts.writeJournalDraft(scope, { ...note, pending, token: 'never-store-this' });
  vi.resetModules();
  drafts = await import('../modules/drafts.js');
  expect(drafts.readJournalDraft(scope)).toMatchObject({
    persistent: true,
    draft: { ...note, pending },
  });
  expect(localStorage.getItem(localStorage.key(0))).not.toContain('never-store-this');
});

test('account and workspace identities are isolated, including separator-like IDs', () => {
  drafts.writeJournalDraft({ userId: 'a:b', projectId: 'c' }, note);
  expect(drafts.readJournalDraft({ userId: 'a', projectId: 'b:c' }).draft).toBeNull();
  drafts.writeJournalDraft(scope, note);
  expect(drafts.readJournalDraft({ ...scope, userId: 'u2' }).draft).toBeNull();
  expect(drafts.readJournalDraft({ ...scope, projectId: 'p2' }).draft).toBeNull();
  expect(drafts.readJournalDraft({}).draft).toBeNull();
});

test('sign-out removes only that account’s drafts, across its workspaces', () => {
  localStorage.setItem('unrelated', 'keep');
  drafts.writeJournalDraft(scope, note);
  drafts.writeJournalDraft({ ...scope, projectId: 'p2' }, note);
  drafts.writeJournalDraft({ ...scope, userId: 'u2' }, note);
  drafts.clearAccountDrafts('u1');
  expect(drafts.readJournalDraft(scope).draft).toBeNull();
  expect(drafts.readJournalDraft({ ...scope, projectId: 'p2' }).draft).toBeNull();
  expect(drafts.readJournalDraft({ ...scope, userId: 'u2' }).draft.text).toBe(note.text);
  expect(localStorage.getItem('unrelated')).toBe('keep');
});

test('a late completion cannot remove a newer tab’s draft', () => {
  const first = drafts.writeJournalDraft(scope, note).draft;
  const second = drafts.writeJournalDraft(scope, { ...note, text: 'Newer edit' }).draft;
  expect(drafts.removeJournalDraft(scope, first.revision)).toBe(false);
  expect(drafts.readJournalDraft(scope).draft.text).toBe('Newer edit');
  expect(drafts.removeJournalDraft(scope, second.revision)).toBe(true);
});

test('a newer remote draft merges without replacing newer local writing', () => {
  const local = drafts.writeJournalDraft(scope, note).draft;
  const remote = {
    ...local,
    text: 'Written elsewhere',
    revision: 'remote',
    updatedAt: local.updatedAt + 1,
  };
  expect(drafts.mergeJournalDraft(scope, remote).draft.text).toBe('Written elsewhere');
  expect(
    drafts.mergeJournalDraft(scope, { ...remote, text: 'Old', updatedAt: local.updatedAt }).draft
      .text,
  ).toBe('Written elsewhere');
});

test('unconfirmed saves do not silently expire', () => {
  vi.useFakeTimers();
  const pending = { text: 'Possibly saved', day: note.day, shared: true };
  drafts.writeJournalDraft(scope, { ...note, pending });
  vi.advanceTimersByTime(8 * 86400000);
  expect(drafts.readJournalDraft(scope).draft.pending).toEqual(pending);
  vi.useRealTimers();
});

test('expired, malformed, oversized and impossible-date drafts do not restore', () => {
  drafts.writeJournalDraft(scope, note);
  const key = localStorage.key(0);
  const original = JSON.parse(localStorage.getItem(key));
  for (const raw of [
    '{broken',
    JSON.stringify({ ...original, updatedAt: Date.now() - 8 * 86400000 }),
    JSON.stringify({ ...original, updatedAt: Date.now() + 86400000 }),
    JSON.stringify({ ...original, day: '2026-02-30' }),
    JSON.stringify({ ...original, shared: 'false' }),
    JSON.stringify({ ...original, text: 'a'.repeat(12001) }),
    JSON.stringify({ ...original, pending: { text: 'Bad' } }),
    'a'.repeat(50001),
  ]) {
    localStorage.setItem(key, raw);
    expect(drafts.readJournalDraft(scope).draft).toBeNull();
  }
});

test('device retention is bounded and sweeps expired drafts', () => {
  for (let i = 0; i < 30; i++) drafts.writeJournalDraft({ ...scope, projectId: `p${i}` }, note);
  expect(localStorage.length).toBe(24);
  const key = localStorage.key(0);
  const old = JSON.parse(localStorage.getItem(key));
  localStorage.setItem(key, JSON.stringify({ ...old, updatedAt: 1 }));
  drafts.writeJournalDraft({ ...scope, projectId: 'fresh' }, note);
  expect(localStorage.getItem(key)).toBeNull();
  expect(localStorage.length).toBe(24);
});

test('blocked storage keeps an honest tab-only fallback and sign-out can still clear it', () => {
  vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
    throw new Error('quota');
  });
  vi.spyOn(localStorage, 'getItem').mockImplementation(() => {
    throw new Error('blocked');
  });
  vi.spyOn(localStorage, 'removeItem').mockImplementation(() => {
    throw new Error('blocked');
  });
  expect(drafts.writeJournalDraft(scope, note).persistent).toBe(false);
  expect(drafts.readJournalDraft(scope)).toMatchObject({ draft: note, persistent: false });
  drafts.clearAccountDrafts('u1');
  expect(drafts.readJournalDraft(scope).draft).toBeNull();
});
