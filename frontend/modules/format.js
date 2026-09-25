// Presentation helpers with no knowledge of the workspace.

/**
 * A day as YYYY-MM-DD where the person is.
 *
 * toISOString() gives the UTC date, which is yesterday or tomorrow for part of
 * every day in most of the world: the calendar marked the wrong "today", and a
 * sprint could read as finished in the evening before it had.
 */
export const localDay = (at = new Date()) => {
  const shifted = new Date(at.getTime() - at.getTimezoneOffset() * 60000);
  return shifted.toISOString().slice(0, 10);
};
export const uid = (prefix) => `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
export const initials = (name) =>
  name
    .split(' ')
    .map((word) => word[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();
export const html = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (character) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' })[character],
  );
/**
 * Toasts, held in a list rather than loose in the document.
 *
 * render() replaces the whole body, so a toast appended directly to it was
 * destroyed by the next repaint -- which the sync after every save triggers a
 * moment later. Every confirmation in the product was flashing and vanishing.
 */
const toasts = [];

export const paintToasts = () => {
  let host = document.querySelector('#toasts');
  if (!toasts.length) {
    host?.remove();
    return;
  }
  if (!host) {
    host = document.createElement('div');
    host.id = 'toasts';
    host.setAttribute('role', 'status');
    host.setAttribute('aria-live', 'polite');
    document.body.append(host);
  }
  host.innerHTML = toasts
    .map((toast) => `<div class="toast">${html(toast.message)}</div>`)
    .join('');
};

export const notify = (message) => {
  const toast = { id: uid('toast'), message };
  toasts.push(toast);
  paintToasts();
  setTimeout(() => {
    const index = toasts.indexOf(toast);
    if (index > -1) toasts.splice(index, 1);
    paintToasts();
  }, 4000);
};
