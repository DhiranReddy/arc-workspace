import { beforeEach, expect, test, vi } from 'vitest';

import { loadPrivateAttachments } from '../modules/attachments.js';

beforeEach(() => {
  document.body.innerHTML = '';
  URL.createObjectURL = vi.fn(() => 'blob:private-image');
  URL.revokeObjectURL = vi.fn();
});

test('private images are fetched with the session and displayed through a blob URL', async () => {
  document.body.innerHTML = '<img data-private-attachment="one" alt="diagram">';
  const fetcher = vi.fn().mockResolvedValue({
    ok: true,
    blob: async () => new Blob(['image'], { type: 'image/png' }),
  });

  await loadPrivateAttachments(document, 'session-token', fetcher);

  expect(fetcher).toHaveBeenCalledWith('/attachments/one', {
    headers: { Authorization: 'Bearer session-token' },
  });
  expect(document.querySelector('img').src).toBe('blob:private-image');
});

test('failed private images do not leak credentials or retry on every repaint', async () => {
  document.body.innerHTML = '<img data-private-attachment="missing" alt="diagram">';
  const fetcher = vi.fn().mockResolvedValue({ ok: false });

  await loadPrivateAttachments(document, 'secret', fetcher);
  await loadPrivateAttachments(document, 'secret', fetcher);

  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(document.querySelector('img').alt).toContain('unavailable');
  expect(document.body.innerHTML).not.toContain('secret');
});
