import { afterEach, expect, test, vi } from 'vitest';
import { assistantStream } from '../modules/assistant-stream.js';

const done = { answer: 'Checked answer', actions: [], sources: [], generated_by: 'rules' };
const encode = (text) => new TextEncoder().encode(text);
afterEach(() => vi.useRealTimers());

test('fragmented CRLF events finish without waiting for the server to close', async () => {
  const cancelled = vi.fn();
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(encode('data: {"text":"Par'));
          controller.enqueue(encode('tial"}\r\n\r'));
          controller.enqueue(encode(`\ndata: ${JSON.stringify({ done })}\r\n\r\n`));
        },
        cancel: cancelled,
      }),
    ),
  );
  const onText = vi.fn();
  expect(await assistantStream('/stream', {}, 'token', { onText })).toEqual(done);
  expect(onText).toHaveBeenCalledExactlyOnceWith('Partial');
  expect(cancelled).toHaveBeenCalledTimes(1);
});

test('an incomplete stream cannot supply a confirmed answer', async () => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('data: {"text":"Partial"}\n\n'));
  await expect(assistantStream('/stream', {}, 'token')).rejects.toThrow('cut off');
});

test('already cancelled requests never start a fetch', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch');
  const controller = new AbortController();
  controller.abort();
  await expect(
    assistantStream('/stream', {}, 'token', { signal: controller.signal }),
  ).rejects.toMatchObject({ name: 'AbortError' });
  expect(fetch).not.toHaveBeenCalled();
});

test('a stalled connection has a deadline even if fetch ignores the signal', async () => {
  vi.useFakeTimers();
  const fetch = vi.spyOn(globalThis, 'fetch').mockReturnValue(new Promise(() => {}));
  const result = assistantStream('/stream', {}, 'token', { timeoutMs: 50 });
  const check = expect(result).rejects.toMatchObject({ name: 'TimeoutError' });
  await vi.advanceTimersByTimeAsync(50);
  await check;
  expect(fetch.mock.calls[0][1].signal.aborted).toBe(true);
  expect(fetch).toHaveBeenCalledTimes(1);
});

test('stopping a stalled body releases its reader', async () => {
  const cancelled = vi.fn();
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    new Response(new ReadableStream({ cancel: cancelled })),
  );
  const controller = new AbortController();
  const result = assistantStream('/stream', {}, 'token', { signal: controller.signal });
  await Promise.resolve();
  controller.abort();
  await expect(result).rejects.toMatchObject({ name: 'AbortError' });
  expect(cancelled).toHaveBeenCalledTimes(1);
});

test('the deadline also covers a stalled body after headers arrive', async () => {
  vi.useFakeTimers();
  const cancel = vi.fn();
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(new ReadableStream({ cancel })));
  const result = assistantStream('/stream', {}, 'token', { timeoutMs: 50 });
  const check = expect(result).rejects.toMatchObject({ name: 'TimeoutError' });
  await vi.advanceTimersByTimeAsync(50);
  await check;
  expect(cancel).toHaveBeenCalledTimes(1);
});

test.each([
  ['data: invalid\n\n', 'could not be read'],
  ['data: {"done":{"answer":"unchecked"}}\n\n', 'could not be confirmed'],
  ['x'.repeat(1_000_001), 'size limit'],
])('rejects unsafe or unreadable stream data', async (data, message) => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(data));
  await expect(assistantStream('/stream', {}, 'token')).rejects.toThrow(message);
});
