import { apiRequest } from './modules/api.js';
import { apiUrl } from './modules/api-origin.js';
import { SYNC_TIMEOUT_MS } from './modules/request.js';

for (const name of ['macos', 'windows'])
  document
    .querySelector(`[data-download="${name}"]`)
    ?.setAttribute('href', apiUrl(`/downloads/${name}`));

const platform = /Mac/i.test(navigator.platform)
  ? 'mac'
  : /Win/i.test(navigator.platform)
    ? 'windows'
    : '';
if (platform) {
  document.querySelector(`[data-platform="${platform}"]`)?.classList.add('recommended');
  document.querySelector('#platform-note').textContent =
    platform === 'mac'
      ? 'Arc for Mac is recommended for this computer.'
      : 'Arc for Windows is recommended for this computer.';
}

const cards = ['macos', 'windows'];
const status = document.querySelector('#download-availability');
const message = document.querySelector('#download-availability-message');
const retry = document.querySelector('#retry-download-availability');
const disable = (name, label, note) => {
  const link = document.querySelector(`[data-download="${name}"]`);
  const noteElement = document.querySelector(`[data-download-note="${name}"]`);
  if (!link) return;
  link.setAttribute('aria-disabled', 'true');
  link.textContent = label;
  link.onclick = (event) => event.preventDefault();
  if (noteElement) noteElement.textContent = note;
};

const checkAvailability = async () => {
  if (retry) {
    retry.disabled = true;
    retry.textContent = 'Checking…';
  }
  if (status) status.hidden = false;
  if (message) message.textContent = 'Checking published installers…';
  try {
    const availability = await apiRequest('/downloads/availability', {
      timeoutMs: SYNC_TIMEOUT_MS,
      headers: { Accept: 'application/json' },
    });
    for (const name of cards) {
      const available = Boolean(availability[name]);
      const link = document.querySelector(`[data-download="${name}"]`);
      if (!link) continue;
      if (available) {
        link.removeAttribute('aria-disabled');
        link.onclick = null;
        link.textContent =
          name === 'macos' ? 'Download for macOS (.dmg)' : 'Download for Windows (.exe)';
      } else {
        disable(name, 'Coming soon', 'Signed installer has not been published yet');
      }
    }
    if (status) status.hidden = true;
    if (retry) retry.hidden = true;
  } catch {
    if (message)
      message.textContent =
        'Installer availability could not be checked. The download links will report if a file is not published.';
    if (retry) retry.hidden = false;
  } finally {
    if (retry) {
      retry.disabled = false;
      retry.textContent = 'Retry';
    }
  }
};

retry?.addEventListener('click', checkAvailability);
checkAvailability();
