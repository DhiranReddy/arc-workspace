import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { apiRequest } from '../modules/api.js';
import {
  cancelPastedImages,
  pasteImageUpload,
  pendingPastedImage,
  refreshPastedImages,
} from '../modules/paste-upload.js';

vi.mock('../modules/api.js', () => ({ apiRequest: vi.fn() }));
const url = '/attachments/0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0';
const settle = async () => {
  for (let step = 0; step < 15; step++) await Promise.resolve();
};
const paste = (field = document.querySelector('textarea'), options = {}) => {
  const file = options.file || new File(['image'], 'image.png', { type: 'image/png' });
  const event = {
    currentTarget: field,
    preventDefault: vi.fn(),
    clipboardData: { items: [{ type: file.type, getAsFile: () => file }] },
  };
  pasteImageUpload(event, { projectId: 'p1', token: 'token', here: () => true, ...options });
  return file;
};
beforeEach(() => {
  cancelPastedImages();
  document.body.innerHTML = '<textarea id="comment-text">Keep these notes</textarea>';
  apiRequest.mockReset().mockResolvedValue({ url });
});
afterEach(cancelPastedImages);

test('an unconfirmed upload retries the same bytes without replacing a changed draft', async () => {
  apiRequest.mockRejectedValueOnce(
    Object.assign(new Error('Connection lost'), { retryable: true }),
  );
  const file = paste();
  await settle();
  expect(document.querySelector('.paste-upload-status').textContent).toContain('Connection lost');
  const field = document.querySelector('textarea');
  field.value = 'New notes';
  field.setSelectionRange(3, 3);
  document.querySelector('.paste-upload-status button').click();
  await settle();
  expect(apiRequest).toHaveBeenCalledTimes(2);
  expect(apiRequest.mock.calls.every(([, options]) => options.body === file)).toBe(true);
  expect(field.value).toBe(`New![image](${url}) notes`);
  expect(document.querySelector('.paste-upload-status')).toBeNull();
});

test('single-flight protection and pending-save detection survive a repaint', async () => {
  let finish;
  apiRequest.mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  paste();
  document.body.innerHTML = '<textarea id="comment-text">Keep these notes</textarea>';
  refreshPastedImages();
  paste();
  expect(apiRequest).toHaveBeenCalledTimes(1);
  expect(pendingPastedImage(document.querySelector('textarea'))).toBe(true);
  finish({ url });
  await settle();
  expect(pendingPastedImage(document.body)).toBe(false);
});

test('closing and reopening an editor rejects a late result for its previous draft', async () => {
  let finish;
  apiRequest.mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  paste();
  const signal = apiRequest.mock.calls[0][1].signal;
  document.body.innerHTML = '';
  refreshPastedImages();
  expect(signal.aborted).toBe(true);
  document.body.innerHTML = '<textarea id="comment-text">A fresh draft</textarea>';
  finish({ url });
  await settle();
  expect(document.querySelector('textarea').value).toBe('A fresh draft');
});

test('cancelling workspace uploads clears pending data and ignores late replies', async () => {
  let finish;
  apiRequest.mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  paste();
  cancelPastedImages();
  finish({ url });
  await settle();
  expect(document.querySelector('textarea').value).toBe('Keep these notes');
  expect(document.querySelector('.paste-upload-status')).toBeNull();
  expect(apiRequest.mock.calls[0][1].signal.aborted).toBe(true);
});

test('dismissing an uncertain upload preserves the draft and allows another paste', async () => {
  apiRequest.mockRejectedValueOnce(new Error('Unconfirmed'));
  paste();
  await settle();
  document.querySelector('.paste-upload-status button:last-child').click();
  expect(document.querySelector('textarea').value).toBe('Keep these notes');
  expect(pendingPastedImage(document.body)).toBe(false);
  paste();
  await settle();
  expect(apiRequest).toHaveBeenCalledTimes(2);
});

test('does not insert an unconfirmed attachment URL', async () => {
  apiRequest.mockResolvedValueOnce({ url: 'https://untrusted.example/image' });
  paste();
  await settle();
  expect(document.querySelector('textarea').value).toBe('Keep these notes');
  expect(document.querySelector('.paste-upload-status').textContent).toContain(
    'could not be confirmed',
  );
});

test('bounds pending files and rejects oversized images before sending', async () => {
  paste(undefined, {
    file: new File([new Uint8Array(5 * 1024 * 1024 + 1)], 'big.png', { type: 'image/png' }),
  });
  expect(apiRequest).not.toHaveBeenCalled();
  apiRequest.mockRejectedValue(new Error('Offline'));
  for (let index = 0; index < 5; index++) {
    const field = document.createElement('textarea');
    field.id = `field-${index}`;
    document.body.append(field);
    paste(field);
    await settle();
  }
  expect(apiRequest).toHaveBeenCalledTimes(4);
});
