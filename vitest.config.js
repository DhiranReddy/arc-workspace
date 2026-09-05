export default {
  test: {
    environment: 'jsdom',
    include: ['frontend/**/*.test.js'],
    setupFiles: ['frontend/tests/setup.js'],
    restoreMocks: true,
  },
};
