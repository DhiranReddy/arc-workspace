// Each render replaces these controls. Remove the old document/window listeners
// before binding the new ones so background sync never accumulates handlers.
let cleanups = [];
export const bindTransientPanels = ({ dismissInbox }) => {
  for (const cleanup of cleanups) cleanup();
  cleanups = [];
  const more = document.querySelector('.mobile-more');
  const inbox = document.querySelector('.inbox-panel');
  if (!more && !inbox) return;
  const listen = (target, type, handler) => {
    target.addEventListener(type, handler);
    cleanups.push(() => target.removeEventListener(type, handler));
  };
  const summary = more?.querySelector('summary');
  const closeMore = (restoreFocus = false) => {
    if (!more?.open) return;
    more.open = false;
    summary.setAttribute('aria-expanded', 'false');
    if (restoreFocus) summary.focus({ preventScroll: true });
  };
  const modalOpen = () => document.querySelector('.modal-backdrop, .palette-backdrop');
  listen(document, 'pointerdown', (event) => {
    if (modalOpen()) return;
    if (more?.open && !more.contains(event.target)) closeMore();
  });
  listen(document, 'click', (event) => {
    // Dismiss after the target's action: repainting on pointerdown would
    // detach the clicked control before its click could be delivered.
    if (inbox?.isConnected && !modalOpen() && !event.target.closest('.inbox')) dismissInbox(false);
  });
  listen(document, 'keydown', (event) => {
    if (modalOpen()) return;
    if (more?.open) {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        closeMore(true);
      } else if (event.key === 'Tab') {
        const fields = [summary, ...more.querySelectorAll('button:not(:disabled), a[href]')].filter(
          (element) => element.getClientRects().length,
        );
        const first = fields[0],
          last = fields.at(-1);
        if (
          event.shiftKey &&
          (document.activeElement === first || !more.contains(document.activeElement))
        ) {
          event.preventDefault();
          last?.focus();
        } else if (
          !event.shiftKey &&
          (document.activeElement === last || !more.contains(document.activeElement))
        ) {
          event.preventDefault();
          first?.focus();
        }
      }
    } else if (inbox && event.key === 'Escape') {
      event.preventDefault();
      dismissInbox(true);
    }
  });
  if (more) {
    // Stable identities let the shared renderer retain an open menu and its
    // keyboard focus during background workspace synchronization.
    more.id = 'mobile-more';
    summary.id = 'mobile-more-toggle';
    const sheet = more.querySelector('.mobile-more-sheet');
    if (sheet) {
      sheet.id = 'mobile-navigation-sheet';
      summary.setAttribute('aria-controls', sheet.id);
    }
    summary.setAttribute('aria-expanded', String(more.open));
    listen(more, 'toggle', () => summary.setAttribute('aria-expanded', String(more.open)));
    listen(window, 'resize', () => {
      if (window.innerWidth <= 900 || !more.open) return;
      const hadFocus = more.contains(document.activeElement);
      closeMore();
      if (hadFocus)
        (
          document.querySelector('.sidebar [aria-current="page"]') ||
          document.getElementById('project-switch')
        )?.focus({ preventScroll: true });
    });
  }
};
