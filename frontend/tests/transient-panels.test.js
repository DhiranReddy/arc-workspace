import { beforeEach, afterEach, expect, test, vi } from 'vitest';
import { bindTransientPanels } from '../modules/transient-panels.js';

let dismissInbox;
const key = (key, shiftKey = false) =>
  document.activeElement.dispatchEvent(
    new KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true }),
  );
beforeEach(() => {
  document.body.innerHTML = `<button id="outside">Outside</button><aside class="sidebar"><button aria-current="page" id="desktop-current">Current page</button></aside><div class="inbox"><button id="inbox">Inbox</button><section class="inbox-panel"><button id="read">Read</button></section></div><details class="mobile-more"><summary>More</summary><div><button id="first">Page</button><button id="last">Switch project</button></div></details>`;
  vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([{ width: 20, height: 20 }]);
  dismissInbox = vi.fn();
  bindTransientPanels({ dismissInbox });
});
afterEach(() => {
  document.body.innerHTML = '';
  bindTransientPanels({ dismissInbox });
});

test('Escape closes More and restores its trigger without dismissing the inbox beneath', () => {
  const more = document.querySelector('.mobile-more');
  more.open = true;
  document.querySelector('#last').focus();
  key('Escape');
  expect(more.open).toBe(false);
  expect(document.activeElement).toBe(more.querySelector('summary'));
  expect(dismissInbox).not.toHaveBeenCalled();
});

test('More loops keyboard navigation in both directions', () => {
  const more = document.querySelector('.mobile-more');
  more.open = true;
  document.querySelector('#last').focus();
  key('Tab');
  expect(document.activeElement).toBe(more.querySelector('summary'));
  key('Tab', true);
  expect(document.activeElement.id).toBe('last');
});

test('widening closes hidden mobile navigation and transfers its keyboard focus', () => {
  const more = document.querySelector('.mobile-more');
  more.open = true;
  document.querySelector('#last').focus();
  vi.stubGlobal('innerWidth', 1100);
  window.dispatchEvent(new Event('resize'));
  expect(more.open).toBe(false);
  expect(document.activeElement.id).toBe('desktop-current');
  vi.unstubAllGlobals();
});

test('outside pointer dismisses More, but inbox waits until the clicked action runs', () => {
  const more = document.querySelector('.mobile-more');
  more.open = true;
  const outside = document.querySelector('#outside');
  outside.dispatchEvent(new Event('pointerdown', { bubbles: true }));
  expect(more.open).toBe(false);
  expect(dismissInbox).not.toHaveBeenCalled();
  const action = vi.fn();
  outside.onclick = action;
  outside.click();
  expect(action).toHaveBeenCalledOnce();
  expect(dismissInbox).toHaveBeenCalledWith(false);
  expect(action.mock.invocationCallOrder[0]).toBeLessThan(dismissInbox.mock.invocationCallOrder[0]);
});

test('rebinding after a sync leaves one inbox dismiss handler, and Escape requests focus restoration', () => {
  bindTransientPanels({ dismissInbox });
  document.querySelector('#inbox').focus();
  key('Escape');
  expect(dismissInbox).toHaveBeenCalledExactlyOnceWith(true);
});

test('an open confirmation or dialog owns dismissal, not the controls underneath', () => {
  const modal = document.createElement('div');
  modal.className = 'modal-backdrop';
  document.body.append(modal);
  document.querySelector('#outside').focus();
  key('Escape');
  document.querySelector('#outside').click();
  expect(dismissInbox).not.toHaveBeenCalled();
});
