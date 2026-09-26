/**
 * Notifications from the operating system, for the bell's news.
 *
 * In the desktop app they go through Tauri, which the app's window exposes as
 * window.__TAURI__; in a browser, or an installed web app, through the web's
 * Notification API. Either way nothing is shown until the person turns it on.
 */
const tauri = () => window.__TAURI__?.notification;

export const nativeSupported = () => Boolean(tauri() || 'Notification' in window);

export const askForNative = async () => {
  if (tauri()) {
    if (await tauri().isPermissionGranted()) return true;
    return (await tauri().requestPermission()) === 'granted';
  }
  if (!('Notification' in window)) return false;
  return (await Notification.requestPermission()) === 'granted';
};

export const showNative = (title, body, onOpen) => {
  if (tauri()) {
    tauri().sendNotification({ title, body });
    return;
  }
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  const shown = new Notification(title, { body });
  shown.onclick = () => {
    window.focus();
    onOpen();
    shown.close();
  };
};
