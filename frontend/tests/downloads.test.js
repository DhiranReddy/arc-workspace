import { afterEach, expect, test, vi } from 'vitest';

const render = () => {
  document.body.innerHTML = `
    <span id="platform-note"></span>
    <a href="/downloads/macos" data-download="macos" download="Arc-macOS.dmg">Download for macOS (.dmg)</a>
    <p data-download-note="macos"></p>
    <a href="/downloads/windows" data-download="windows" download="Arc-Windows.exe">Download for Windows (.exe)</a>
    <p data-download-note="windows"></p>`;
};

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.resetModules();
  document.body.innerHTML = '';
});

test('download availability uses the shared bounded API request', async () => {
  render();
  const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
    ok: true,
    status: 200,
    headers: new Headers(),
    json: async () => ({ macos: false, windows: true }),
  });

  await import('../downloads.js');
  await vi.waitFor(() =>
    expect(document.querySelector('[data-download="macos"]').getAttribute('aria-disabled')).toBe(
      'true',
    ),
  );

  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(fetchMock.mock.calls[0][0]).toBe('/downloads/availability');
  expect(fetchMock.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
  expect(document.querySelector('[data-download="macos"]').textContent).toBe('Coming soon');
  expect(document.querySelector('[data-download="windows"]').textContent).toBe(
    'Download for Windows (.exe)',
  );
  expect(document.querySelector('[data-download="windows"]').download).toBe('Arc-Windows.exe');
});

test('availability timeout leaves server-rendered download links usable', async () => {
  vi.useFakeTimers();
  render();
  let signal;
  vi.spyOn(globalThis, 'fetch').mockImplementation((_path, options) => {
    signal = options.signal;
    return new Promise(() => {});
  });

  await import('../downloads.js');
  await Promise.resolve();
  await vi.advanceTimersByTimeAsync(15_000);
  await Promise.resolve();

  expect(signal.aborted).toBe(true);
  expect(document.querySelector('[data-download="macos"]').getAttribute('href')).toBe(
    '/downloads/macos',
  );
  expect(document.querySelector('[data-download="macos"]').hasAttribute('aria-disabled')).toBe(
    false,
  );
});
