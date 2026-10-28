// Unsent discussions belong to one origin, account, workspace and story.
// Pending sends preserve the exact operation id, so a deliberate retry cannot duplicate a comment.
import { uid } from './format.js';

const PREFIX = 'arc_comment_draft_v1:';
const AGE = 7 * 24 * 60 * 60 * 1000;
const LIMIT = 24;
const fallback = new Map();
const keyFor = ({ userId, projectId, issueId }) =>
  userId && projectId && issueId
    ? PREFIX + [userId, projectId, issueId].map(encodeURIComponent).join(':')
    : null;
const valid = (draft) =>
  draft &&
  typeof draft.text === 'string' &&
  draft.text.length <= 4000 &&
  typeof draft.revision === 'string' &&
  draft.revision.length <= 200 &&
  Number.isFinite(draft.updatedAt) &&
  draft.updatedAt <= Date.now() + 60000 &&
  (draft.pending !== null
    ? draft.pending &&
      typeof draft.pending.id === 'string' &&
      draft.pending.id.length <= 200 &&
      typeof draft.pending.text === 'string' &&
      draft.pending.text.trim().length > 0 &&
      draft.pending.text.length <= 4000
    : Date.now() - draft.updatedAt < AGE);
const keys = () =>
  Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)).filter((key) =>
    key?.startsWith(PREFIX),
  );
const read = (key) => {
  if (!key) return { draft: null, persistent: false };
  if (fallback.has(key)) {
    if (fallback.get(key) && !valid(fallback.get(key))) fallback.set(key, null);
    return { draft: fallback.get(key), persistent: false };
  }
  try {
    const raw = localStorage.getItem(key);
    let draft = null;
    try {
      draft = raw && raw.length <= 30000 ? JSON.parse(raw) : null;
    } catch {
      /* Invalid JSON is discarded below. */
    }
    if (raw && !valid(draft)) {
      localStorage.removeItem(key);
      return { draft: null, persistent: true };
    }
    return {
      draft: draft
        ? {
            text: draft.text,
            revision: draft.revision,
            updatedAt: draft.updatedAt,
            pending: draft.pending ? { id: draft.pending.id, text: draft.pending.text } : null,
          }
        : null,
      persistent: true,
    };
  } catch {
    return { draft: null, persistent: false };
  }
};
export const readCommentDraft = (scope) => read(keyFor(scope));
const put = (key, draft) => {
  try {
    const records = keys()
      .map((key) => [key, read(key).draft])
      .filter(([, draft]) => draft);
    if (
      !records.some(([old]) => old === key) &&
      records.length >= LIMIT &&
      records.every(([, draft]) => draft.pending)
    )
      throw new Error('Pending drafts are protected');
    localStorage.setItem(key, JSON.stringify(draft));
    fallback.delete(key);
    const editable = records
      .filter(([old, value]) => old !== key && !value.pending)
      .sort((a, b) => a[1].updatedAt - b[1].updatedAt);
    let size = records.length + (records.some(([old]) => old === key) ? 0 : 1);
    for (const [old] of editable) {
      if (size <= LIMIT) break;
      localStorage.removeItem(old);
      size -= 1;
    }
    return { draft, persistent: true };
  } catch {
    fallback.set(key, draft);
    return { draft, persistent: false };
  }
};
export const mergeCommentDraft = (scope, draft) => {
  const key = keyFor(scope);
  if (!key || !valid(draft)) return null;
  const current = read(key).draft;
  return current && current.updatedAt >= draft.updatedAt ? read(key) : put(key, draft);
};
// Editing in this tab must never erase another tab's unconfirmed request.
export const writeCommentDraft = (scope, text) => {
  const key = keyFor(scope);
  if (!key || typeof text !== 'string' || text.length > 4000) return read(key);
  const current = read(key).draft;
  if (!text && !current?.pending) {
    removeCommentDraft(scope, current?.revision);
    return read(key);
  }
  return put(key, {
    text,
    pending: current?.pending || null,
    revision: uid('comment'),
    updatedAt: Date.now(),
  });
};
// The revision is rechecked after a retry confirmation. No automatic resend.
export const beginCommentPost = (scope, revision) => {
  const key = keyFor(scope);
  const current = read(key).draft;
  if (!current?.text.trim() || current.revision !== revision) return null;
  if (current.pending) return { draft: current, persistent: read(key).persistent };
  return put(key, {
    ...current,
    pending: { id: crypto.randomUUID(), text: current.text },
    revision: uid('comment'),
    updatedAt: Date.now(),
  });
};
export const settleCommentPost = (scope, pending, posted) => {
  const key = keyFor(scope);
  const current = read(key).draft;
  if (current?.pending?.id !== pending.id) return read(key);
  const text = posted && current.text === pending.text ? '' : current.text;
  const result = put(key, {
    text,
    pending: null,
    revision: uid('comment'),
    updatedAt: Date.now(),
  });
  if (!text) {
    removeCommentDraft(scope, result.draft.revision);
    return read(key);
  }
  return result;
};
export const removeCommentDraft = (scope, revision) => {
  const key = keyFor(scope);
  if (!key || (revision && read(key).draft?.revision !== revision)) return false;
  try {
    localStorage.removeItem(key);
    fallback.delete(key);
  } catch {
    fallback.set(key, null);
  }
  return true;
};
export const hasCommentDrafts = (userId, { pendingOnly = false } = {}) => {
  if (!userId) return false;
  const prefix = `${PREFIX}${encodeURIComponent(userId)}:`;
  const own = new Set([...fallback.keys()].filter((key) => key.startsWith(prefix)));
  try {
    for (const key of keys()) if (key.startsWith(prefix)) own.add(key);
  } catch {
    /* tab-only */
  }
  return [...own].some((key) => (pendingOnly ? read(key).draft?.pending : read(key).draft));
};
export const clearAccountCommentDrafts = (userId) => {
  if (!userId) return;
  const prefix = `${PREFIX}${encodeURIComponent(userId)}:`;
  const own = new Set([...fallback.keys()].filter((key) => key.startsWith(prefix)));
  try {
    for (const key of keys()) if (key.startsWith(prefix)) own.add(key);
  } catch {
    /* tab-only */
  }
  for (const key of own) {
    fallback.set(key, null);
    try {
      localStorage.removeItem(key);
      fallback.delete(key);
    } catch {
      /* session tombstone */
    }
  }
};
