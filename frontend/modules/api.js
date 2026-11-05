import { requestJson } from './request.js';

const retryDelay = (response) => {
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

export const apiRequest = async (path, options = {}, token = '') => {
  const headers = new Headers(options.headers || {});
  if (options.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  if (token) headers.set('Authorization', `Bearer ${token}`);

  const { response, body, unreadable } = await requestJson(path, { ...options, headers });
  const metadata = { status: response.status, requestId: response.headers?.get?.('X-Request-ID') };
  if (!response.ok) {
    if (response.status === 429) {
      const retryAfterSeconds = retryDelay(response);
      const wait =
        retryAfterSeconds === undefined
          ? ''
          : ` Try again in ${retryAfterSeconds} second${retryAfterSeconds === 1 ? '' : 's'}.`;
      throw Object.assign(
        new Error((body?.detail || 'Too many attempts. Try again shortly.') + wait),
        { ...metadata, retryable: true, retryAfterSeconds },
      );
    }
    if (response.status >= 500) {
      const method = (options.method || 'GET').toUpperCase();
      const uncertainOutcome =
        body?.outcome === 'unknown' && !['GET', 'HEAD', 'OPTIONS'].includes(method);
      throw Object.assign(
        new Error(
          uncertainOutcome
            ? 'The server could not confirm whether this was saved. Refresh and check before trying again.'
            : body?.detail || 'The server had a problem with that. Try again in a moment.',
        ),
        { ...metadata, retryable: true, uncertainOutcome },
      );
    }
    // A validation failure's detail is a list of problems; say them, not "[object Object]".
    const detail = Array.isArray(body?.detail)
      ? body.detail
          .map((problem) => {
            if (typeof problem === 'string') return problem;
            if (problem && typeof problem.msg === 'string') return problem.msg;
            if (problem && typeof problem.message === 'string') return problem.message;
            return 'The submitted value is invalid.';
          })
          .map((message) => message.replace(/^Value error, /, ''))
          .join(' ')
      : body?.detail;
    throw Object.assign(new Error(detail || 'That did not work.'), metadata);
  }
  if (unreadable)
    throw Object.assign(new Error('The server response could not be confirmed. Try again.'), {
      ...metadata,
      retryable: true,
    });
  return body;
};

export const authRequest = (mode, credentials) =>
  apiRequest(`/auth/${mode}`, {
    method: 'POST',
    body: JSON.stringify(credentials),
  });
