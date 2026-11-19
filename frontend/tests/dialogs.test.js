import { beforeEach, expect, test } from 'vitest';
import { confirmAction } from '../modules/dialogs.js';

beforeEach(() => {
  document.body.innerHTML = '<button id="opener">Open</button><main>Workspace</main>';
  document.querySelector('#opener').focus();
});
const options = { title: 'Are you sure?', description: 'Nothing happens until you confirm.' };

test('cancel, Escape and backdrop dismiss without approving and restore focus', async () => {
  for (const dismiss of [
    () => document.querySelector('#confirmation-cancel').click(),
    () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
    () => document.querySelector('#confirmation').click(),
  ]) {
    const pending = confirmAction(options);
    expect(document.activeElement.id).toBe('confirmation-cancel');
    expect(document.querySelector('main').inert).toBe(true);
    expect(document.body.classList.contains('modal-locked')).toBe(true);
    dismiss();
    expect(await pending).toBe(false);
    expect(document.querySelector('main').inert).toBe(false);
    expect(document.body.classList.contains('modal-locked')).toBe(false);
    expect(document.activeElement.id).toBe('opener');
  }
});

test('focus remains inside and only explicit approval returns true', async () => {
  const pending = confirmAction(options);
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
  expect(document.activeElement.id).toBe('confirmation-accept');
  document.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true }),
  );
  expect(document.activeElement.id).toBe('confirmation-cancel');
  document.querySelector('#opener').focus();
  expect(document.activeElement.id).toBe('confirmation-cancel');
  document.querySelector('#confirmation-accept').click();
  expect(await pending).toBe(true);
});

test('a detached dialog cancels and cleans up its keyboard and inert state', async () => {
  const pending = confirmAction(options);
  document.querySelector('#confirmation').remove();
  expect(await pending).toBe(false);
  expect(document.querySelector('main').inert).toBe(false);
  const next = confirmAction(options);
  document.querySelector('#confirmation-cancel').click();
  expect(await next).toBe(false);
});

test('copy is escaped, and a second request cannot approve the first action', async () => {
  const pending = confirmAction({
    ...options,
    title: '<script>bad()</script>',
    details: ['<img src=x onerror=bad()>'],
  });
  expect(document.querySelector('#confirmation script')).toBeNull();
  expect(document.querySelector('#confirmation img')).toBeNull();
  expect(await confirmAction(options)).toBe(false);
  document.querySelector('#confirmation-accept').click();
  expect(await pending).toBe(true);
});

test('dismissal restores the opener after a background repaint replaces its node', async () => {
  const pending = confirmAction(options);
  const replacement = document.createElement('button');
  replacement.id = 'opener';
  replacement.textContent = 'Open';
  document.querySelector('#opener').replaceWith(replacement);
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  expect(await pending).toBe(false);
  expect(document.activeElement).toBe(replacement);
});
