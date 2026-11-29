import { apiUrl } from './api-origin.js';

const MAX_STREAM_CHARS = 1_000_000;

/** Read the checked SSE answer with one deadline covering headers and body. */
export const assistantStream = async (
  path,
  payload,
  token,
  { signal, onText, timeoutMs = 90_000 } = {},
) => {
  const controller = new AbortController();
  let timedOut = false,
    reader;
  const interrupted = () =>
    Object.assign(
      new Error(
        timedOut
          ? 'The answer timed out. Ask again when you are ready.'
          : 'Generation stopped. This answer is incomplete.',
      ),
      { name: timedOut ? 'TimeoutError' : 'AbortError' },
    );
  if (signal?.aborted) throw interrupted();
  const forward = () => controller.abort();
  let rejectAbort;
  const abort = new Promise((_, reject) => {
    rejectAbort = () => reject(interrupted());
    controller.signal.addEventListener('abort', rejectAbort, { once: true });
  });
  signal?.addEventListener('abort', forward, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  try {
    return await Promise.race([
      abort,
      (async () => {
        let response;
        try {
          response = await fetch(apiUrl(path), {
            method: 'POST',
            credentials: 'include',
            signal: controller.signal,
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            body: JSON.stringify(payload),
          });
        } catch {
          throw new Error('Could not reach the server. Check your connection and try again.');
        }
        if (controller.signal.aborted) {
          response.body?.cancel().catch(() => {});
          throw interrupted();
        }
        if (!response.ok || !response.body) {
          const body = await response.json().catch(() => null);
          throw new Error(body?.detail || 'The answer could not be started. Try again.');
        }
        reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '',
          total = 0;
        try {
          for (;;) {
            const { value, done } = await reader.read();
            if (controller.signal.aborted) throw interrupted();
            if (done) throw new Error('The answer was cut off. Ask again when you are ready.');
            const text = decoder.decode(value, { stream: true });
            total += text.length;
            if (total > MAX_STREAM_CHARS)
              throw new Error('The answer exceeded its size limit. Ask a narrower question.');
            buffer += text;
            let boundary;
            while ((boundary = /\r?\n\r?\n/.exec(buffer))) {
              const event = buffer.slice(0, boundary.index);
              buffer = buffer.slice(boundary.index + boundary[0].length);
              const data = event
                .split(/\r?\n/)
                .filter((line) => line.startsWith('data:'))
                .map((line) => line.slice(5).trimStart())
                .join('\n');
              if (!data) continue;
              let message;
              try {
                message = JSON.parse(data);
              } catch {
                throw new Error('The answer could not be read. Ask again.');
              }
              if (message?.done) {
                if (
                  typeof message.done.answer !== 'string' ||
                  !Array.isArray(message.done.actions) ||
                  !Array.isArray(message.done.sources)
                )
                  throw new Error('The final answer could not be confirmed. Ask again.');
                return message.done;
              }
              if (typeof message?.text === 'string') onText?.(message.text);
            }
          }
        } finally {
          reader.cancel().catch(() => {});
        }
      })(),
    ]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', forward);
    controller.signal.removeEventListener('abort', rejectAbort);
    controller.abort();
    reader?.cancel().catch(() => {});
  }
};
