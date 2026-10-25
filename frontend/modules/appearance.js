import { state } from './state.js';
import { apiRequest } from './api.js';
import { notify } from './format.js';

let account;
const current = () => {
  if (account?.token !== state.token) {
    account = { token: state.token, revision: 0, pending: 0, tail: Promise.resolve() };
  }
  return account;
};
export const appearanceSnapshot = () => {
  const item = current();
  return { account: item, revision: item.revision, writing: item.pending > 0 };
};
export const applyAppearance = (appearance, snapshot) => {
  const item = current();
  if (
    snapshot.account !== item ||
    snapshot.revision !== item.revision ||
    snapshot.writing ||
    item.pending
  )
    return;
  // No DB preference yet: retain the existing device choice (light by default).
  if (['light', 'dark'].includes(appearance?.theme)) {
    document.documentElement.dataset.theme = appearance.theme;
  }
};
export const saveAppearance = (theme) => {
  if (!state.token) return;
  const item = current(),
    revision = ++item.revision;
  item.pending++;
  // Serialize rapid toggles so the final choice, not the last network response,
  // wins in PostgreSQL. Account changes cannot send queued old-account writes.
  item.tail = item.tail
    .then(async () => {
      if (item !== current()) return;
      const saved = await apiRequest(
        '/auth/me/appearance',
        {
          method: 'PUT',
          body: JSON.stringify({ theme }),
        },
        item.token,
      );
      if (item === current() && revision === item.revision && state.workspaceData?.workspace) {
        state.workspaceData.workspace.appearance = saved;
      }
    })
    .catch(() => {
      if (item === current() && revision === item.revision) {
        notify('Theme changed on this device, but could not sync to your account. Try again.');
      }
    })
    .finally(() => {
      item.pending--;
    });
  return item.tail;
};
