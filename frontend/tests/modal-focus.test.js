import { beforeEach, expect, test, vi } from 'vitest';
import { trapModalFocus } from '../modules/modal-focus.js';

beforeEach(() => {
  document.body.innerHTML =
    '<button id="opener">Open</button><div class="modal-backdrop"><section role="dialog"><button id="first">First</button><div style="display:none"><button>Hidden</button></div><button disabled>Disabled</button><button id="last">Last</button></section></div>';
  document.querySelector('#opener').focus();
});

const key = (name, shiftKey = false) =>
  document.dispatchEvent(
    new KeyboardEvent('keydown', { key: name, shiftKey, bubbles: true, cancelable: true }),
  );

test('Tab wraps over available controls and outside focus returns to the dialog', () => {
  const backdrop = document.querySelector('.modal-backdrop');
  const release = trapModalFocus(backdrop, { dismiss: vi.fn() });
  expect(document.activeElement.id).toBe('first');
  key('Tab', true);
  expect(document.activeElement.id).toBe('last');
  key('Tab');
  expect(document.activeElement.id).toBe('first');
  document.querySelector('#opener').focus();
  expect(document.activeElement.id).toBe('first');
  backdrop.remove();
  release();
  expect(document.activeElement.id).toBe('opener');
});

test('Escape dismisses only the top overlay', () => {
  const dismiss = vi.fn();
  const backdrop = document.querySelector('.modal-backdrop');
  const release = trapModalFocus(backdrop, { dismiss });
  const confirmation = document.createElement('div');
  confirmation.className = 'modal-backdrop';
  document.body.append(confirmation);
  key('Escape');
  expect(dismiss).not.toHaveBeenCalled();
  confirmation.remove();
  key('Escape');
  expect(dismiss).toHaveBeenCalledOnce();
  backdrop.remove();
  release();
});

test('removal cleans listeners and restores a replaced opener', async () => {
  const backdrop = document.querySelector('.modal-backdrop');
  trapModalFocus(backdrop, { dismiss: vi.fn() });
  const replacement = document.createElement('button');
  replacement.id = 'opener';
  document.querySelector('#opener').replaceWith(replacement);
  backdrop.remove();
  await Promise.resolve();
  expect(document.activeElement).toBe(replacement);
});

test('an empty dialog remains focusable and cannot leak Tab to the workspace', () => {
  const backdrop = document.querySelector('.modal-backdrop');
  const dialog = backdrop.querySelector('[role="dialog"]');
  dialog.innerHTML = '';
  const release = trapModalFocus(backdrop, { dismiss: vi.fn() });
  expect(document.activeElement).toBe(dialog);
  key('Tab');
  expect(document.activeElement).toBe(dialog);
  backdrop.remove();
  release();
});
