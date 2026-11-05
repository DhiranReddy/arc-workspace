/** Decode, crop and release a profile photo within a cancellable deadline. */
export const prepareAvatar = async (file, { signal, timeoutMs = 15_000 } = {}) => {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type))
    throw new Error('Choose a PNG, JPEG or WebP photo.');
  if (!file.size || file.size > 5 * 1024 * 1024)
    throw new Error('Photos must be non-empty and no larger than 5 MB.');
  const controller = new AbortController();
  const stopped = () => new Error('Photo preparation stopped. Select the photo again to retry.');
  if (signal?.aborted) throw stopped();
  const forward = () => controller.abort();
  signal?.addEventListener('abort', forward, { once: true });
  let reject;
  const abort = new Promise((_, fail) => {
    reject = () => fail(stopped());
    controller.signal.addEventListener('abort', reject, { once: true });
  });
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await Promise.race([
      abort,
      (async () => {
        let bitmap;
        try {
          bitmap = await createImageBitmap(file);
          if (controller.signal.aborted) throw stopped();
          if (
            !bitmap.width ||
            !bitmap.height ||
            bitmap.width > 16_384 ||
            bitmap.height > 16_384 ||
            bitmap.width * bitmap.height > 40_000_000
          )
            throw new Error(
              'Choose a smaller photo, up to 40 megapixels and 16,384 pixels per side.',
            );
          const side = Math.min(bitmap.width, bitmap.height);
          const canvas = document.createElement('canvas');
          canvas.width = canvas.height = 128;
          const context = canvas.getContext('2d');
          if (!context) throw new Error('This browser could not prepare the photo.');
          context.drawImage(
            bitmap,
            (bitmap.width - side) / 2,
            (bitmap.height - side) / 2,
            side,
            side,
            0,
            0,
            128,
            128,
          );
          const webp = canvas.toDataURL('image/webp', 0.85);
          const photo = webp.startsWith('data:image/webp;')
            ? webp
            : canvas.toDataURL('image/jpeg', 0.85);
          if (photo.length > 60_000 || !/^data:image\/(webp|jpeg);base64,/.test(photo))
            throw new Error('This photo could not be resized. Try another picture.');
          return { avatar: photo };
        } catch (error) {
          if (error.name === 'InvalidStateError' || error instanceof ReferenceError)
            throw new Error('That picture could not be read. Try another PNG, JPEG or WebP.');
          throw error;
        } finally {
          bitmap?.close();
        }
      })(),
    ]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', forward);
    controller.signal.removeEventListener('abort', reject);
  }
};
