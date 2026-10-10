export const apiRequest = async (path, options = {}, token = '') => {
  const headers = new Headers(options.headers || {});
  if (options.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  if (token) headers.set('Authorization', `Bearer ${token}`);

  let response;
  try {
    response = await fetch(path, { ...options, headers });
  } catch {
    // fetch rejects before there is any response to read, so the branch below
    // never runs and the browser's own "Failed to fetch" reached the user.
    throw Object.assign(
      new Error('Could not reach the server. Check your connection and try again.'),
      { retryable: true },
    );
  }

  let unreadable = false;
  const body =
    response.status === 204
      ? null
      : await response.json().catch(() => {
          unreadable = true;
          return null;
        });
  if (!response.ok) {
    if (response.status === 429) {
      throw Object.assign(new Error(body?.detail || 'Too many attempts. Try again shortly.'), {
        status: response.status,
        retryable: true,
      });
    }
    if (response.status >= 500) {
      throw Object.assign(
        new Error(body?.detail || 'The server had a problem with that. Try again in a moment.'),
        { status: response.status, retryable: true },
      );
    }
    // A validation failure's detail is a list of problems; say them, not "[object Object]".
    const detail = Array.isArray(body?.detail)
      ? body.detail.map((problem) => String(problem.msg).replace(/^Value error, /, '')).join(' ')
      : body?.detail;
    throw Object.assign(new Error(detail || 'That did not work.'), { status: response.status });
  }
  if (unreadable)
    throw Object.assign(new Error('The server response could not be confirmed. Try again.'), {
      retryable: true,
    });
  return body;
};

export const authRequest = (mode, credentials) =>
  apiRequest(`/auth/${mode}`, {
    method: 'POST',
    body: JSON.stringify(credentials),
  });
