import { apiUrl } from './api-origin.js';

export const REQUEST_TIMEOUT_MS = 90_000;
export const SYNC_TIMEOUT_MS = 15_000;

const retryAfterSeconds = (response) => {
  const value = response.headers?.get?.('Retry-After')?.trim();
  if (!value) return undefined;
  if (/^\d+$/.test(value)) {
    const seconds = Number(value);
    return Number.isSafeInteger(seconds) ? seconds : undefined;
  }
  if (!/^[A-Za-z]{3}, /.test(value)) return undefined;
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, Math.ceil((date - Date.now()) / 1000)) : undefined;
};

// Keep the deadline active until the body is read, not just until headers arrive.
// No request is automatically replayed: aborting cannot undo a server-side write.
export const requestJson = async (path, options = {}) => {
  const { timeoutMs = REQUEST_TIMEOUT_MS, signal, ...fetchOptions } = options;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0)
    throw new TypeError('Request timeout must be a positive number.');
  const mutation = !['GET', 'HEAD', 'OPTIONS'].includes((options.method || 'GET').toUpperCase());
  const controller = new AbortController();
  let timedOut = false;
  let requestId;
  const interrupted = () =>
    Object.assign(
      new Error(
        timedOut
          ? mutation
            ? 'The request timed out. The change may have been saved. Refresh to check before trying again.'
            : 'The request timed out. Try refreshing when your connection is available.'
          : mutation
            ? 'The request was cancelled. The change may have been saved. Refresh to check.'
            : 'The request was cancelled.',
      ),
      {
        name: timedOut ? 'TimeoutError' : 'AbortError',
        timedOut,
        cancelled: !timedOut,
        retryable: true,
        uncertainOutcome: mutation,
        requestId,
      },
    );
  if (signal?.aborted) throw interrupted();
  let rejectAbort;
  const abort = new Promise((_, reject) => {
    rejectAbort = () => reject(interrupted());
    controller.signal.addEventListener('abort', rejectAbort, { once: true });
  });
  const forwardAbort = () => controller.abort();
  signal?.addEventListener('abort', forwardAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  try {
    return await Promise.race([
      (async () => {
        let response;
        try {
          response = await fetch(apiUrl(path), {
            ...fetchOptions,
            credentials: fetchOptions.credentials || 'include',
            signal: controller.signal,
          });
        } catch {
          throw Object.assign(
            new Error(
              mutation
                ? 'Could not confirm the change. Check your connection and refresh before trying again.'
                : 'Could not reach the server. Check your connection and try again.',
            ),
            { retryable: true, uncertainOutcome: mutation },
          );
        }
        requestId = response.headers?.get?.('X-Request-ID') || undefined;
        let unreadable = false;
        const body =
          response.status === 204
            ? null
            : await response.json().catch(() => {
                unreadable = true;
                return null;
              });
        return { response, body, unreadable };
      })(),
      abort,
    ]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', forwardAbort);
    controller.signal.removeEventListener('abort', rejectAbort);
  }
};

export const requestBlob = async (path, options = {}) => {
  const { timeoutMs = REQUEST_TIMEOUT_MS, signal, ...fetchOptions } = options;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0)
    throw new TypeError('Request timeout must be a positive number.');
  const controller = new AbortController();
  let timedOut = false;
  let requestId;
  const mutation = !['GET', 'HEAD', 'OPTIONS'].includes((options.method || 'GET').toUpperCase());
  const interrupted = () =>
    Object.assign(
      new Error(
        timedOut
          ? mutation
            ? 'The request timed out. The change may have been saved. Refresh to check before trying again.'
            : 'The download timed out. Try again when your connection is available.'
          : mutation
            ? 'The request was cancelled. The change may have been saved. Refresh to check.'
            : 'The download was cancelled.',
      ),
      {
        name: timedOut ? 'TimeoutError' : 'AbortError',
        timedOut,
        cancelled: !timedOut,
        retryable: true,
        uncertainOutcome: mutation,
        requestId,
      },
    );
  if (signal?.aborted) throw interrupted();
  let rejectAbort;
  const abort = new Promise((_, reject) => {
    rejectAbort = () => reject(interrupted());
    controller.signal.addEventListener('abort', rejectAbort, { once: true });
  });
  const forwardAbort = () => controller.abort();
  signal?.addEventListener('abort', forwardAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  try {
    return await Promise.race([
      (async () => {
        let response;
        try {
          response = await fetch(apiUrl(path), {
            ...fetchOptions,
            credentials: fetchOptions.credentials || 'include',
            signal: controller.signal,
          });
        } catch {
          throw Object.assign(
            new Error(
              mutation
                ? 'Could not confirm the change. Check your connection and refresh before trying again.'
                : 'Could not reach the download server. Check your connection and try again.',
            ),
            { retryable: true, uncertainOutcome: mutation },
          );
        }
        requestId = response.headers?.get?.('X-Request-ID') || undefined;
        if (!response.ok) {
          const retryAfter = retryAfterSeconds(response);
          const wait =
            retryAfter === undefined
              ? ''
              : ` Try again in ${retryAfter} second${retryAfter === 1 ? '' : 's'}.`;
          throw Object.assign(
            new Error(
              response.status === 429
                ? `Too many download attempts.${wait}`
                : 'The download is unavailable. Refresh to check your access.',
            ),
            {
              status: response.status,
              requestId,
              retryable: response.status === 429 || response.status >= 500,
              retryAfterSeconds: retryAfter,
            },
          );
        }
        return { response, blob: await response.blob() };
      })(),
      abort,
    ]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', forwardAbort);
    controller.signal.removeEventListener('abort', rejectAbort);
  }
};
