import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { requestBlob, requestJson } from '../modules/request.js';
import { apiUrl } from '../modules/api-origin.js';

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  delete globalThis.ARC_CONFIG;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

test('API URLs stay same-origin by default and use the configured origin when split', () => {
  expect(apiUrl('/auth/me')).toBe('/auth/me');
  globalThis.ARC_CONFIG = { apiOrigin: 'https://api.arc.example.com' };
  expect(apiUrl('/auth/me?active=1')).toBe('https://api.arc.example.com/auth/me?active=1');
  expect(() => apiUrl('https://attacker.example/collect')).toThrow(
    'API paths must stay on the configured origin.',
  );
});

test('binary downloads use the shared deadline and return the blob', async () => {
  const blob = new Blob(['calendar']);
  const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
    ok: true,
    status: 200,
    headers: new Headers({ 'X-Request-ID': 'download-17' }),
    blob: async () => blob,
  });

  await expect(requestBlob('/events/1/calendar')).resolves.toEqual({
    response: expect.objectContaining({ status: 200 }),
    blob,
  });
  expect(fetchMock).toHaveBeenCalledWith(
    '/events/1/calendar',
    expect.objectContaining({ signal: expect.any(AbortSignal) }),
  );
});

test('binary download failures remain retryable and preserve correlation', async () => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue({
    ok: false,
    status: 503,
    headers: new Headers({ 'X-Request-ID': 'download-503' }),
  });

  await expect(requestBlob('/export')).rejects.toMatchObject({
    status: 503,
    requestId: 'download-503',
    retryable: true,
  });
});

test('binary rate limits preserve retry guidance', async () => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue({
    ok: false,
    status: 429,
    headers: new Headers({ 'Retry-After': '12' }),
  });

  await expect(requestBlob('/export')).rejects.toMatchObject({
    retryAfterSeconds: 12,
    message: expect.stringContaining('12 seconds'),
  });
});

test('a stalled request expires, aborts fetch and is never replayed', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch').mockReturnValue(new Promise(() => {}));
  const pending = requestJson('/projects', { timeoutMs: 100 });
  const check = expect(pending).rejects.toMatchObject({ name: 'TimeoutError', timedOut: true });
  await vi.advanceTimersByTimeAsync(100);
  await check;
  expect(fetch.mock.calls[0][1].signal.aborted).toBe(true);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});

test('a stalled JSON body is covered by the same deadline and retains correlation', async () => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue({
    status: 200,
    headers: new Headers({ 'X-Request-ID': 'request-42' }),
    json: () => new Promise(() => {}),
  });
  const check = expect(requestJson('/projects', { timeoutMs: 100 })).rejects.toMatchObject({
    timedOut: true,
    requestId: 'request-42',
  });
  await vi.advanceTimersByTimeAsync(100);
  await check;
});

test('timed-out writes preserve their uncertain outcome for manual recovery', async () => {
  vi.spyOn(globalThis, 'fetch').mockReturnValue(new Promise(() => {}));
  const pending = requestJson('/issues/i1', { method: 'PATCH', timeoutMs: 100 });
  const check = expect(pending).rejects.toMatchObject({
    uncertainOutcome: true,
    retryable: true,
    message: expect.stringContaining('may have been saved'),
  });
  await vi.advanceTimersByTimeAsync(100);
  await check;
});

test('caller cancellation ends waiting and does not become a connection failure', async () => {
  const controller = new AbortController();
  vi.spyOn(globalThis, 'fetch').mockReturnValue(new Promise(() => {}));
  const pending = requestJson('/projects', { signal: controller.signal });
  const check = expect(pending).rejects.toMatchObject({ name: 'AbortError', cancelled: true });
  controller.abort();
  await check;
  expect(vi.getTimerCount()).toBe(0);
});

test('an already-cancelled caller does not send a request', async () => {
  const controller = new AbortController();
  controller.abort();
  const fetch = vi.spyOn(globalThis, 'fetch');
  await expect(requestJson('/projects', { signal: controller.signal })).rejects.toMatchObject({
    cancelled: true,
  });
  expect(fetch).not.toHaveBeenCalled();
});

test('completed requests remove deadlines/listeners and do not forward helper options', async () => {
  const controller = new AbortController();
  const remove = vi.spyOn(controller.signal, 'removeEventListener');
  const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
    status: 200,
    json: async () => ({ saved: true }),
  });
  await expect(
    requestJson('/projects', { signal: controller.signal, timeoutMs: 100 }),
  ).resolves.toMatchObject({ body: { saved: true }, unreadable: false });
  expect(vi.getTimerCount()).toBe(0);
  expect(remove).toHaveBeenCalledWith('abort', expect.any(Function));
  expect(fetch.mock.calls[0][1]).not.toHaveProperty('timeoutMs');
});

test('a connection loss after sending a write is explicitly unconfirmed', async () => {
  vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Failed to fetch'));
  await expect(requestJson('/issues/i1', { method: 'DELETE' })).rejects.toMatchObject({
    retryable: true,
    uncertainOutcome: true,
  });
  expect(vi.getTimerCount()).toBe(0);
});
