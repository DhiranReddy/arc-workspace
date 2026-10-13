// One entry frame for the browser and the native welcome screen. The desktop
// build copies this module, the tokens, stylesheet, mark and font together.
export const emailProfile = (value) => {
  const email = String(value || '')
    .trim()
    .toLowerCase();
  if (
    email.length > 254 ||
    !/^[^\s@]+@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/i.test(email)
  )
    return null;
  const domain = email.split('@')[1];
  const personal = new Set([
    'gmail.com',
    'googlemail.com',
    'outlook.com',
    'hotmail.com',
    'live.com',
    'yahoo.com',
    'icloud.com',
    'me.com',
    'aol.com',
    'proton.me',
    'protonmail.com',
  ]).has(domain);
  return { email, domain, personal };
};

export const entryShell = (content, { native = false } = {}) => {
  const mark = native ? 'arc-mark.svg' : '/static/arc-mark.svg';
  const desktop = native || Boolean(globalThis.window?.__TAURI__);
  return `<div class="entry">
    <header class="entry-header"><a class="entry-brand" href="${native ? 'index.html' : '/'}"><img src="${mark}" alt="" width="38" height="38" /><span>arc<span class="entry-brand-caption">Work, in perspective.</span></span></a><span class="entry-edition">${desktop ? 'Desktop' : 'Workspace'}</span></header>
    <main class="entry-main"><div class="entry-layout">
      <aside class="entry-story" aria-labelledby="entry-story-title">
        <p class="entry-story-kicker"><span></span> A calmer way to work</p>
        <h2 id="entry-story-title">Less noise.<br />More momentum.</h2>
        <p class="entry-story-copy">A realistic plan. A clear next step.<br />Your best work, all in perspective.</p>
        <div class="entry-preview" aria-hidden="true">
          <div class="entry-preview-heading"><span>Your week, in focus</span><span class="entry-preview-dot"></span></div>
          <div class="entry-preview-tabs"><span>Plan</span><span>Focus</span><span>Reflect</span></div>
          <div class="entry-preview-row"><span class="entry-preview-check">✓</span><div><b>Make room for the important work</b><span>Plan against real team capacity</span></div></div>
          <div class="entry-preview-bars"><span></span><span></span><span></span><span></span><span></span><span></span><span></span></div>
          <div class="entry-preview-row"><span class="entry-preview-check">↗</span><div><b>See the story behind your progress</b><span>Keep a journal. Arrive prepared.</span></div></div>
          <div class="entry-preview-footer"><span><i></i> Clarity, not another dashboard.</span><span>ARC</span></div>
        </div>
        <p class="entry-story-footer">Plan with care. Focus with confidence.</p>
      </aside>
      <div class="entry-form-panel"><div class="entry-card">${content}</div><p class="entry-footnote">Your work. Your team. A little more clarity.</p></div>
    </div></main>
  </div>`;
};

// A one-time email handoff in a fragment, never a query or server request.
// Consume and erase it immediately; it is not a credential or a login token.
export const consumeEntryEmail = () => {
  const fragment = new URLSearchParams(location.hash.slice(1));
  if (!fragment.has('arc-email')) return '';
  const profile = emailProfile(fragment.get('arc-email'));
  history.replaceState(history.state, '', location.pathname + location.search);
  return profile?.email || '';
};
