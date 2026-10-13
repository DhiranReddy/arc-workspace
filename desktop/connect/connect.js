import { emailProfile, entryShell } from './entry.js';

const invoke = window.__TAURI__?.core?.invoke;
let saved = '';
let attempt = 0;
let email = '';
document.body.innerHTML = entryShell(
  `
  <section id="opening" hidden aria-labelledby="opening-title">
    <div class="entry-progress" aria-hidden="true"></div><p class="entry-kicker">Welcome back</p>
    <h1 id="opening-title">Opening your workspace.</h1>
    <p id="opening-where" class="entry-description" role="status">Just a moment…</p>
    <button type="button" class="entry-secondary" id="opening-change">Choose another workspace</button>
  </section>
  <section id="offline" hidden aria-labelledby="offline-title">
    <p class="entry-kicker">Let’s reconnect</p><h1 id="offline-title">We couldn’t connect.</h1>
    <p class="entry-description"><strong id="offline-where"></strong><br /><span id="offline-detail"></span></p>
    <button type="button" class="entry-primary" id="retry">Try again</button>
    <button type="button" class="entry-secondary" id="change">Use another email or workspace</button>
  </section>
  <section id="connect" aria-labelledby="connect-title">
    <p class="entry-kicker">Welcome to Arc</p><h1 id="connect-title">Start with your email.</h1>
    <p class="entry-description">One place for your work, and a clearer way forward.</p>
    <form id="email-form" class="entry-fields">
      <div class="entry-field"><label for="email">Email address</label><input id="email" name="email" type="email" required maxlength="254" autocomplete="email" autocapitalize="none" spellcheck="false" placeholder="you@company.com or you@gmail.com" aria-describedby="email-hint email-error" /></div>
      <p id="email-error" class="entry-error" role="alert"></p>
      <button class="entry-primary" id="email-go" type="submit">Continue with email</button>
    </form>
    <p id="email-hint" class="entry-email-hint" role="status">Personal or work email. Both welcome.</p>
    <details id="advanced" class="entry-advanced"><summary>Advanced · Connect with a workspace link</summary>
      <p>For a team-hosted workspace, use the link your team shared. You’ll only need it once.</p>
      <form id="connect-form" class="entry-fields"><div class="entry-field"><label for="address">Workspace address</label><input id="address" name="address" required autocomplete="url" autocapitalize="none" spellcheck="false" inputmode="url" placeholder="https://arc.yourcompany.com" aria-describedby="error" /></div><p class="entry-error" id="error" role="alert"></p><button class="entry-primary" id="go" type="submit">Connect workspace</button></form>
    </details>
    <button type="button" id="back" class="entry-secondary" hidden>Back to saved workspace</button>
  </section>`,
  { native: true },
);
const field = document.getElementById('address');
const emailField = document.getElementById('email');
const error = document.getElementById('error');
const emailError = document.getElementById('email-error');
const button = document.getElementById('go');
const emailButton = document.getElementById('email-go');
const show = (id) => {
  for (const section of ['opening', 'offline', 'connect'])
    document.getElementById(section).hidden = section !== id;
  document.getElementById('back').hidden = !saved;
  if (id === 'connect') emailField.focus();
};
const request = (command, args) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(
      () =>
        reject(new Error('The connection took too long. Try again or use your workspace link.')),
      10000,
    );
    Promise.resolve()
      .then(() => {
        if (!invoke) throw new Error('Open this screen in the Arc desktop app to connect.');
        return invoke(command, args);
      })
      .then(resolve, reject)
      .finally(() => clearTimeout(timer));
  });
const displayAddress = (address) => {
  try {
    return new URL(address).host;
  } catch {
    return address;
  }
};
const navigate = (server) => {
  const url = new URL(server);
  if (email) url.hash = new URLSearchParams({ 'arc-email': email }).toString();
  location.replace(url.toString());
};
const openSaved = async () => {
  const current = ++attempt;
  let reason = 'Check your connection, then try again.';
  show('opening');
  document.getElementById('opening-where').textContent = displayAddress(saved);
  try {
    const reachable = await request('reachable_server', { address: saved });
    if (current !== attempt) return;
    if (reachable) {
      navigate(saved);
      return;
    }
  } catch (failure) {
    if (current !== attempt) return;
    reason = failure.message || String(failure);
  }
  document.getElementById('offline-where').textContent = displayAddress(saved);
  document.getElementById('offline-detail').textContent = reason;
  show('offline');
};
const changeWorkspace = () => {
  attempt += 1;
  error.textContent = emailError.textContent = '';
  field.removeAttribute('aria-invalid');
  emailField.removeAttribute('aria-invalid');
  button.disabled = emailButton.disabled = false;
  button.textContent = 'Connect workspace';
  emailButton.textContent = 'Continue with email';
  show('connect');
};
document.getElementById('retry').onclick = openSaved;
document.getElementById('back').onclick = openSaved;
document.getElementById('change').onclick = changeWorkspace;
document.getElementById('opening-change').onclick = changeWorkspace;
emailField.oninput = () => {
  const profile = emailProfile(emailField.value);
  emailError.textContent = '';
  emailField.removeAttribute('aria-invalid');
  document.getElementById('email-hint').textContent = !profile
    ? 'Personal or work email. Both welcome.'
    : profile.personal
      ? 'Personal email. We’ll look for your saved or local workspace.'
      : `Work email · ${profile.domain}. We’ll check configured, saved or local workspaces.`;
};
document.getElementById('email-form').onsubmit = async (event) => {
  event.preventDefault();
  if (emailButton.disabled || button.disabled) return;
  const profile = emailProfile(emailField.value);
  if (!profile) {
    emailError.textContent = 'Enter a valid email address to continue.';
    emailField.setAttribute('aria-invalid', 'true');
    emailField.focus();
    return;
  }
  const current = ++attempt;
  email = profile.email;
  emailError.textContent = '';
  emailButton.disabled = button.disabled = true;
  emailButton.textContent = 'Finding your workspace…';
  try {
    const discovered = await request('discover_workspace', { email });
    if (current !== attempt) return;
    if (!discovered) {
      emailError.textContent =
        'No workspace found yet. Start your local Arc server, or connect once with the link your team shared below.';
      document.getElementById('advanced').open = true;
      field.focus();
      return;
    }
    emailButton.textContent = 'Opening your workspace…';
    const server = await request('connect', { address: discovered });
    if (current === attempt) navigate(server);
  } catch (failure) {
    if (current !== attempt) return;
    emailError.textContent = failure.message || String(failure);
    document.getElementById('advanced').open = true;
  } finally {
    if (current === attempt) {
      emailButton.disabled = button.disabled = false;
      emailButton.textContent = 'Continue with email';
    }
  }
};
document.getElementById('connect-form').onsubmit = async (event) => {
  event.preventDefault();
  if (button.disabled || emailButton.disabled) return;
  const current = ++attempt;
  email = emailProfile(emailField.value)?.email || '';
  error.textContent = '';
  field.removeAttribute('aria-invalid');
  button.disabled = emailButton.disabled = true;
  button.textContent = 'Connecting…';
  try {
    const server = await request('connect', { address: field.value.trim() });
    if (current === attempt) navigate(server);
  } catch (failure) {
    if (current !== attempt) return;
    error.textContent = failure.message || String(failure);
    field.setAttribute('aria-invalid', 'true');
    field.focus();
  } finally {
    if (current === attempt) {
      button.disabled = emailButton.disabled = false;
      button.textContent = 'Connect workspace';
    }
  }
};
show('connect');
const initialAttempt = attempt;
try {
  const remembered = (await request('saved_server')) || '';
  if (initialAttempt === attempt) {
    saved = remembered;
    field.value = saved;
    if (saved && !new URLSearchParams(location.search).has('change')) openSaved();
    else show('connect');
  }
} catch {
  if (initialAttempt === attempt) show('connect');
}
