export const apiRequest = async (path, options = {}, token = '') => {
  const headers = new Headers(options.headers || {});
  if (options.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  if (token) headers.set('Authorization', `Bearer ${token}`);
  const response = await fetch(path, { ...options, headers });
  const body = response.status === 204 ? null : await response.json();
  if (!response.ok) throw new Error(body?.detail || 'Request failed');
  return body;
};

export const authRequest = (mode, credentials) =>
  apiRequest(`/auth/${mode}`, {
    method: 'POST',
    body: JSON.stringify(credentials),
  });
