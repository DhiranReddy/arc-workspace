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
    testTimeout: 15_000,
  },
};
