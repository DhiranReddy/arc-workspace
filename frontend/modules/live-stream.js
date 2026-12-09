import { apiUrl } from './api-origin.js';

export const LIVE_HEADER_TIMEOUT_MS = 15_000;
export const LIVE_IDLE_TIMEOUT_MS = 45_000;

const wait = (milliseconds, signal) =>
  new Promise((resolve) => {
    if (signal.aborted) return resolve(false);
    const finish = (completed) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', cancelled);
      resolve(completed);
    };
    const timer = setTimeout(() => finish(true), milliseconds);
    const cancelled = () => finish(false);
    signal.addEventListener('abort', cancelled, { once: true });
  });

const nextChunk = (reader, controller) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      controller.abort();
      reject(new Error('The live connection stopped sending events.'));
    }, LIVE_IDLE_TIMEOUT_MS);
    reader
      .read()
      .then(resolve, reject)
      .finally(() => clearTimeout(timer));
  });

const retryAfter = (response) => {
  const value = response.headers?.get?.('Retry-After')?.trim();
  if (!value) return 15_000;
  if (/^\d+$/.test(value)) return Math.min(Number(value) * 1000, 60_000);
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.min(Math.max(date - Date.now(), 0), 60_000) : 15_000;
};

/** Maintain one cancellable project event stream without exposing the bearer token in a URL. */
export const listenToProjectEvents = async ({
  projectId,
  token,
  signal,
  onChange,
  onConnected = () => {},
  fetchImpl = globalThis.fetch,
}) => {
  // The server ends every stream after 30 seconds and the page reconnects at
  // once. Reporting each of those as a disconnect flickered "Connecting…"
  // twice a minute, so only a change in state is reported.
  let shown = false;
  const show = (live) => {
    if (live === shown) return;
    shown = live;
    onConnected(live);
  };
  while (!signal.aborted) {
    const requestController = new AbortController();
    const stopRequest = () => requestController.abort();
    signal.addEventListener('abort', stopRequest, { once: true });
    let headerTimer;
    let reader;
    let ended = false;
    let retryDelay = 5_000;

    try {
      headerTimer = setTimeout(() => requestController.abort(), LIVE_HEADER_TIMEOUT_MS);
      const response = await fetchImpl(apiUrl(`/projects/${projectId}/events`), {
        credentials: 'include',
        headers: { Authorization: `Bearer ${token}` },
        signal: requestController.signal,
      });
      clearTimeout(headerTimer);
      headerTimer = undefined;
      if (!response.ok || !response.body) {
        retryDelay = retryAfter(response);
        throw new Error('The live connection is not available.');
      }

      reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      show(true);
      while (!signal.aborted) {
        const { value, done } = await nextChunk(reader, requestController);
        if (done) {
          ended = true;
          break;
        }
        buffer += decoder.decode(value, { stream: true });
        const blocks = buffer.split(/\r?\n\r?\n/);
        buffer = blocks.pop() || '';
        for (const block of blocks) {
          if (block.split(/\r?\n/).some((line) => line === 'data: changed')) onChange();
        }
      }
    } catch {
      // Abort, header deadlines and idle deadlines all leave through this path.
    } finally {
      clearTimeout(headerTimer);
      signal.removeEventListener('abort', stopRequest);
      if (!requestController.signal.aborted) requestController.abort();
      if (reader) {
        try {
          await reader.cancel();
        } catch {
          // The request may already have closed its body.
        }
      }
      // A clean end is the planned reconnect: stay shown as live through it.
      if (!ended || signal.aborted) show(false);
    }

    if (signal.aborted) return;
    if (!(await wait(ended ? 250 : retryDelay, signal))) return;
  }
};
