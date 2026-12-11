// End-to-end: the real server, in memory and without a model, driven by a real
// browser. `npx playwright test`. PYTHON names the interpreter, where it is
// not simply `python` -- locally, .venv/bin/python.
import { defineConfig } from '@playwright/test';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const PORT = Number(process.env.ARC_E2E_PORT || 8765);
if (!Number.isInteger(PORT) || PORT < 1024 || PORT > 65535) {
  throw new Error('ARC_E2E_PORT must be an available TCP port between 1024 and 65535.');
}
const localPython = process.platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python';
const python = process.env.PYTHON || (existsSync(resolve(localPython)) ? localPython : 'python');
const chromiumPath = process.env.ARC_E2E_CHROMIUM_PATH;
const postgresTestUrl = process.env.ARC_E2E_DATABASE_URL || '';
if (postgresTestUrl && new URL(postgresTestUrl).pathname !== '/arc_test') {
  throw new Error('Browser database tests require a disposable database named arc_test.');
}
const mongoTestUrl = process.env.ARC_E2E_MONGODB_URL || '';
if (mongoTestUrl) {
  const mongoUrl = new URL(mongoTestUrl);
  if (
    !['mongodb:', 'mongodb+srv:'].includes(mongoUrl.protocol) ||
    mongoUrl.pathname !== '/arc_test' ||
    !['127.0.0.1', 'localhost', '[::1]'].includes(mongoUrl.hostname)
  ) {
    throw new Error(
      'Browser Mongo tests require a loopback MongoDB URL for the disposable arc_test database.',
    );
  }
}

export default defineConfig({
  testDir: 'e2e',
  testMatch: '*.e2e.js',
  // Long flows (two people, an axe scan of every page) run several times slower
  // on a shared CI runner than on a laptop; a hang still fails, just later.
  timeout: process.env.CI ? 90_000 : 30_000,
  retries: process.env.CI ? 1 : 0,
  // Two at most: each worker signs one person up, against a limit of five an hour.
  workers: 2,
  // A laptop's window: the board's cards sit where a person would drag them.
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    trace: 'retain-on-failure',
    viewport: { width: 1440, height: 900 },
    ...(chromiumPath ? { launchOptions: { executablePath: chromiumPath } } : {}),
  },
  webServer: {
    command: `${python} -m uvicorn app.main:app --port ${PORT}`,
    url: `http://127.0.0.1:${PORT}/health`,
    reuseExistingServer: false,
    env: {
      AUTH_SECRET: 'end-to-end-tests-only-not-a-real-secret-0123456789',
      MONGODB_URL: mongoTestUrl,
      MONGODB_DATABASE: mongoTestUrl ? 'arc_test' : 'ai_auto_scrum',
      DATABASE_URL: postgresTestUrl,
      MODEL_PROVIDER: 'anthropic',
      ANTHROPIC_API_KEY: '',
      SCHEDULER_ENABLED: 'false',
      SMTP_HOST: '',
      DESKTOP_MACOS_URL: '',
      DESKTOP_WINDOWS_URL: '',
    },
  },
});
