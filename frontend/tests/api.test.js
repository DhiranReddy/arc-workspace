/** What a failure looks like to the person using the product. */
import { beforeEach, expect, test, vi } from 'vitest';

import { apiRequest } from '../modules/api.js';

const reply = (status, body) => ({
  ok: status < 400,
  status,
  json: async () => body,
});

beforeEach(() => {
  vi.restoreAllMocks();
});

test('a request that never reaches the server says so in words', async () => {
  // fetch rejects before there is a response, so the browser's own
  // "Failed to fetch" used to reach the user unaltered.
  vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Failed to fetch'));

  await expect(apiRequest('/projects')).rejects.toThrow(/Could not reach the server/);
});

test('the API’s own explanation is preferred when it gives one', async () => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    reply(409, { detail: 'You already have a project with key ATL' }),
  );

  await expect(apiRequest('/projects')).rejects.toThrow('You already have a project with key ATL');
});

test('a server fault does not blame the person who clicked', async () => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(reply(500, null));

  await expect(apiRequest('/projects')).rejects.toThrow(/server had a problem/);
});

test('being rate limited reads as something to wait out', async () => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    reply(429, { detail: 'Too many attempts. Try again shortly.' }),
  );

  await expect(apiRequest('/auth/login')).rejects.toThrow(/Too many attempts/);
});

test('a failure with an unreadable body still gives a usable message', async () => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue({
    ok: false,
    status: 400,
    json: async () => {
      throw new SyntaxError('Unexpected token');
    },
  });

  await expect(apiRequest('/projects')).rejects.toThrow('That did not work.');
});

test('a 204 returns nothing rather than trying to parse a body', async () => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: true, status: 204 });

  await expect(apiRequest('/projects/p1/holidays/h1', { method: 'DELETE' })).resolves.toBeNull();
});

test('the token and content type are attached', async () => {
  const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(reply(200, { ok: true }));
  await apiRequest('/projects', { method: 'POST', body: '{}' }, 'a-token');

  const headers = fetchMock.mock.calls[0][1].headers;
  expect(headers.get('Authorization')).toBe('Bearer a-token');
  expect(headers.get('Content-Type')).toBe('application/json');
});

test('rate limiting retains the delay and correlation and explains when to retry', async () => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue({
    ...reply(429, { detail: 'Too many attempts.' }),
    headers: new Headers({ 'Retry-After': '65', 'X-Request-ID': 'request-17' }),
  });
  await expect(apiRequest('/auth/login')).rejects.toMatchObject({
    retryAfterSeconds: 65,
    requestId: 'request-17',
    status: 429,
    message: expect.stringContaining('65 seconds'),
  });
});

test('an HTTP-date retry delay is supported', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-10-29T12:00:00Z'));
  vi.spyOn(globalThis, 'fetch').mockResolvedValue({
    ...reply(429, null),
    headers: new Headers({ 'Retry-After': 'Thu, 29 Oct 2026 12:00:30 GMT' }),
  });
  await expect(apiRequest('/projects')).rejects.toMatchObject({ retryAfterSeconds: 30 });
});

test('invalid retry guidance is ignored instead of producing a misleading countdown', async () => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue({
    ...reply(429, null),
    headers: new Headers({ 'Retry-After': '-1' }),
  });
  await expect(apiRequest('/projects')).rejects.toMatchObject({ retryAfterSeconds: undefined });
});
