// Private device drafts, never credentials. Origin + account + workspace scope
// prevents a shared browser or a project switch from restoring another draft.
import { uid } from './format.js';

const PREFIX = 'arc_journal_draft_v1:';
const MAX_AGE = 7 * 24 * 60 * 60 * 1000;
const MAX_DRAFTS = 24;
const fallback = new Map();
const keyFor = ({ userId, projectId }) =>
  userId && projectId
    ? `${PREFIX}${encodeURIComponent(userId)}:${encodeURIComponent(projectId)}`
    : null;
const validNote = (note) =>
  note &&
  typeof note.text === 'string' &&
  note.text.length <= 12000 &&
  /^\d{4}-\d{2}-\d{2}$/.test(note.day) &&
  Number.isFinite(Date.parse(`${note.day}T00:00:00Z`)) &&
  new Date(`${note.day}T00:00:00Z`).toISOString().slice(0, 10) === note.day &&
  typeof note.shared === 'boolean';
const valid = (draft) =>
  draft &&
  validNote(draft) &&
  typeof draft.revision === 'string' &&
  draft.revision.length <= 200 &&
  Number.isFinite(draft.updatedAt) &&
  draft.updatedAt <= Date.now() + 60000 &&
  (draft.pending !== null || Date.now() - draft.updatedAt < MAX_AGE) &&
  (draft.pending === null || validNote(draft.pending));
const noteOnly = ({ text, day, shared }) => ({ text, day, shared });
const pendingOnly = (pending) =>
  pending
    ? { ...noteOnly(pending), ...(pending.operationId ? { operationId: pending.operationId } : {}) }
    : null;
const readKey = (key) => {
  if (!key) return { draft: null, persistent: false };
  if (fallback.has(key)) {
    const draft = fallback.get(key);
    if (draft && !valid(draft)) fallback.set(key, null);
    return { draft: fallback.get(key), persistent: false };
  }
  try {
    const raw = localStorage.getItem(key);
    const draft = raw && raw.length <= 50000 ? JSON.parse(raw) : null;
    if (raw && !draft) localStorage.removeItem(key);
    if (draft && !valid(draft)) {
      localStorage.removeItem(key);
      return { draft: null, persistent: true };
    }
    return { draft, persistent: true };
  } catch {
    return { draft: null, persistent: false };
  }
};
const keys = () =>
  Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index)).filter((key) =>
    key?.startsWith(PREFIX),
  );

export const readJournalDraft = (scope) => readKey(keyFor(scope));
export const mergeJournalDraft = (scope, draft) => {
  const key = keyFor(scope);
  if (!key || !valid(draft)) return null;
  const current = readKey(key);
  if (current.draft && current.draft.updatedAt >= draft.updatedAt) return current;
  try {
    localStorage.setItem(key, JSON.stringify(draft));
    fallback.delete(key);
    return { draft, persistent: true };
  } catch {
    fallback.set(key, draft);
    return { draft, persistent: false };
  }
};
export const writeJournalDraft = (scope, data) => {
  const key = keyFor(scope);
  const draft = {
    ...noteOnly(data),
    pending: pendingOnly(data.pending),
    revision: uid('draft'),
    updatedAt: Date.now(),
  };
  if (!key || !valid(draft)) return { draft: null, persistent: false };
  try {
    localStorage.setItem(key, JSON.stringify(draft));
    fallback.delete(key);
    const saved = keys()
      .map((item) => [item, readKey(item).draft])
      .filter(([, item]) => item)
      .sort(
        (a, b) => b[1].updatedAt - a[1].updatedAt || (a[0] === key ? -1 : b[0] === key ? 1 : 0),
      );
    for (const [old] of saved.slice(MAX_DRAFTS)) localStorage.removeItem(old);
    return { draft, persistent: true };
  } catch {
    fallback.set(key, draft);
    while (fallback.size > MAX_DRAFTS) fallback.delete(fallback.keys().next().value);
    return { draft, persistent: false };
  }
};

// A late save in another tab must not delete a more recent edit.
export const removeJournalDraft = (scope, revision) => {
  const key = keyFor(scope);
  if (!key) return false;
  if (revision && readKey(key).draft?.revision !== revision) return false;
  try {
    localStorage.removeItem(key);
    fallback.delete(key);
  } catch {
    fallback.set(key, null);
  }
  return true;
};

export const clearAccountDrafts = (userId) => {
  if (!userId) return;
  const prefix = `${PREFIX}${encodeURIComponent(userId)}:`;
  const own = new Set([...fallback.keys()].filter((key) => key.startsWith(prefix)));
  try {
    for (const key of keys()) if (key.startsWith(prefix)) own.add(key);
  } catch {
    // Storage restrictions must not prevent signing out.
  }
  for (const key of own) {
    fallback.set(key, null);
    try {
      localStorage.removeItem(key);
      fallback.delete(key);
    } catch {
      // A tombstone keeps this session from restoring a stale private draft.
    }
  }
};
