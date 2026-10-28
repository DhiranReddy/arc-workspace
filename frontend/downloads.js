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

const markUnavailable = (name) => {
  const link = document.querySelector(`[data-download="${name}"]`);
  const note = document.querySelector(`[data-download-note="${name}"]`);
  if (!link) return;
  link.setAttribute('aria-disabled', 'true');
  link.textContent = 'Coming soon';
  link.addEventListener('click', (event) => event.preventDefault());
  if (note) note.textContent = 'Signed installer has not been published yet';
};

fetch('/downloads/availability', { headers: { Accept: 'application/json' } })
  .then((response) => {
    if (!response.ok) throw new Error('availability unavailable');
    return response.json();
  })
  .then((availability) => {
    if (!availability.macos) markUnavailable('macos');
    if (!availability.windows) markUnavailable('windows');
  })
  .catch(() => {
    // Keep server-rendered download links usable if this optional enhancement
    // cannot load; the redirect endpoints still fail closed when unconfigured.
  });
