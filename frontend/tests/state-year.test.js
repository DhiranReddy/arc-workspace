import { expect, test } from 'vitest';
import { state } from '../modules/state.js';

test('Sprint History opens on the current year', () => {
  expect(state.year).toBe(new Date().getFullYear());
});
