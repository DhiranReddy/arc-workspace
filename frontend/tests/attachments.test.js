import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { loadPrivateAttachments, releasePrivateAttachments } from '../modules/attachments.js';

const settle = async () => {
  for (let turn = 0; turn < 20; turn++) await Promise.resolve();
};
const response = () => ({
  ok: true,
  blob: async () => new Blob(['image'], { type: 'image/png' }),
});

beforeEach(() => {
  document.body.innerHTML = '';
  URL.createObjectURL = vi.fn(() => 'blob:private-image');
  URL.revokeObjectURL = vi.fn();
});

afterEach(async () => {
  releasePrivateAttachments();
  await settle();
  vi.useRealTimers();
});

test('private images are fetched with the session and displayed through a blob URL', async () => {
  document.body.innerHTML = '<img data-private-attachment="one" alt="diagram">';
  const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(response());

  await loadPrivateAttachments(document, 'session-token');

  expect(fetcher).toHaveBeenCalledWith('/attachments/one', {
    credentials: 'include',
    headers: { Authorization: 'Bearer session-token' },
    signal: expect.any(AbortSignal),
  });
  expect(document.querySelector('img').src).toBe('blob:private-image');
});

test('a repaint shows a downloaded image again without downloading it again', async () => {
  document.body.innerHTML = '<img data-private-attachment="one" alt="diagram">';
  const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(response());
  await loadPrivateAttachments(document, 'token');
  document.body.innerHTML = '<img data-private-attachment="one" alt="diagram">';
  await loadPrivateAttachments(document, 'token');
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(document.querySelector('img').src).toBe('blob:private-image');
  expect(URL.revokeObjectURL).not.toHaveBeenCalled();
});

test('failed private images do not leak credentials or retry on every repaint', async () => {
  document.body.innerHTML = '<img data-private-attachment="missing" alt="diagram">';
  const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: false, status: 404 });

  await loadPrivateAttachments(document, 'secret');
  document.body.innerHTML = '<img data-private-attachment="missing" alt="diagram">';
  await loadPrivateAttachments(document, 'secret');
  await loadPrivateAttachments(document, 'secret');

  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(document.querySelector('img').alt).toContain('unavailable');
  expect(document.body.innerHTML).not.toContain('secret');
  expect(document.querySelector('.attachment-retry').getAttribute('aria-label')).toBe(
    'Retry image: diagram',
  );
});

test('a failed image can be retried deliberately without changing its surrounding text', async () => {
  document.body.innerHTML =
    '<p>Keep these notes<img data-private-attachment="one" alt="diagram"></p>';
  const fetcher = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce({ ok: false, status: 503 })
    .mockResolvedValueOnce(response());
  await loadPrivateAttachments(document, 'token');
  document.querySelector('.attachment-retry').click();
  await settle();
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(document.querySelector('img').src).toBe('blob:private-image');
  expect(document.querySelector('img').alt).toBe('diagram');
  expect(document.querySelector('.attachment-retry')).toBeNull();
  expect(document.querySelector('p').textContent).toBe('Keep these notes');
});

test.each(['headers', 'body'])('stalled %s time out and offer explicit recovery', async (stage) => {
  vi.useFakeTimers();
  document.body.innerHTML = '<img data-private-attachment="one" alt="diagram">';
  const stalled = new Promise(() => {});
  const fetcher = vi
    .spyOn(globalThis, 'fetch')
    .mockReturnValue(
      stage === 'headers' ? stalled : Promise.resolve({ ok: true, blob: () => stalled }),
    );
  const loading = loadPrivateAttachments(document, 'token', { timeoutMs: 50 });
  await vi.advanceTimersByTimeAsync(50);
  await loading;
  expect(fetcher.mock.calls[0][1].signal.aborted).toBe(true);
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(document.querySelector('.attachment-retry')).not.toBeNull();
  expect(URL.createObjectURL).not.toHaveBeenCalled();
});

test('navigation cancels active and queued reads without showing stale images', async () => {
  document.body.innerHTML = Array.from(
    { length: 8 },
    (_, id) => `<img data-private-attachment="${id}">`,
  ).join('');
  const fetcher = vi.spyOn(globalThis, 'fetch').mockReturnValue(new Promise(() => {}));
  const loading = loadPrivateAttachments(document, 'old-token');
  await loadPrivateAttachments(document, 'old-token');
  expect(fetcher).toHaveBeenCalledTimes(4);
  document.body.innerHTML = '<p>Another page</p>';
  releasePrivateAttachments('old-token');
  await loading;
  await settle();
  expect(fetcher).toHaveBeenCalledTimes(4);
  expect(fetcher.mock.calls.every(([, options]) => options.signal.aborted)).toBe(true);
  expect(URL.createObjectURL).not.toHaveBeenCalled();
  expect(document.querySelector('.attachment-retry')).toBeNull();
});

test('a session change revokes displayed private images and cancels pending reads', async () => {
  document.body.innerHTML =
    '<img data-private-attachment="one"><img data-private-attachment="two">';
  const fetcher = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(response())
    .mockReturnValueOnce(new Promise(() => {}));
  const loading = loadPrivateAttachments(document, 'first-token');
  await settle();
  expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
  releasePrivateAttachments('second-token');
  await loading;
  expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:private-image');
  expect(document.querySelector('img').hasAttribute('src')).toBe(false);
  expect(fetcher.mock.calls[1][1].signal.aborted).toBe(true);
  expect(document.querySelector('.attachment-retry')).toBeNull();
});

test('queued downloads advance as slots become free and stay bounded across loads', async () => {
  document.body.innerHTML = Array.from(
    { length: 9 },
    (_, id) => `<img data-private-attachment="${id}">`,
  ).join('');
  const pending = [];
  const fetcher = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation(() => new Promise((resolve) => pending.push(resolve)));
  const loading = loadPrivateAttachments(document, 'token');
  expect(fetcher).toHaveBeenCalledTimes(4);
  pending.shift()(response());
  await settle();
  expect(fetcher).toHaveBeenCalledTimes(5);
  expect(pending).toHaveLength(4);
  releasePrivateAttachments();
  await loading;
});

test('an old session response arriving after logout cannot create an image URL', async () => {
  document.body.innerHTML = '<img data-private-attachment="one">';
  let resolve;
  vi.spyOn(globalThis, 'fetch').mockReturnValue(
    new Promise((done) => {
      resolve = done;
    }),
  );
  const loading = loadPrivateAttachments(document, 'token');
  releasePrivateAttachments();
  await loading;
  resolve(response());
  await settle();
  expect(URL.createObjectURL).not.toHaveBeenCalled();
  expect(document.querySelector('img').hasAttribute('src')).toBe(false);
});

test('image decode failures revoke the unusable blob and offer retry', async () => {
  document.body.innerHTML = '<img data-private-attachment="one" alt="diagram">';
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(response());
  await loadPrivateAttachments(document, 'token');
  document.querySelector('img').dispatchEvent(new Event('error'));
  expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:private-image');
  expect(document.querySelector('img').dataset.loaded).toBe('error');
  expect(document.querySelector('img').hasAttribute('src')).toBe(false);
  expect(document.querySelector('.attachment-retry').title).toContain('could not be displayed');
});
