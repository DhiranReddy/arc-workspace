import { afterEach, expect, test, vi } from 'vitest';
import {
  listenToProjectEvents,
  LIVE_HEADER_TIMEOUT_MS,
  LIVE_IDLE_TIMEOUT_MS,
} from '../modules/live-stream.js';

const flush = async () => {
  for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
};

afterEach(() => vi.useRealTimers());

test('the stream parses events split across chunks and reconnects only after cancellation', async () => {
  const lifecycle = new AbortController();
  const changes = vi.fn(() => lifecycle.abort());
  let streamController;
  const fetchImpl = vi.fn(async (_path, options) => {
    expect(options.headers.Authorization).toBe('Bearer secret-token');
    expect(options.signal).toBeInstanceOf(AbortSignal);
    return {
      ok: true,
      body: new ReadableStream({
        start(controller) {
          streamController = controller;
        },
      }),
    };
  });

  const listening = listenToProjectEvents({
    projectId: 'p1',
    token: 'secret-token',
    signal: lifecycle.signal,
    onChange: changes,
    fetchImpl,
  });
  await flush();
  streamController.enqueue(new TextEncoder().encode('data: chan'));
  streamController.enqueue(new TextEncoder().encode('ged\r\n\r\n'));
  await listening;

  expect(changes).toHaveBeenCalledTimes(1);
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  expect(fetchImpl.mock.calls[0][0]).toBe('/projects/p1/events');
});

test('a stalled response-header request is aborted at its deadline', async () => {
  vi.useFakeTimers();
  const lifecycle = new AbortController();
  let requestSignal;
  const fetchImpl = vi.fn(
    (_path, options) =>
      new Promise((_resolve, reject) => {
        requestSignal = options.signal;
        options.signal.addEventListener('abort', () => reject(new Error('aborted')), {
          once: true,
        });
      }),
  );

  const listening = listenToProjectEvents({
    projectId: 'p1',
    token: 'token',
    signal: lifecycle.signal,
    fetchImpl,
  });
  await flush();
  await vi.advanceTimersByTimeAsync(LIVE_HEADER_TIMEOUT_MS);
  await flush();
  expect(requestSignal.aborted).toBe(true);
  lifecycle.abort();
  await listening;
});

test('a connected stream that stops sending data is aborted and marked offline', async () => {
  vi.useFakeTimers();
  const lifecycle = new AbortController();
  const connectionStates = [];
  let requestSignal;
  const body = new ReadableStream({ pull: () => new Promise(() => {}) });
  const fetchImpl = vi.fn(async (_path, options) => {
    requestSignal = options.signal;
    return { ok: true, body };
  });
  const listening = listenToProjectEvents({
    projectId: 'p1',
    token: 'token',
    signal: lifecycle.signal,
    onConnected: (connected) => connectionStates.push(connected),
    fetchImpl,
  });

  await flush();
  expect(connectionStates).toEqual([true]);
  await vi.advanceTimersByTimeAsync(LIVE_IDLE_TIMEOUT_MS);
  await flush();
  expect(requestSignal.aborted).toBe(true);
  expect(connectionStates).toEqual([true, false]);
  lifecycle.abort();
  await listening;
});
