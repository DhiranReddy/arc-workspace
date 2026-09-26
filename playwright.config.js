// End-to-end: the real server, in memory and without a model, driven by a real
// browser. `npx playwright test`. PYTHON names the interpreter, where it is
// not simply `python` -- locally, .venv/bin/python.
import { defineConfig } from '@playwright/test';

const PORT = 8765;

export default defineConfig({
  testDir: 'e2e',
  testMatch: '*.e2e.js',
  timeout: 30_000,
  retries: process.env.CI ? 1 : 0,
  // Two at most: each worker signs one person up, against a limit of five an hour.
  workers: 2,
  use: { baseURL: `http://127.0.0.1:${PORT}`, trace: 'retain-on-failure' },
  webServer: {
    command: `${process.env.PYTHON || 'python'} -m uvicorn app.main:app --port ${PORT}`,
    url: `http://127.0.0.1:${PORT}/health`,
    reuseExistingServer: false,
    env: {
      AUTH_SECRET: 'end-to-end-tests-only-not-a-real-secret-0123456789',
      MONGODB_URL: '',
      MODEL_PROVIDER: 'anthropic',
      ANTHROPIC_API_KEY: '',
      SCHEDULER_ENABLED: 'false',
    },
  },
});
