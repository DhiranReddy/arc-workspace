import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { prepareAvatar } from '../modules/avatar.js';
import { face } from '../modules/views.js';

const photo = () => new File(['photo'], 'photo.png', { type: 'image/png' });
let bitmap, draw;
beforeEach(() => {
  bitmap = { width: 800, height: 600, close: vi.fn() };
  draw = vi.fn();
  vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue(bitmap));
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: draw });
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/webp;base64,YQ==');
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

test('crops centrally to 128 pixels and releases the bitmap', async () => {
  expect(await prepareAvatar(photo())).toEqual({ avatar: 'data:image/webp;base64,YQ==' });
  expect(draw).toHaveBeenCalledWith(bitmap, 100, 0, 600, 600, 0, 0, 128, 128);
  expect(bitmap.close).toHaveBeenCalledTimes(1);
});

test('uses JPEG when the browser cannot encode WebP', async () => {
  HTMLCanvasElement.prototype.toDataURL
    .mockReturnValueOnce('data:image/png;base64,YQ==')
    .mockReturnValueOnce('data:image/jpeg;base64,YQ==');
  expect((await prepareAvatar(photo())).avatar).toMatch(/^data:image\/jpeg;/);
});

test('a profile face renders only supported raster data URLs', () => {
  expect(face({ id: 'member', name: 'Ada Lovelace', avatar: 'javascript:alert(1)' })).not.toContain(
    '<img',
  );
  expect(
    face({ id: 'member', name: 'Ada Lovelace', avatar: 'data:image/svg+xml,<svg></svg>' }),
  ).not.toContain('<img');
  expect(
    face({ id: 'member', name: 'Ada Lovelace', avatar: 'data:image/webp;base64,YQ==' }),
  ).toContain('src="data:image/webp;base64,YQ=="');
});

test.each([
  new File(['svg'], 'photo.svg', { type: 'image/svg+xml' }),
  new File([], 'empty.png', { type: 'image/png' }),
  new File([new Uint8Array(5 * 1024 * 1024 + 1)], 'large.png', { type: 'image/png' }),
])('rejects unsuitable input before decoding', async (file) => {
  await expect(prepareAvatar(file)).rejects.toThrow();
  expect(createImageBitmap).not.toHaveBeenCalled();
});

test('rejects excessive dimensions and releases the decoded bitmap', async () => {
  bitmap.width = 20_000;
  await expect(prepareAvatar(photo())).rejects.toThrow('smaller photo');
  expect(draw).not.toHaveBeenCalled();
  expect(bitmap.close).toHaveBeenCalledTimes(1);
});

test('releases the bitmap even when canvas preparation fails', async () => {
  draw.mockImplementation(() => {
    throw new Error('Canvas failed');
  });
  await expect(prepareAvatar(photo())).rejects.toThrow('Canvas failed');
  expect(bitmap.close).toHaveBeenCalledTimes(1);
});

test.each(['timeout', 'cancel'])('a late decode is released after %s', async (reason) => {
  vi.useFakeTimers();
  let finish;
  createImageBitmap.mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  const controller = new AbortController();
  const result = prepareAvatar(photo(), { signal: controller.signal, timeoutMs: 50 });
  const rejected = expect(result).rejects.toThrow('stopped');
  if (reason === 'timeout') await vi.advanceTimersByTimeAsync(50);
  else controller.abort();
  await rejected;
  finish(bitmap);
  for (let turn = 0; turn < 5; turn++) await Promise.resolve();
  expect(bitmap.close).toHaveBeenCalledTimes(1);
  expect(draw).not.toHaveBeenCalled();
});
