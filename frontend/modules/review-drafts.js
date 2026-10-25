import { uid } from './format.js';

const PREFIX = 'arc_review_draft_v1:';
const AGE = 7 * 86400000;
const LIMIT = 24;
const memory = new Map();
const text = (value, max) => typeof value === 'string' && value.length <= max;
const version = (value) => value === null || (Number.isInteger(value) && value >= 1);
const parts = (value) =>
  Array.isArray(value) &&
  value.length >= 1 &&
  value.length <= 5 &&
  value.every(
    (part) =>
      part &&
      Object.keys(part).every((key) =>
        ['title', 'description', 'story_points', 'acceptance'].includes(key),
      ) &&
      text(part.title, 200) &&
      text(part.description, 4000) &&
      Number.isFinite(part.story_points) &&
      Math.abs(part.story_points) <= 10000 &&
      Array.isArray(part.acceptance) &&
      part.acceptance.length <= 30 &&
      part.acceptance.every((line) => text(line, 200)),
  );
const fields = (value) =>
  value &&
  text(value.title, 200) &&
  text(value.description, 4000) &&
  text(value.acceptance, 12000) &&
  text(value.story_points, 30) &&
  ['story', 'task', 'feature', 'bug'].includes(value.issue_type);
const safeUrl = (value) => {
  try {
    const url = new URL(value);
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password
      ? url.href
      : '';
  } catch {
    return '';
  }
};
export const reviewSourceUrl = safeUrl;
const onlyParts = (value) =>
  value.map((part) => ({
    title: part.title,
    description: part.description || '',
    story_points: part.story_points,
    acceptance: part.acceptance || [],
  }));
const onlyFields = (value) => ({
  title: value.title,
  description: value.description,
  story_points: String(value.story_points),
  issue_type: value.issue_type,
  acceptance: value.acceptance,
});
const requestValid = (request, kind) => {
  if (request === null) return true;
  if (
    !request ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(request.operation_id) ||
    !version(request.expected_version ?? null)
  )
    return false;
  const allowed =
    kind === 'split'
      ? ['operation_id', 'expected_version', 'parts', 'keep_original']
      : [
          'operation_id',
          'expected_version',
          'title',
          'description',
          'story_points',
          'issue_type',
          'acceptance',
        ];
  if (Object.keys(request).some((key) => !allowed.includes(key))) return false;
  if (kind === 'split') return parts(request.parts) && typeof request.keep_original === 'boolean';
  return (
    Number.isFinite(request.story_points) &&
    Math.abs(request.story_points) <= 10000 &&
    fields({
      ...request,
      story_points: String(request.story_points),
      acceptance: Array.isArray(request.acceptance) ? request.acceptance.join('\n') : null,
    }) &&
    Array.isArray(request.acceptance) &&
    request.acceptance.length <= 30 &&
    request.acceptance.every((line) => text(line, 200))
  );
};
const valid = (record) =>
  record &&
  ['split', 'triage'].includes(record.kind) &&
  text(record.entityId, 200) &&
  record.entityId.length > 0 &&
  text(record.title, 200) &&
  version(record.version) &&
  text(record.revision, 200) &&
  text(record.error, 1000) &&
  Number.isFinite(record.updatedAt) &&
  record.updatedAt <= Date.now() + 60000 &&
  // Pending receipts must not expire silently, even when the editable draft ages out.
  (record.request || Date.now() - record.updatedAt < AGE) &&
  requestValid(record.request, record.kind) &&
  (record.kind === 'split'
    ? parts(record.parts) && typeof record.keepOriginal === 'boolean'
    : fields(record.fields) &&
      ['github', 'sentry'].includes(record.source) &&
      text(record.url, 2000) &&
      (record.url === '' || safeUrl(record.url) === record.url));
const scopePrefix = ({ userId, projectId }) =>
  userId && projectId
    ? `${PREFIX}${encodeURIComponent(userId)}:${encodeURIComponent(projectId)}:`
    : null;
const keyFor = (scope, kind, entityId) => {
  const prefix = scopePrefix(scope);
  return prefix ? `${prefix}${kind}:${encodeURIComponent(entityId)}` : null;
};
const storedKeys = () =>
  Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)).filter((key) =>
    key?.startsWith(PREFIX),
  );
const read = (key) => {
  if (!key) return null;
  if (memory.has(key)) {
    const value = memory.get(key);
    return value && valid(value.record) ? value : null;
  }
  try {
    const raw = localStorage.getItem(key);
    let record;
    try {
      record = raw && raw.length <= 100000 ? JSON.parse(raw) : null;
    } catch {
      record = null;
    }
    if (!record || !valid(record)) {
      if (raw) localStorage.removeItem(key);
      return null;
    }
    return { record, persistent: true };
  } catch {
    return null;
  }
};
export const listReviewDrafts = (scope) => {
  const prefix = scopePrefix(scope);
  if (!prefix) return [];
  const keys = new Set(memory.keys());
  try {
    for (const key of storedKeys()) keys.add(key);
  } catch {
    /* Tab-only recovery. */
  }
  return [...keys]
    .filter((key) => key.startsWith(prefix))
    .map(read)
    .filter(Boolean)
    .sort((a, b) => b.record.updatedAt - a.record.updatedAt);
};
export const getReviewDraft = (scope, kind, entityId) => read(keyFor(scope, kind, entityId));
export const mergeReviewDraft = (scope, record) => {
  const key = keyFor(scope, record?.kind, record?.entityId);
  if (!key || !valid(record)) return null;
  const current = read(key);
  if (current && current.record.updatedAt >= record.updatedAt) return current;
  try {
    localStorage.setItem(key, JSON.stringify(record));
    memory.delete(key);
    return { record, persistent: true };
  } catch {
    const result = { record, persistent: false };
    memory.set(key, result);
    return result;
  }
};
export const saveReviewDraft = (scope, data, { settledOperation } = {}) => {
  const key = keyFor(scope, data.kind, data.entityId);
  const previous = read(key)?.record;
  if (
    previous?.request &&
    settledOperation !== previous.request.operation_id &&
    JSON.stringify(previous.request) !== JSON.stringify(data.request || null)
  )
    return { record: null, persistent: false, blocked: true };
  const record = {
    kind: data.kind,
    entityId: data.entityId,
    title: String(data.title || '').slice(0, 200),
    version: data.version ?? null,
    revision: uid('review'),
    updatedAt: Date.now(),
    error: String(data.error || '').slice(0, 1000),
    // JSON-copy the exact wire body: do not trim/rebase an unconfirmed operation.
    request: data.request ? JSON.parse(JSON.stringify(data.request)) : null,
    ...(data.kind === 'split'
      ? { parts: onlyParts(data.parts), keepOriginal: Boolean(data.keepOriginal) }
      : { fields: onlyFields(data.fields), source: data.source, url: safeUrl(data.url) }),
  };
  if (!key || !valid(record)) return { record: null, persistent: false };
  try {
    const saved = storedKeys()
      .filter((item) => item !== key)
      .map((item) => [item, read(item)])
      .filter(([, item]) => item)
      .sort((a, b) => a[1].record.updatedAt - b[1].record.updatedAt);
    if (saved.length >= LIMIT && saved.every(([, item]) => item.record.request))
      throw new Error('Pending reviews occupy device storage');
    // Do not evict someone's draft to make room for a write that may fail.
    localStorage.setItem(key, JSON.stringify(record));
    memory.delete(key);
    while (saved.length >= LIMIT) {
      const index = saved.findIndex(([, item]) => !item.record.request);
      if (index < 0) throw new Error('Pending reviews occupy device storage');
      localStorage.removeItem(saved[index][0]);
      saved.splice(index, 1);
    }
    return { record, persistent: true };
  } catch {
    const result = { record, persistent: false };
    memory.set(key, result);
    return result;
  }
};
export const removeReviewDraft = (scope, record) => {
  const key = keyFor(scope, record.kind, record.entityId);
  if (!key || read(key)?.record.revision !== record.revision) return false;
  try {
    localStorage.removeItem(key);
    memory.delete(key);
  } catch {
    memory.set(key, null);
  }
  return true;
};
export const clearAccountReviewDrafts = (userId) => {
  if (!userId) return;
  const prefix = `${PREFIX}${encodeURIComponent(userId)}:`;
  const keys = new Set(memory.keys());
  try {
    for (const key of storedKeys()) keys.add(key);
  } catch {
    /* Sign-out must still complete. */
  }
  for (const key of keys) {
    if (!key.startsWith(prefix)) continue;
    memory.set(key, null);
    try {
      localStorage.removeItem(key);
      memory.delete(key);
    } catch {
      /* Keep tombstone. */
    }
  }
};
