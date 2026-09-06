/**
 * Toasts have to survive a repaint.
 *
 * render() replaces the whole body, and every save triggers a sync that
 * repaints a moment later, so a toast appended straight to the document was
 * destroyed before anyone read it.
 */
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { notify, paintToasts } from '../modules/format.js';

beforeEach(() => {
  vi.useFakeTimers();
  document.body.innerHTML = '';
});

afterEach(() => {
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
});

test('a toast survives the body being rewritten', () => {
  notify('Closed. 13 pts delivered.');
  expect(document.querySelectorAll('.toast')).toHaveLength(1);

  document.body.innerHTML = '<div class="app">repainted</div>';
  expect(document.querySelectorAll('.toast')).toHaveLength(0);

  paintToasts(); // What render() calls after rewriting.
  expect(document.querySelector('.toast').textContent).toBe('Closed. 13 pts delivered.');
});

test('several messages stack rather than replacing each other', () => {
  notify('First');
  notify('Second');
  expect([...document.querySelectorAll('.toast')].map((el) => el.textContent)).toEqual([
    'First',
    'Second',
  ]);
});

test('each toast clears on its own timer', () => {
  notify('First');
  vi.advanceTimersByTime(2000);
  notify('Second');

  vi.advanceTimersByTime(2100); // First expires, second still has time.
  expect([...document.querySelectorAll('.toast')].map((el) => el.textContent)).toEqual(['Second']);

  vi.advanceTimersByTime(2000);
  expect(document.querySelector('#toasts')).toBeNull();
});

test('a hostile message cannot inject markup', () => {
  notify('<img src=x onerror=alert(1)>');
  expect(document.querySelector('img')).toBeNull();
  expect(document.querySelector('.toast').textContent).toBe('<img src=x onerror=alert(1)>');
});
