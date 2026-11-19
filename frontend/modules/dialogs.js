import { html } from './format.js';

let active = null;

/** Cancel is the default. Dismissed or detached dialogs never approve work. */
export const confirmAction = ({
  title,
  description,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  details = [],
  icon = '',
  danger = false,
}) => {
  if (active) return Promise.resolve(false);
  const doc = document;
  const opener = doc.activeElement;
  const openerId = opener?.id;
  const wasLocked = doc.body.classList.contains('modal-locked');
  const backdrop = doc.createElement('div');
  backdrop.className = 'modal-backdrop confirmation-backdrop';
  backdrop.id = 'confirmation';
  backdrop.innerHTML = `<section class="modal confirmation-card" role="alertdialog" aria-modal="true" aria-labelledby="confirmation-title" aria-describedby="confirmation-description${details.length ? ' confirmation-details' : ''}">
    ${icon ? `<div class="confirmation-icon" aria-hidden="true">${icon}</div>` : ''}
    <p class="eyebrow">Please confirm</p><h2 id="confirmation-title">${html(title)}</h2>
    <p id="confirmation-description">${html(description)}</p>
    ${details.length ? `<ul class="confirmation-details" id="confirmation-details">${details.map((detail) => `<li>${html(detail)}</li>`).join('')}</ul>` : ''}
    <div class="modal-actions"><button type="button" class="close" id="confirmation-cancel">${html(cancelLabel)}</button><button type="button" class="button ${danger ? 'danger' : 'dark'}" id="confirmation-accept">${html(confirmLabel)}</button></div>
  </section>`;
  const cancel = backdrop.querySelector('#confirmation-cancel');
  const accept = backdrop.querySelector('#confirmation-accept');
  return new Promise((resolve) => {
    active = backdrop;
    const blocked = new Set();
    let closed = false;
    const shield = () => {
      for (const element of [...blocked]) if (!element.isConnected) blocked.delete(element);
      for (const element of doc.body.children) {
        if (element === backdrop || element.inert || element.tagName === 'SCRIPT') continue;
        element.inert = true;
        blocked.add(element);
      }
    };
    const close = (approved) => {
      if (closed) return;
      closed = true;
      observer.disconnect();
      doc.removeEventListener('keydown', keys, true);
      doc.removeEventListener('focusin', keepFocus, true);
      for (const element of blocked) element.inert = false;
      doc.body.classList.toggle('modal-locked', wasLocked);
      backdrop.remove();
      active = null;
      const restoredOpener = opener?.isConnected
        ? opener
        : openerId
          ? doc.getElementById(openerId)
          : null;
      restoredOpener?.focus();
      resolve(approved);
    };
    const keepFocus = (event) => {
      if (backdrop.isConnected && !backdrop.contains(event.target)) cancel.focus();
    };
    const keys = (event) => {
      if (!backdrop.isConnected) {
        close(false);
        return;
      }
      event.stopImmediatePropagation();
      if (event.key === 'Escape') {
        event.preventDefault();
        close(false);
      }
      if (event.key === 'Tab') {
        event.preventDefault();
        (doc.activeElement === cancel ? accept : cancel).focus();
      }
    };
    const observer = new MutationObserver(() => {
      if (!backdrop.isConnected) close(false);
      else shield();
    });
    cancel.onclick = () => close(false);
    accept.onclick = () => close(true);
    backdrop.onclick = (event) => {
      if (event.target === backdrop) close(false);
    };
    doc.body.append(backdrop);
    doc.body.classList.add('modal-locked');
    shield();
    observer.observe(doc.body, { childList: true });
    doc.addEventListener('keydown', keys, true);
    doc.addEventListener('focusin', keepFocus, true);
    cancel.focus();
  });
};
