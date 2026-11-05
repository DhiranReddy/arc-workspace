import { requestBlob, SYNC_TIMEOUT_MS } from './request.js';

const images = new Map();
const failures = new Map();
const MAX_DOWNLOADS = 4;
let running = 0;
let session = null;

/** Release private data and cancel reads on navigation, logout or account change. */
export const releasePrivateAttachments = (token = '') => {
  if (session !== token) failures.clear();
  session = token;
  for (const [image, entry] of images) {
    if (image.isConnected && entry.token === token) continue;
    images.delete(image);
    entry.controller.abort();
    if (entry.onError) image.removeEventListener('error', entry.onError);
    if (entry.url) {
      image.removeAttribute('src');
      URL.revokeObjectURL(entry.url);
    }
    entry.retry?.remove();
    image.alt = entry.alt;
    delete image.dataset.loaded;
    entry.resolve();
  }
};

const current = (image, entry) =>
  images.get(image) === entry && image.isConnected && session === entry.token;

const pump = () => {
  for (const [image, entry] of images) {
    if (running >= MAX_DOWNLOADS) break;
    if (entry.phase !== 'queued') continue;
    entry.phase = 'loading';
    running += 1;
    void read(image, entry).finally(() => {
      running -= 1;
      entry.resolve();
      pump();
    });
  }
};

const read = async (image, entry) => {
  try {
    const { blob } = await requestBlob(`/attachments/${image.dataset.privateAttachment}`, {
      headers: { Authorization: `Bearer ${entry.token}` },
      signal: entry.controller.signal,
      timeoutMs: entry.options.timeoutMs ?? SYNC_TIMEOUT_MS,
    });
    if (!current(image, entry)) return;
    entry.url = URL.createObjectURL(blob);
    entry.onError = () => {
      if (!current(image, entry)) return;
      image.removeEventListener('error', entry.onError);
      URL.revokeObjectURL(entry.url);
      entry.url = null;
      image.removeAttribute('src');
      fail(image, entry, new Error('The downloaded image could not be displayed.'));
    };
    image.addEventListener('error', entry.onError);
    image.src = entry.url;
    image.dataset.loaded = 'true';
    entry.phase = 'loaded';
  } catch (error) {
    if (!current(image, entry)) return;
    fail(image, entry, error);
  }
};

const fail = (image, entry, error) => {
  failures.set(image.dataset.privateAttachment, error);
  // Remember failures across DOM repaints without an unbounded session cache.
  if (failures.size > 128) failures.delete(failures.keys().next().value);
  showFailure(image, entry, error);
};

const showFailure = (image, entry, error) => {
  entry.phase = 'error';
  image.dataset.loaded = 'error';
  image.alt = entry.alt ? `${entry.alt} (image unavailable)` : 'Image unavailable';
  const retry = document.createElement('button');
  retry.type = 'button';
  retry.className = 'button small attachment-retry';
  retry.textContent = 'Retry image';
  retry.setAttribute('aria-label', entry.alt ? `Retry image: ${entry.alt}` : 'Retry image');
  retry.title = error.message || 'The image could not be loaded.';
  retry.addEventListener('click', () => {
    if (!current(image, entry)) return;
    if (entry.onError) image.removeEventListener('error', entry.onError);
    failures.delete(image.dataset.privateAttachment);
    images.delete(image);
    delete image.dataset.loaded;
    image.alt = entry.alt;
    retry.remove();
    void loadPrivateAttachments(entry.root, entry.token, entry.options);
  });
  image.after(retry);
  entry.retry = retry;
};

/** Fetch private inline images with bounded parallelism and explicit retries. */
export const loadPrivateAttachments = async (root, token, options = {}) => {
  releasePrivateAttachments(token);
  if (!token) return;
  const waiting = [];
  for (const image of root.querySelectorAll('img[data-private-attachment]')) {
    if (images.has(image) || !image.isConnected) continue;
    const entry = {
      token,
      root,
      options,
      alt: image.alt,
      controller: new AbortController(),
      phase: 'queued',
    };
    waiting.push(
      new Promise((resolve) => {
        entry.resolve = resolve;
      }),
    );
    images.set(image, entry);
    image.dataset.loaded = 'loading';
    const failure = failures.get(image.dataset.privateAttachment);
    if (failure) {
      showFailure(image, entry, failure);
      entry.resolve();
    }
  }
  pump();
  await Promise.all(waiting);
};
