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
    throw new Error('Could not reach the server. Check your connection and try again.');
  }

  const body = response.status === 204 ? null : await response.json().catch(() => null);
  if (!response.ok) {
    if (response.status === 429) {
      throw new Error(body?.detail || 'Too many attempts. Try again shortly.');
    }
    if (response.status >= 500) {
      throw new Error('The server had a problem with that. Try again in a moment.');
    }
    // A validation failure's detail is a list of problems; say them, not "[object Object]".
    const detail = Array.isArray(body?.detail)
      ? body.detail.map((problem) => String(problem.msg).replace(/^Value error, /, '')).join(' ')
      : body?.detail;
    throw new Error(detail || 'That did not work.');
  }
  return body;
};

export const authRequest = (mode, credentials) =>
  apiRequest(`/auth/${mode}`, {
    method: 'POST',
    body: JSON.stringify(credentials),
  });
