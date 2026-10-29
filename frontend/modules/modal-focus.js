const OVERLAYS = '.modal-backdrop, .palette-backdrop, .move-sheet-backdrop';
const FOCUSABLE = 'button, input:not([type="hidden"]), textarea, select, a[href], [tabindex]';

/** Keep keyboard focus in a temporary dialog, including after its contents change. */
export const trapModalFocus = (backdrop, { opener = document.activeElement, initial, dismiss }) => {
  const openerId = opener?.id;
  let released = false;
  const isTop = () => [...document.querySelectorAll(OVERLAYS)].at(-1) === backdrop;
  const fields = () =>
    [...backdrop.querySelectorAll(FOCUSABLE)].filter(
      (element) =>
        !element.disabled &&
        element.tabIndex >= 0 &&
        !element.closest('[hidden], [inert]') &&
        ![...ancestors(element, backdrop)].some(
          (parent) => getComputedStyle(parent).display === 'none',
        ) &&
        getComputedStyle(element).display !== 'none' &&
        getComputedStyle(element).visibility !== 'hidden',
    );
  const fallback = backdrop.querySelector('[role="dialog"]') || backdrop;
  if (!fallback.hasAttribute('tabindex')) fallback.tabIndex = -1;
  const focusFirst = () => (fields()[0] || fallback).focus({ preventScroll: true });
  const keepFocus = (event) => {
    if (isTop() && !backdrop.contains(event.target)) focusFirst();
  };
  const keys = (event) => {
    if (!isTop()) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopImmediatePropagation();
      dismiss();
    } else if (event.key === 'Tab') {
      const items = fields();
      const index = items.indexOf(document.activeElement);
      if (
        !items.length ||
        index < 0 ||
        (event.shiftKey ? index === 0 : index === items.length - 1)
      ) {
        event.preventDefault();
        (event.shiftKey ? items.at(-1) || fallback : items[0] || fallback).focus();
      }
    }
  };
  const release = () => {
    if (released) return;
    released = true;
    observer.disconnect();
    document.removeEventListener('keydown', keys, true);
    document.removeEventListener('focusin', keepFocus, true);
    const target = opener?.isConnected
      ? opener
      : openerId
        ? document.getElementById(openerId)
        : null;
    target?.focus({ preventScroll: true });
  };
  const observer = new MutationObserver(() => {
    if (!backdrop.isConnected) release();
  });
  document.addEventListener('keydown', keys, true);
  document.addEventListener('focusin', keepFocus, true);
  observer.observe(document.body, { childList: true });
  (initial || fields()[0] || fallback).focus({ preventScroll: true });
  return release;
};

function* ancestors(element, boundary) {
  for (
    let parent = element.parentElement;
    parent && parent !== boundary;
    parent = parent.parentElement
  )
    yield parent;
}
