import { apiRequest } from './api.js';
import { notify } from './format.js';

const pending = new Map();
const target = (entry) => {
  if (!entry.here() || (entry.editor && !entry.editor.isConnected)) return null;
  const field = entry.field.isConnected
    ? entry.field
    : entry.field.id
      ? document.getElementById(entry.field.id)
      : null;
  return field?.isConnected ? field : null;
};
const remove = (entry) => {
  if (pending.get(entry.key) === entry) pending.delete(entry.key);
  entry.controller?.abort();
  entry.file = null;
  entry.status?.remove();
};

export const cancelPastedImages = () => {
  for (const entry of pending.values()) remove(entry);
};

/** Called after a repaint, once retained editors have been put back. */
export const refreshPastedImages = () => {
  for (const entry of pending.values()) {
    if (!target(entry)) remove(entry);
    else paint(entry);
  }
};

export const pendingPastedImage = (root) =>
  [...pending.values()].some((entry) => {
    const field = target(entry);
    return field && (field === root || root?.contains(field));
  });

const paint = (entry) => {
  const field = target(entry);
  if (!field) return;
  if (
    entry.status?.isConnected &&
    entry.status.previousElementSibling === field &&
    entry.paintedBusy === entry.busy &&
    entry.paintedError === entry.error
  )
    return;
  entry.status?.remove();
  const status = document.createElement('div');
  status.className = 'paste-upload-status';
  status.setAttribute('role', 'status');
  const message = document.createElement('p');
  message.textContent = entry.busy
    ? 'Attaching image… Finish or dismiss this upload before saving.'
    : entry.error;
  status.append(message);
  if (!entry.busy) {
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'button small';
    retry.textContent = 'Retry same image';
    retry.onclick = () => {
      if (target(entry) && pending.get(entry.key) === entry) void send(entry);
    };
    status.append(retry);
  }
  const dismiss = document.createElement('button');
  dismiss.type = 'button';
  dismiss.className = 'button small';
  dismiss.textContent = 'Dismiss upload';
  dismiss.onclick = () => {
    remove(entry);
    field.focus();
    notify('Upload dismissed. An image already saved on the server is not deleted.');
  };
  status.append(dismiss);
  field.after(status);
  entry.status = status;
  entry.paintedBusy = entry.busy;
  entry.paintedError = entry.error;
};

const send = async (entry) => {
  if (entry.busy || !target(entry) || pending.get(entry.key) !== entry) return;
  entry.busy = true;
  entry.controller = new AbortController();
  paint(entry);
  try {
    const saved = await apiRequest(
      `/projects/${entry.projectId}/attachments`,
      {
        method: 'POST',
        body: entry.file,
        headers: { 'Content-Type': entry.file.type },
        signal: entry.controller.signal,
      },
      entry.token,
    );
    if (pending.get(entry.key) !== entry) return;
    const field = target(entry);
    if (!field) {
      remove(entry);
      return;
    }
    if (!/^\/attachments\/[0-9a-f-]{36}$/.test(saved?.url || ''))
      throw new Error('The image upload could not be confirmed. Retry the same image.');
    const unchanged = field.value === entry.before;
    const start = unchanged ? entry.at : (field.selectionStart ?? field.value.length);
    const end = unchanged ? entry.end : (field.selectionEnd ?? start);
    const markdown = `![image](${saved.url})`;
    field.value = `${field.value.slice(0, start)}${markdown}${field.value.slice(end)}`;
    field.setSelectionRange(start + markdown.length, start + markdown.length);
    field.dispatchEvent(new Event('input', { bubbles: true }));
    remove(entry);
  } catch (error) {
    if (pending.get(entry.key) !== entry) return;
    if (!target(entry)) {
      remove(entry);
      return;
    }
    entry.error = `${error.message || 'Image upload not confirmed.'} Retry the same image or dismiss it. Selected images stay only in this page’s memory.`;
  } finally {
    entry.busy = false;
    if (pending.get(entry.key) === entry) paint(entry);
  }
};

export const pasteImageUpload = (event, { here, projectId, token }) => {
  const file = [...(event.clipboardData?.items || [])]
    .find((item) => item.type.startsWith('image/'))
    ?.getAsFile();
  if (!file || !projectId) return;
  event.preventDefault();
  const field = event.currentTarget;
  const editor = field.closest('.modal-backdrop');
  const key = field.id || field;
  if (pending.has(key)) return notify('Finish or dismiss the pending image upload first.');
  if (!file.size || file.size > 5 * 1024 * 1024)
    return notify('Images must be non-empty and no larger than 5 MB.');
  if (pending.size >= 4)
    return notify('Finish or dismiss a pending image first (up to four at once).');
  const entry = {
    key,
    field,
    editor,
    here,
    projectId,
    token,
    file,
    before: field.value,
    at: field.selectionStart ?? field.value.length,
    end: field.selectionEnd ?? field.value.length,
    busy: false,
  };
  pending.set(key, entry);
  void send(entry);
};
