import { beforeEach, expect, test, vi } from 'vitest';

import { persistKeys, persistRaw, rawStorage, storage } from '../modules/storage.js';

beforeEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

test('storage falls back when browser reads are unavailable', () => {
  vi.spyOn(localStorage, 'getItem').mockImplementation(() => {
    throw new DOMException('denied', 'SecurityError');
  });

  expect(storage('project', null)).toBeNull();
  expect(rawStorage('token')).toBe('');
});

test('cache and token writes do not interrupt successful server work', () => {
  vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
    throw new DOMException('full', 'QuotaExceededError');
  });

  expect(() => persistKeys({ project: { id: 'p1' } }, ['project'])).not.toThrow();
  expect(() => persistRaw('token', 'secret')).not.toThrow();
});

test('removing a token is safe when browser storage is unavailable', () => {
  vi.spyOn(localStorage, 'removeItem').mockImplementation(() => {
    throw new DOMException('denied', 'SecurityError');
  });

  expect(() => persistRaw('token', '')).not.toThrow();
});
