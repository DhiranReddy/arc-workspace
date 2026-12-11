export default {
  test: {
    environment: 'jsdom',
    include: ['frontend/**/*.test.js'],
    setupFiles: ['frontend/tests/setup.js'],
    restoreMocks: true,
    // Most files boot the complete browser application. Letting Vitest create a
    // worker per CPU oversubscribes CI runners and turns the default five-second
    // timeout into random failures even though the same workflows pass alone.
    maxWorkers: 4,
    minWorkers: 1,
    // The longest full-app flows (epics, timer) take ~4s alone and ~15s on a
    // shared CI runner, and setup hooks boot the same app; 30s leaves headroom without hiding a real hang.
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
};
