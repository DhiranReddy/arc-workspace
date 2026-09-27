import {
  BACKLOG_PAGE,
  activeSprint,
  allStories,
  historyFor,
  isLead,
  isOwner,
  memberStats,
  pendingInvites,
  recentWork,
  state,
} from './state.js';
import { html, initials, localDay, markdown, plainText } from './format.js';
import { setupPending, setupSteps } from './setup.js';

// Every export here returns an HTML string and touches nothing else.

/**
 * The product's mark: three board columns burning down, and the spark of the
 * planning that does it. Drawn here from the same shapes as
 * frontend/icons/icon.svg; each gets its own gradient id, since a page can
 * hold several and ids have to be unique.
 */
let marks = 0;
const mark = () => {
  const id = `mark-${(marks += 1)}`;
  return `<svg class="mark" viewBox="0 0 1024 1024" aria-hidden="true"><defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#0f3d27"/><stop offset="1" stop-color="#1c6b45"/></linearGradient></defs><rect width="1024" height="1024" rx="232" fill="url(#${id})"/><g transform="translate(-124 -124) scale(1.2427)"><rect x="252" y="330" width="130" height="420" rx="40" fill="#3fae72"/><rect x="447" y="430" width="130" height="320" rx="40" fill="#7fd4a3"/><rect x="642" y="530" width="130" height="220" rx="40" fill="#d4f3e0"/><path d="M707 262l26 68 68 26-68 26-26 68-26-68-68-26 68-26z" fill="#fbbf24"/></g></svg>`;
};
/**
 * The left of the sign-in pages: what the product does, and a glimpse of it.
 * The preview is drawn here rather than shown as a screenshot, so it is sharp
 * at any size and never out of date with the product's own colours.
 */
const authAside = () => {
  const card = (key, title, who, extra = '') =>
    `<div class="preview-card${extra}"><span>${key}</span><b>${title}</b><i>${who}</i></div>`;
  return `<section class="auth-aside">
    <a class="brand" href="/">${mark()}AI Auto Scrum</a>
    <div class="auth-pitch">
      <h1>The sprint that <em>plans itself.</em></h1>
      <ul class="auth-points">
        <li>${spark(14)}Stories placed on whoever actually has the hours, leave counted</li>
        <li>${spark(14)}An assistant that knows your board, your journal and your team</li>
        <li>${spark(14)}The standup, the retro and your quarterly review, written for you</li>
      </ul>
    </div>
    <div class="auth-preview" aria-hidden="true">
      <div class="preview-col"><p>To do</p>${card('ATL-12', 'Receipt emails', 'PN')}${card('ATL-14', 'Dispute handling', '·')}</div>
      <div class="preview-col"><p>In progress</p>${card('ATL-9', 'Payment intents', 'SA', ' risk')}${card('ATL-10', 'Billing migration', 'MC')}</div>
      <div class="preview-col"><p>Done</p>${card('ATL-7', 'Refund webhooks', 'AO', ' done')}</div>
      <div class="preview-note">${icon('standup', 12)}ATL-9 has run 6 working days; stories its size take this team 2.</div>
    </div>
  </section>`;
};

export const invitationTemplate = () =>
  `<div class="auth-page">${authAside()}<section class="auth-form-side"><div class="auth-card"><p class="eyebrow">Team invitation</p><h2>Ready to join?</h2><p class="hint">Accept this invitation to open the project workspace and see the team’s sprint.</p><button class="auth-submit" id="accept-invite" type="button">Join project</button><p class="auth-switch"><button type="button" id="decline-invite">Not now</button></p></div></section></div>`;
const AUTH = {
  signin: {
    eyebrow: 'Welcome back',
    title: 'Sign in to your sprint.',
    hint: 'Your team has work to do. Let’s see where it stands.',
    fields: ['email', 'password'],
    submit: 'Sign in',
    other: ['New to AI Auto Scrum?', 'signup', 'Create an account'],
  },
  signup: {
    eyebrow: 'Start a workspace',
    title: 'Create your account.',
    hint: 'Set up your team rhythm in less than a minute.',
    fields: ['name', 'email', 'password'],
    submit: 'Create workspace',
    other: ['Already have an account?', 'signin', 'Sign in'],
  },
  forgot: {
    eyebrow: 'Forgot your password',
    title: 'Get a reset link.',
    hint: 'We will email a link to choose a new one. It works for an hour.',
    fields: ['email'],
    submit: 'Send the link',
    other: ['Remembered it?', 'signin', 'Sign in'],
  },
  '2fa': {
    eyebrow: 'Two-step sign-in',
    title: 'Enter your code.',
    hint: 'The six digits your authenticator app shows for AI Auto Scrum -- or one of your recovery codes.',
    fields: ['code'],
    submit: 'Sign in',
    other: ['Lost your phone?', 'signin', 'Use a recovery code above, or start again'],
  },
  reset: {
    eyebrow: 'New password',
    title: 'Choose a new password.',
    hint: 'Saving it signs out every device this account is signed in on.',
    fields: ['new-password'],
    submit: 'Save and sign in',
    other: ['Not what you meant?', 'signin', 'Sign in instead'],
  },
};
const AUTH_FIELDS = {
  name: '<label>Full name<input name="name" required placeholder="Alex Morgan" /></label>',
  email:
    '<label>Work email<input name="email" type="email" required autocomplete="email" placeholder="you@company.com" /></label>',
  password:
    '<label>Password<input name="password" type="password" required placeholder="••••••••" /></label>',
  code: '<label>Code<input name="code" required autocomplete="one-time-code" inputmode="text" maxlength="20" placeholder="123 456" /></label>',
  'new-password':
    '<label>New password<input name="password" type="password" required minlength="8" autocomplete="new-password" placeholder="At least 8 characters" /></label>',
};
export const authSubmitLabel = (mode) => (AUTH[mode] || AUTH.signin).submit;

const PROVIDER_NAMES = { google: 'Google', github: 'GitHub' };

/**
 * Sign in with Google or GitHub, where this server offers them. Not Google in
 * the desktop app: Google refuses to sign anyone in inside an app's own window.
 */
const providerButtons = (mode) => {
  if (mode !== 'signin' && mode !== 'signup') return '';
  const offered = (state.providers || []).filter(
    (name) => PROVIDER_NAMES[name] && !(name === 'google' && window.__TAURI__),
  );
  if (!offered.length) return '';
  const next = encodeURIComponent(location.pathname);
  return `<div class="auth-providers"><span class="auth-or">or</span>${offered
    .map(
      (name) =>
        `<a class="auth-provider" href="/auth/oauth/${name}/start?next=${next}">Continue with ${PROVIDER_NAMES[name]}</a>`,
    )
    .join('')}</div>`;
};

export const authTemplate = (mode) => {
  const screen = AUTH[mode] || AUTH.signin;
  const [question, target, label] = screen.other;
  return `<div class="auth-page">${authAside()}<section class="auth-form-side"><div class="auth-card"><p class="eyebrow">${screen.eyebrow}</p><h2>${screen.title}</h2><p class="hint">${screen.hint}</p><form class="auth-form" id="auth-form" data-mode="${mode}">${screen.fields
    .map((field) => AUTH_FIELDS[field])
    .join(
      '',
    )}<p class="auth-error" id="auth-error" role="status"></p><button class="auth-submit" type="submit">${screen.submit}</button></form>${
    mode === 'signin'
      ? '<p class="auth-forgot"><button type="button" class="link-quiet" data-auth="forgot">Forgot your password?</button></p>'
      : ''
  }${providerButtons(mode)}<p class="auth-switch">${question} <button type="button" data-auth="${target}">${label}</button></p></div></section></div>`;
};
/**
 * Stroke icons, drawn inline.
 *
 * The sidebar used unicode glyphs (◈ ☰ ◷ ▤ ✦), which arrive at whatever weight
 * and size a font decides and never line up with each other. These are one set,
 * one stroke width, sized by font-size and coloured by currentColor.
 */
const PATHS = {
  overview: '<path d="M3 9.5 10 4l7 5.5V16a1 1 0 0 1-1 1h-3v-4H7v4H4a1 1 0 0 1-1-1z"/>',
  work: '<rect x="3" y="4" width="4.5" height="12" rx="1.2"/><rect x="8.75" y="4" width="4.5" height="8" rx="1.2"/><rect x="14.5" y="4" width="2.5" height="12" rx="1.2"/>',
  standup: '<circle cx="10" cy="10" r="7"/><path d="M10 6v4.2l2.8 1.8"/>',
  backlog: '<path d="M4 5.5h12M4 10h12M4 14.5h7"/>',
  plan: '<path d="M10 3.2 11.8 8l4.8 1.8-4.8 1.8L10 16.4 8.2 11.6 3.4 9.8 8.2 8z"/>',
  memory: '<path d="M10 3.2 16.2 10 10 16.8 3.8 10z"/>',
  analytics: '<path d="M4 15.5V9m4 6.5V5m4 10.5v-4.5m4 4.5V7.5"/>',
  sprints: '<rect x="3.5" y="4.5" width="13" height="11" rx="2"/><path d="M3.5 8.5h13"/>',
  calendar:
    '<rect x="3.5" y="4.5" width="13" height="12" rx="2"/><path d="M3.5 8.5h13M7 3v3M13 3v3"/>',
  team: '<circle cx="7.5" cy="8" r="2.6"/><path d="M3 16a4.6 4.6 0 0 1 9 0"/><path d="M13.2 6.2a2.4 2.4 0 0 1 0 4.4M14 16a4.4 4.4 0 0 0-1.4-3.2"/>',
  search: '<circle cx="9" cy="9" r="5.2"/><path d="m13 13 3.4 3.4"/>',
  plus: '<path d="M10 4.5v11M4.5 10h11"/>',
  arrow: '<path d="M4.5 10h11M11 5.5l4.5 4.5L11 14.5"/>',
  external: '<path d="M7 4.5h8.5V13M15.5 4.5 7.5 12.5"/><path d="M12 15.5H4.5V8"/>',
  chevron: '<path d="m6 8.5 4 4 4-4"/>',
  comment: '<path d="M4 5.5h12v7.5H9l-3.5 3v-3H4z"/>',
  check: '<rect x="3.5" y="3.5" width="13" height="13" rx="3"/><path d="m7 10.2 2 2 4-4.4"/>',
  pull: '<circle cx="6" cy="5" r="1.8"/><circle cx="6" cy="15" r="1.8"/><circle cx="14" cy="15" r="1.8"/><path d="M6 6.8v6.4M14 13.2V8.5a2 2 0 0 0-2-2H9.5m1.5-1.8L9.2 6.5 11 8.3"/>',
  bell: '<path d="M6 8.5a4 4 0 0 1 8 0c0 4 1.6 5.2 1.6 5.2H4.4S6 12.5 6 8.5z"/><path d="M8.6 16.2a1.6 1.6 0 0 0 2.8 0"/>',
  settings:
    '<circle cx="10" cy="10" r="2.6"/><path d="M10 2.8v2M10 15.2v2M2.8 10h2M15.2 10h2M4.9 4.9l1.4 1.4M13.7 13.7l1.4 1.4M4.9 15.1l1.4-1.4M13.7 6.3l1.4-1.4"/>',
  logout:
    '<path d="M8 4H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3"/><path d="M12 6.5 15.5 10 12 13.5M15.5 10H8"/>',
};

/** The spark that marks what the AI wrote, the same one as in the mark. */
export const spark = (size = 13) =>
  `<svg class="spark" viewBox="0 0 20 20" width="${size}" height="${size}" aria-hidden="true"><path d="M10 1.5l2.1 5.6 5.6 2.1-5.6 2.1L10 17l-2.1-5.7-5.6-2.1 5.6-2.1z" fill="currentColor"/></svg>`;

export const icon = (name, size = 18) =>
  `<svg class="icon" viewBox="0 0 20 20" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${PATHS[name] || ''}</svg>`;

const ago = (iso) => {
  const minutes = Math.max(0, Math.round((Date.now() - new Date(iso)) / 60000));
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 60 * 24) return `${Math.round(minutes / 60)}h`;
  return `${Math.round(minutes / 60 / 24)}d`;
};

const ASK_STARTERS = [
  'Who has room this sprint?',
  'What is at risk, and why?',
  'Draft my standup.',
  'What did the team finish this week?',
];

/** The assistant's panel: the conversation, and a box to ask in. */
export const assistantPanel = () => {
  if (!state.askOpen) return '';
  const turns = state.askThread
    .map((turn, index) => {
      if (turn.role === 'user')
        return `<div class="ask-turn mine"><p>${html(turn.content)}</p></div>`;
      const sources = (turn.sources || [])
        .map(
          (source) =>
            `<button type="button" class="ask-source" data-open-story="${source.issue_id}">${html(source.label)}</button>`,
        )
        .join('');
      const actions = (turn.actions || [])
        .map(
          (action, at) =>
            `<div class="ask-action"><span>${html(action.summary)}</span>${
              action.applied
                ? '<b class="ask-applied">Applied</b>'
                : `<button type="button" class="button" data-apply="${index}:${at}">Apply</button>`
            }</div>`,
        )
        .join('');
      if (turn.streaming && !turn.content)
        return '<div class="ask-turn ai thinking"><span></span><span></span><span></span></div>';
      if (turn.streaming)
        return `<div class="ask-turn ai"><p class="ask-text" id="ask-live" aria-live="polite">${html(turn.content)}</p></div>`;
      const byModel = turn.generated_by && turn.generated_by !== 'rules';
      return `<div class="ask-turn${byModel ? ' ai' : ''}">
        <p class="ask-text">${html(turn.content)}</p>
        ${sources ? `<div class="ask-sources">${sources}</div>` : ''}
        ${actions ? `<div class="ask-actions">${actions}</div>` : ''}
        <small class="ask-by">${byModel ? `${spark(11)}${html(turn.generated_by)}` : 'From your data'}</small>
      </div>`;
    })
    .join('');
  const empty = `<div class="ask-empty"><p>Ask about the sprint, the people on it, or the work behind it. Answers come from this workspace, and nothing changes until you apply it.</p><div class="ask-starters">${ASK_STARTERS.map(
    (question) =>
      `<button type="button" class="ask-starter" data-ask="${html(question)}">${html(question)}</button>`,
  ).join('')}</div></div>`;
  return `<aside class="assistant" id="assistant" aria-label="Ask AI">
    <div class="assistant-head"><strong>${spark(15)}Ask AI</strong><button type="button" class="drawer-close" id="ask-close" aria-label="Close">✕</button></div>
    <div class="ask-thread" id="ask-thread">${turns || empty}</div>
    <form class="ask-form" id="ask-form">
      <textarea id="ask-text" rows="2" placeholder="Ask about this workspace…" aria-label="Your question">${html(state.askDraft)}</textarea>
      <button class="button dark" type="submit"${state.asking ? ' disabled' : ''}>Ask</button>
    </form>
  </aside>`;
};

/** The bell in the top bar, and its panel when open. */
const bell = () => {
  const { unread, items } = state.inbox;
  const panel = state.inboxOpen
    ? `<section class="inbox-panel" id="inbox-panel" aria-label="Notifications">
      <div class="inbox-head"><strong>Notifications</strong>${unread ? '<button type="button" class="link-quiet" id="inbox-read-all">Mark all read</button>' : ''}</div>
      ${
        items.length
          ? `<ul class="inbox-list">${items
              .map(
                (
                  note,
                ) => `<li><button type="button" class="inbox-item${note.read ? '' : ' unread'}" data-note="${note.id}" data-note-issue="${note.issue_id}">
            <span class="inbox-title">${html(note.title)}</span>
            ${note.excerpt ? `<span class="inbox-excerpt">${html(note.excerpt)}</span>` : ''}
            <time datetime="${html(note.created_at)}">${ago(note.created_at)}</time>
          </button></li>`,
              )
              .join('')}</ul>`
          : '<p class="inbox-empty">Nothing yet. Mentions, replies and work put on your name land here.</p>'
      }
      <label class="inbox-native"><input type="checkbox" id="inbox-native"${state.nativeNews ? ' checked' : ''} /> Also show them as notifications on this device</label>
    </section>`
    : '';
  return `<div class="inbox"><button type="button" class="inbox-button" id="inbox" aria-expanded="${state.inboxOpen}" aria-label="Notifications${unread ? `, ${unread} unread` : ''}">${icon('bell', 17)}${unread ? `<b class="inbox-count">${unread > 9 ? '9+' : unread}</b>` : ''}</button>${panel}</div>`;
};

/**
 * Shown while there is a confirmation to do: the address is unconfirmed and
 * this server can send the link. Without SMTP nobody could open one, so it
 * stays out of the way rather than asking for the impossible.
 */
const verifyBanner = () =>
  state.user?.confirmation_pending
    ? `<div class="verify-banner" role="status"><span>Confirm <b>${html(state.user.email)}</b> from the link we sent, and work put on your name will reach your inbox.</span><button type="button" class="link-quiet" id="resend-verification">Send the link again</button></div>`
    : '';
/** The sidebar's sections, in the order a day uses them. */
const NAV = [
  [
    'Menu',
    [
      ['overview', 'Dashboard'],
      ['work', 'Board'],
      ['backlog', 'Backlog'],
      ['standup', 'Standup'],
      ['plan', 'Plan sprint'],
    ],
  ],
  [
    'Insights',
    [
      ['analytics', 'Analytics'],
      ['sprints', 'Sprints'],
      ['memory', 'Memory'],
    ],
  ],
  [
    'Team',
    [
      ['calendar', 'Calendar'],
      ['team', 'Team'],
    ],
  ],
];

/** A count beside a view's name: your open stories on the board, the backlog's size. */
const navCount = (id) => {
  const count =
    id === 'work'
      ? state.issues.filter((issue) => issue.assignee === state.user?.id && issue.status !== 'done')
          .length
      : id === 'backlog'
        ? Math.max(state.backlogTotal || 0, state.backlog.length)
        : 0;
  return count ? `<b class="nav-count">${count > 99 ? '99+' : count}</b>` : '';
};

/**
 * The app in its own window: installed from the browser, or the desktop app.
 * Not shown inside either, nor once someone has closed it.
 */
const appCard = () =>
  window.__TAURI__ ||
  state.appCardClosed ||
  window.matchMedia?.('(display-mode: standalone)').matches
    ? ''
    : `<div class="app-card"><button type="button" class="app-card-close" id="app-card-close" aria-label="Hide this">✕</button><span class="app-card-mark">${mark()}</span><strong>Get the app</strong><p>Its own window, and notifications that reach you.</p><button type="button" class="app-card-button" id="get-app">${state.installPrompt ? 'Install' : 'Download'}</button></div>`;

export const appTemplate = () =>
  `<div class="app${state.openIssue ? ' has-drawer' : ''}"><div class="sync-bar" aria-hidden="true"></div><aside class="sidebar"><a class="brand" href="#">${mark()}AI Auto Scrum</a><p class="workspace-label">Workspace</p><button class="project-select" id="project-switch"><span>${html(state.project?.name || 'Set up project')}</span>${icon('chevron', 15)}</button>${NAV.map(
    ([section, links]) =>
      `<p class="side-section">${section}</p>${links
        .map(
          ([id, label]) =>
            `<button class="side-link ${state.view === id ? 'active' : ''}" data-view="${id}"${state.view === id ? ' aria-current="page"' : ''}>${icon(id)}<span class="side-label">${label}</span>${navCount(id)}${
              id === 'memory' && unwrittenDays().length
                ? '<i class="nav-dot" title="Your journal is missing recent days"></i>'
                : ''
            }</button>`,
        )
        .join('')}`,
  ).join(
    '',
  )}<p class="side-section">General</p><button class="side-link" id="side-settings">${icon('settings')}<span class="side-label">Settings</span></button><button class="side-link" id="side-logout">${icon('logout')}<span class="side-label">Log out</span></button><div class="side-bottom">${appCard()}</div></aside><div class="main"><header class="topbar"><a class="brand mobile-brand" href="#" aria-label="AI Auto Scrum">${mark()}</a><button class="kbd-hint" id="open-palette" aria-label="Open the command palette">${icon('search', 16)}<span>Search stories, people, pages…</span><kbd>⌘K</kbd></button><span class="topbar-gap"></span><button type="button" class="ask-button" id="ask-open" aria-expanded="${state.askOpen}" aria-label="Ask AI" title="Ask AI">${spark(18)}</button>${bell()}<button class="user-chip" id="account" aria-label="Account menu"><i class="avatar">${initials(state.user.name)}</i><span class="user-who"><b>${html(state.user.name)}</b><small>${html(state.user.email || '')}</small></span>${icon('chevron', 14)}</button></header><main class="content">${verifyBanner()}${viewTemplate()}</main></div>${assistantPanel()}</div>`;
export const sprintRange = (sprint) =>
  sprint.start && sprint.end
    ? `${html(sprint.start)} to ${html(sprint.end)} · ${sprint.commitment} points committed`
    : 'No sprint running yet.';

export const onboarding = () => {
  const steps = setupSteps();
  if (!setupPending(steps)) return '';
  const done = steps.filter((step) => step.done).length;
  const next = steps.find((step) => !step.done);
  const row = (
    step,
  ) => `<li class="setup-step${step.done ? ' done' : ''}${step === next ? ' next' : ''}">
        <span class="setup-tick" aria-hidden="true">${step.done ? '✓' : ''}</span>
        <span class="setup-copy"><b>${html(step.label)}</b><small>${html(step.hint)}</small></span>
        ${step.done ? '' : `<button class="button${step === next ? ' dark' : ''}" data-setup="${step.action}">${html(step.cta)}</button>`}
      </li>`;
  // One line and the next step. The whole list filled the first screen, and
  // pushed what the sprint was actually doing below the fold.
  return `<section class="setup">
    <div class="setup-head">
      <div class="setup-progress">
        <p class="eyebrow">Getting started · ${done} of ${steps.length}</p>
        <div class="setup-bar"><i style="width:${Math.round((done / steps.length) * 100)}%"></i></div>
      </div>
      <button class="link-quiet" id="dismiss-setup">Hide this</button>
    </div>
    <ol class="setup-steps">${row(next)}</ol>
    <details class="setup-all"><summary>All ${steps.length} steps</summary><ol class="setup-steps">${steps
      .filter((step) => step !== next)
      .map(row)
      .join('')}</ol></details>
  </section>`;
};

export const head = (label, title, copy, action = '') =>
  // A title and a line under it, and the page's actions together at its right.
  // The longer title the page used to carry is its tooltip now, not a second heading.
  `<div class="page-head"><div><h1 title="${title}">${label}</h1><p class="subhead">${copy}</p></div>${action && !action.startsWith('<div class="page-actions">') ? `<div class="page-actions">${action}</div>` : action}</div>`;
/** Working days (Monday to Friday) from `from` to `to`, both counted. */
const workingDaysBetween = (from, to) => {
  let count = 0;
  for (let day = new Date(`${from}T00:00:00`); localDay(day) <= to; day.setDate(day.getDate() + 1))
    if (day.getDay() % 6) count += 1;
  return count;
};

const arrow = (view, label) =>
  `<button type="button" class="card-arrow" data-view="${view}" aria-label="${label}">${icon('arrow', 16)}</button>`;

/**
 * The four figures a sprint is judged by, the first set in deep green. Each
 * says where it came from, and leads to where it can be acted on.
 */
const statCards = (sprint) => {
  const done = state.summary?.completed_story_points ?? historyFor(sprint.id).delivered_points;
  const share = sprint.commitment ? Math.round((done / sprint.commitment) * 100) : 0;
  const elapsed = (state.summary?.burndown || []).filter(
    (point) => point.actual_remaining !== null,
  );
  const week =
    elapsed.length > 1
      ? Math.max(
          0,
          elapsed[Math.max(0, elapsed.length - 6)].actual_remaining -
            elapsed[elapsed.length - 1].actual_remaining,
        )
      : 0;
  const moving = state.issues.filter((issue) => issue.status === 'in_progress');
  const waiting = state.issues.filter(
    (issue) =>
      issue.status !== 'done' &&
      (issue.risk ||
        (issue.blockedBy || []).some(
          (id) => state.issues.find((other) => other.id === id)?.status !== 'done',
        )),
  );
  const today = localDay();
  const left = sprint.end && sprint.end >= today ? workingDaysBetween(today, sprint.end) : 0;
  // From replaying the team's own days: shown only when there was enough history.
  const chance =
    state.summary?.finish_chance?.probability != null ? state.summary.finish_chance : null;
  const shortDay = (day) =>
    new Date(`${day}T00:00:00`).toLocaleDateString(undefined, {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
    });
  const chanceWhy = chance
    ? `The team's ${chance.days_sampled} working days so far, replayed 2,000 times over the ${chance.days_left} left.${chance.likely_by ? ` Half the replays finish by ${shortDay(chance.likely_by)}` : ''}${chance.safe_by ? `, 85 in 100 by ${shortDay(chance.safe_by)}.` : '.'}`
    : '';
  const card = (title, value, note, view, extra = '') =>
    `<article class="stat-card${extra}"><div class="stat-card-head"><h2>${title}</h2>${arrow(view, `Open ${title.toLowerCase()}`)}</div><strong>${value}</strong><p>${note}</p></article>`;
  return `<div class="stat-cards">${[
    // One short line each, led by a small boxed figure, as the design has.
    card(
      'Points done',
      done,
      week
        ? `<b class="delta">${week} ▴</b> Finished this week`
        : `<b class="delta">${share}%</b> Of the commitment`,
      'work',
      ' hero',
    ),
    card(
      'In progress',
      moving.length,
      `<b class="delta">${moving.reduce((sum, issue) => sum + Number(issue.points || 0), 0)}</b> Points being worked on`,
      'work',
    ),
    card(
      'Needs a look',
      waiting.length,
      waiting.length ? 'Running long, or waiting' : 'Nothing stuck',
      'work',
    ),
    card(
      'Days left',
      left,
      chance
        ? `<b class="delta chance" title="${html(chanceWhy)}">${chance.probability}%</b> Likely on time`
        : sprint.end
          ? `Ends ${shortDay(sprint.end)}`
          : 'No sprint running',
      'sprints',
    ),
  ].join('')}</div>`;
};

/**
 * Points finished each working day of the sprint: solid for the days gone,
 * today darkest, and hatched for the days still to come, at the pace the
 * commitment needs.
 */
const sprintDays = () => {
  const series = state.summary?.burndown || [];
  if (series.length < 2)
    return '<p class="chart-empty">Each day’s finished points appear once the sprint has working days.</p>';
  const needed = series[0].ideal_remaining / Math.max(1, series.length - 1);
  const today = localDay();
  // The first day is measured from the whole commitment, which is where the ideal starts.
  const days = series.map((point, index) => {
    const before = index ? series[index - 1].actual_remaining : series[0].ideal_remaining;
    const finished =
      point.actual_remaining === null || before === null
        ? null
        : Math.max(0, before - point.actual_remaining);
    return { day: point.day, finished, today: point.day === today };
  });
  const peak = Math.max(needed, ...days.map((day) => day.finished || 0), 1);
  return `<div class="day-bars" role="img" aria-label="Points finished each day">${days
    .map(({ day, finished, today: isToday }) => {
      const height = Math.max(12, Math.round(((finished ?? needed) / peak) * 100));
      const name = new Date(`${day}T00:00:00`).toLocaleDateString(undefined, { weekday: 'narrow' });
      return `<div class="day${finished === null ? ' ahead' : ''}${isToday ? ' today' : ''}" title="${html(day)}: ${finished === null ? 'still to come' : `${finished} points finished`}">${isToday && finished !== null ? `<span class="day-value">${finished} pts</span>` : ''}<i style="height:${height}%"></i><small>${name}</small></div>`;
    })
    .join('')}</div>`;
};

/** What comes next: the sprint ending, someone away soon, or today's standup. */
const nextUp = (sprint) => {
  const today = localDay();
  const soon = localDay(new Date(Date.now() + 5 * 86400000));
  const away = (state.holidays || [])
    .filter((leave) => leave.end_date >= today && leave.start_date <= soon)
    .sort((a, b) => a.start_date.localeCompare(b.start_date))[0];
  const who = away && state.members.find((member) => member.id === away.member_id);
  const left = sprint.end && sprint.end >= today ? workingDaysBetween(today, sprint.end) : 0;
  const date = (day) =>
    new Date(`${day}T00:00:00`).toLocaleDateString(undefined, {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
    });
  const [title, detail, button] =
    sprint.end && left <= 2 && left > 0
      ? [
          `${html(sprint.name)} ends ${left === 1 ? 'today' : 'tomorrow'}`,
          'Time to look back, and plan the next one.',
          '<button class="button dark next-button" data-view="sprints">Review the sprint</button>',
        ]
      : away
        ? [
            `${html(who?.name || 'The whole team')} is away`,
            `${date(away.start_date)} – ${date(away.end_date)}${away.reason ? ` · ${html(away.reason)}` : ''}`,
            '<button class="button dark next-button" data-view="calendar">Open the calendar</button>',
          ]
        : [
            'Today’s standup',
            state.project?.standup_post_time
              ? `Posted to Slack at ${html(state.project.standup_post_time)}`
              : 'What everyone finished, is doing, and is stuck on',
            '<button class="button dark next-button" data-view="standup">Open the standup</button>',
          ];
  return `<section class="panel next-up"><h2>Next up</h2><p class="next-title">${title}</p><p class="next-detail">${detail}</p>${button}</section>`;
};

/** Each epic, and when it is likely done. */
const epicCard = () => {
  const epics = state.epics.slice(0, 6);
  return `<section class="panel epic-card"><div class="panel-head"><h2>Epics</h2><button type="button" class="button small" data-view="backlog">${icon('plus', 14)}New</button></div>${
    epics.length
      ? `<ul class="epic-lines">${epics
          .map(
            (epic) =>
              `<li><i class="epic-icon" style="--hue:${(state.epics.indexOf(epic) * 67) % 360}"></i><div><b>${html(epic.name)}</b><small>${
                epic.finish_if_typical
                  ? `Likely done ${new Date(`${epic.finish_if_typical}T00:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}`
                  : html(epic.forecast_note || '')
              }</small></div></li>`,
          )
          .join('')}</ul>`
      : '<p class="muted-note">Group stories into epics on the backlog, and see when each is likely done.</p>'
  }</section>`;
};

/** Who is on what: each person's story in hand, and how it stands. */
const teamWork = () => {
  const rows = state.members.map((member) => {
    const theirs = state.issues.filter((issue) => issue.assignee === member.id);
    const story =
      theirs.find((issue) => issue.status === 'in_progress') ||
      theirs.find((issue) => issue.status === 'todo') ||
      theirs.find((issue) => issue.status === 'done');
    const [label, tone] = !story
      ? ['Free', 'free']
      : story.risk
        ? ['Running long', 'risk']
        : story.status === 'done'
          ? ['Completed', 'done']
          : story.status === 'in_progress'
            ? ['In progress', 'moving']
            : ['Up next', 'waiting'];
    return `<li><i class="avatar" style="--hue:${(state.members.indexOf(member) * 83) % 360}">${initials(member.name)}</i><div><b>${html(member.name)}</b><small>${story ? `Working on <strong>${html(story.title)}</strong>` : 'Nothing on the board yet'}</small></div><span class="work-state ${tone}">${label}</span></li>`;
  });
  return `<section class="panel team-work"><div class="panel-head"><h2>Who is on what</h2>${isLead() ? `<button type="button" class="button small" id="invite-team">${icon('plus', 14)}Add member</button>` : ''}</div><ul class="work-lines">${rows.join('') || '<li class="muted-note">Invite teammates to see who is on what.</li>'}</ul></section>`;
};

/** How much of the sprint is done, moving and still to start, as a half circle. */
const sprintGauge = () => {
  const points = (status) =>
    state.issues
      .filter((issue) => issue.status === status)
      .reduce((sum, issue) => sum + Number(issue.points || 0), 0);
  const [done, moving, todo] = [points('done'), points('in_progress'), points('todo')];
  const total = done + moving + todo;
  const share = total ? Math.round((done / total) * 100) : 0;
  // A half circle of length π·r, drawn as three strokes laid end to end, with
  // the figure sitting inside it, under the arc.
  const r = 88;
  const length = Math.PI * r;
  const path = `M 22 112 A ${r} ${r} 0 0 1 198 112`;
  const arc = (from, part, kind) =>
    part
      ? `<path class="${kind}" d="${path}" pathLength="${length}" stroke-dasharray="${(part / total) * length} ${length}" stroke-dashoffset="${-(from / total) * length}" />`
      : '';
  return `<section class="panel gauge-card"><h2>Sprint progress</h2><div class="gauge"><svg viewBox="0 0 220 128" role="img" aria-label="${share}% of the sprint's points done"><defs><pattern id="gauge-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="2.5" height="6" /></pattern></defs><path class="track" d="${path}" />${total ? arc(0, done, 'done') + arc(done, moving, 'moving') + arc(done + moving, todo, 'todo') : ''}</svg><p><strong>${share}%</strong><span>Points done</span></p></div><p class="gauge-key"><span><i class="done"></i>Done</span><span><i class="moving"></i>In progress</span><span><i class="todo"></i>To do</span></p></section>`;
};

const clock = (seconds) =>
  [Math.floor(seconds / 3600), Math.floor((seconds % 3600) / 60), Math.floor(seconds % 60)]
    .map((part) => String(part).padStart(2, '0'))
    .join(':');

/** The timer's seconds now: as read, plus however long it has run since. */
export const timerSeconds = (timer = state.timer) =>
  timer
    ? timer.elapsed_seconds + (timer.running ? Math.floor((Date.now() - timer.readAt) / 1000) : 0)
    : 0;

/** Time on a story: started here or from its panel, stopped into the sprint's log. */
const timerCard = () => {
  const timer = state.timer;
  const mine = state.issues.filter(
    (issue) => issue.status !== 'done' && (issue.assignee === state.user?.id || !issue.assignee),
  );
  return `<section class="timer-card"><div class="timer-head"><h2>Time tracker</h2><button type="button" class="timer-manual" id="log-work">Log by hand</button></div>${
    timer
      ? `<p class="timer-story">${html(timer.label)}</p><p class="timer-clock" id="timer-clock">${clock(timerSeconds(timer))}</p><div class="timer-buttons"><button type="button" class="timer-button" id="timer-toggle" aria-label="${timer.running ? 'Pause' : 'Resume'}">${timer.running ? '❚❚' : '▶'}</button><button type="button" class="timer-button stop" id="timer-stop" aria-label="Stop and log the time">■</button></div>`
      : mine.length
        ? `<p class="timer-clock idle">00:00:00</p><div class="timer-start"><select id="timer-story" aria-label="Story to time">${mine
            .map((issue) => `<option value="${issue.id}">${html(issue.title)}</option>`)
            .join(
              '',
            )}</select><button type="button" class="timer-button" id="timer-start" aria-label="Start the timer">▶</button></div>`
        : '<p class="timer-story">Nothing of yours in the sprint to time.</p>'
  }</section>`;
};

export const overview = () => {
  const sprint = activeSprint();
  const action = state.sprints.length
    ? `<button class="button dark" id="new-issue">${icon('plus', 16)}Add story</button><button class="button outline" id="write-update">${spark(14)}Stakeholder update</button>`
    : `<button class="button dark" id="new-sprint">${icon('plus', 16)}Create first sprint</button>`;
  const about = [sprint.name, sprint.goal].filter(Boolean).map(html).join(' · ');
  // The sprint's figures and the dashboard first, as the day starts; the
  // written read on it and the activity underneath, for whoever wants more.
  return `${onboarding()}${head('Dashboard', html(sprint.name), sprint.start ? `${about}. Plan, prioritise and finish it together.` : sprintRange(sprint), action)}${updatePanel()}${digestPanel()}${statCards(sprint)}<div class="dashboard">
    <div class="dash-left">
      <div class="dash-row dash-top">
        <section class="panel days-card"><div class="panel-head"><h2>Sprint days</h2><span class="subhead">Points finished each day</span></div>${sprintDays()}</section>
        ${nextUp(sprint)}
      </div>
      <div class="dash-row dash-bottom">
        ${teamWork()}
        ${sprintGauge()}
      </div>
    </div>
    <div class="dash-right">
      ${epicCard()}
      ${timerCard()}
    </div>
  </div>${insightPanel()}${state.activities.length ? activityPanel() : ''}`;
};
export const activityPanel = () =>
  `<section class="activity-section"><div class="section-title"><h2>Recent activity</h2><span class="subhead">Last 30 workspace events</span></div><div class="activity-list">${
    state.activities
      .slice(0, 6)
      .map(
        (activity) =>
          `<div class="activity-item"><i class="activity-dot ${activity.tone}"></i><span>${html(activity.message)}</span><time>${
            localDay(new Date(activity.at)) === localDay()
              ? new Date(activity.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
              : new Date(activity.at).toLocaleDateString([], { day: 'numeric', month: 'short' })
          }</time></div>`,
      )
      .join('') || '<p class="subhead">Your team activity will appear here.</p>'
  }</div></section>`;
export const teamPanel = () =>
  `<section><div class="section-title"><h2>Team capacity</h2><a href="#" data-view="team">View team →</a></div><div class="members">${state.members
    .map((member) => {
      const m = memberStats(member);
      // Hours and utilisation beside the bar: a bar alone says "some" and
      // leaves the reader to guess what it is a share of.
      return `<div class="member"><div class="person"><i class="avatar">${initials(m.name)}</i>${html(m.name)}</div><small>${html(m.focus)}</small><div class="meter${m.utilization > 100 ? ' over' : ''}"><i style="width:${Math.min(100, m.utilization)}%"></i></div><span class="member-load">${Math.round(m.hours)}h<small> of ${Math.round(m.available)}h</small></span><span>${m.points} pts</span></div>`;
    })
    .join('')}</div></section>`;
export const sprintPanel = () =>
  `<section style="margin-top:38px"><div class="section-title"><h2>Recent sprints</h2><a href="#" data-view="sprints">See all →</a></div><div class="sprint-list">${state.sprints
    .slice(0, 2)
    .map(
      (sprint) =>
        `<div class="sprint-row"><strong>${html(sprint.name)}${sprint.goal ? ` · ${html(sprint.goal)}` : ''}</strong><span>${sprint.start.slice(5)} — ${sprint.end.slice(5)}</span><span>${historyFor(sprint.id).delivered_points} / ${sprint.commitment} pts</span><b class="pill">${sprint.status}</b></div>`,
    )
    .join('')}</div></section>`;
/** Committed against delivered, per sprint. The one chart a lead is asked about. */
const velocityChart = (rows) => {
  if (rows.length < 1) {
    return '<div class="chart-empty">Velocity appears once a sprint has finished.</div>';
  }
  const width = 560;
  const height = 210;
  const pad = { top: 12, right: 12, bottom: 34, left: 34 };
  const ceiling = Math.max(...rows.flatMap((row) => [row.committed, row.delivered]), 1);
  const band = (width - pad.left - pad.right) / rows.length;
  const barWidth = Math.min(26, (band - 10) / 2);
  const y = (value) => pad.top + (1 - value / ceiling) * (height - pad.top - pad.bottom);
  const base = y(0);

  return `<svg class="velocity" viewBox="0 0 ${width} ${height}" role="img" aria-label="Committed against delivered points per sprint">
    <line class="axis" x1="${pad.left}" y1="${base}" x2="${width - pad.right}" y2="${base}" />
    <text class="tick" x="${pad.left - 8}" y="${y(ceiling) + 4}">${ceiling}</text>
    <text class="tick" x="${pad.left - 8}" y="${base + 4}">0</text>
    ${rows
      .map((row, index) => {
        const left = pad.left + band * index + (band - barWidth * 2 - 4) / 2;
        return `<g>
          <rect class="bar-committed" x="${left}" y="${y(row.committed)}" width="${barWidth}" height="${Math.max(1, base - y(row.committed))}" rx="3"><title>${html(row.name)}: ${row.committed} committed</title></rect>
          <rect class="bar-delivered" x="${left + barWidth + 4}" y="${y(row.delivered)}" width="${barWidth}" height="${Math.max(1, base - y(row.delivered))}" rx="3"><title>${html(row.name)}: ${row.delivered} delivered</title></rect>
          <text class="tick" x="${left + barWidth + 2}" y="${height - 12}">${html(row.short)}</text>
        </g>`;
      })
      .join('')}
  </svg>
  <p class="chart-key"><b class="key-committed"></b> committed <b class="key-delivered"></b> delivered</p>`;
};

export const analytics = () => {
  // Newest last, so the chart reads left to right through time.
  const rows = state.sprints
    .slice()
    .sort((a, b) => (a.start || '').localeCompare(b.start || ''))
    .map((sprint) => ({
      name: sprint.name,
      short: sprint.name.replace(/[^0-9]/g, '') || sprint.name.slice(0, 3),
      closed: Boolean(sprint.closed_at),
      committed: sprint.commitment || 0,
      delivered: historyFor(sprint.id).delivered_points,
    }));
  // Finished means closed, not merely "has a commitment" -- which every sprint
  // has. Counting the sprint still running dragged the average down with its
  // partial delivery, so this tile and the forecast beside it disagreed about
  // the same number.
  const finished = rows.filter((row) => row.closed && row.committed > 0);
  const averageVelocity = finished.length
    ? Math.round(finished.reduce((sum, row) => sum + row.delivered, 0) / finished.length)
    : 0;
  const predictability = finished.length
    ? Math.round(
        (finished.reduce((sum, row) => sum + Math.min(1, row.delivered / row.committed), 0) /
          finished.length) *
          100,
      )
    : 0;
  const logged = Object.entries(state.history?.hours_by_member || {});
  const hours = logged.reduce((sum, [, worked]) => sum + Number(worked || 0), 0);
  const deliveredPoints = rows.reduce((sum, row) => sum + row.delivered, 0);
  const perPoint = deliveredPoints ? (hours / deliveredPoints).toFixed(1) : '—';

  // Grouped from everyone who logged, not from who is on the team today: hours
  // worked by someone who has since left were dropping out of these bars while
  // still counting in the total above them.
  const names = new Map(state.members.map((member) => [member.id, member.name]));
  const totals = new Map();
  for (const [memberId, worked] of logged) {
    const key = names.has(memberId) ? memberId : 'former';
    totals.set(key, (totals.get(key) || 0) + Number(worked || 0));
  }
  const byPerson = [...totals]
    .map(([key, worked]) => ({ name: names.get(key) || 'Former teammates', hours: worked }))
    .sort((a, b) => b.hours - a.hours);
  const peak = Math.max(...byPerson.map((row) => row.hours), 1);

  const tile = (value, label, note) =>
    `<div class="stat"><strong>${value}</strong><span>${label}</span><small>${note}</small></div>`;

  return `${head('Analytics', 'How the team actually delivers', 'Measured from finished stories and logged hours, not estimates.')}
    <div class="stats">
      ${tile(averageVelocity || '—', 'Average velocity', `points per sprint across ${finished.length || 0}`)}
      ${tile(predictability ? `${predictability}%` : '—', 'Predictability', 'of what was committed')}
      ${tile(perPoint === '—' ? '—' : `${perPoint}h`, 'Hours per point', 'what the planner estimates with')}
      ${tile(Math.round(hours) || '—', 'Hours logged', 'across every sprint')}
    </div>
    <div class="panel burndown-panel"><div class="panel-head"><div><h2>Burndown</h2><p>Points outstanding per working day</p></div><span class="pill">${html(activeSprint().name)}</span></div>${burndownChart()}</div>
    ${forecastPanel()}
    <div class="grid-two">
      <div class="panel">
        <div class="panel-head"><div><h2>Velocity</h2><p>Committed against delivered, per sprint</p></div></div>
        ${velocityChart(rows)}
      </div>
      <div class="panel">
        <div class="panel-head"><div><h2>Where the hours went</h2><p>Logged work by person</p></div></div>
        ${
          byPerson.some((row) => row.hours)
            ? `<div class="hours-list">${byPerson
                .map(
                  (row) => `<div class="hours-row">
                    <span class="person"><i class="avatar">${initials(row.name)}</i>${html(row.name)}</span>
                    <span class="load-bar"><i style="width:${Math.round((row.hours / peak) * 100)}%"></i></span>
                    <span class="figure">${Math.round(row.hours)}h</span>
                  </div>`,
                )
                .join('')}</div>`
            : '<div class="chart-empty">Log work against the sprint to see where time goes.</div>'
        }
      </div>
    </div>`;
};

export const sprints = () => {
  const inYear = state.sprints
    .filter((sprint) => (sprint.start || '').startsWith(String(state.year)))
    .sort((a, b) => (b.start || '').localeCompare(a.start || ''));
  const current = activeSprint();

  const row = (sprint) => {
    const totals = historyFor(sprint.id);
    const delivered = totals.delivered_points;
    const open = totals.stories - totals.done_stories;
    const share = sprint.commitment
      ? Math.min(100, Math.round((delivered / sprint.commitment) * 100))
      : 0;
    const closed = Boolean(sprint.closed_at);
    const isCurrent = sprint.id === current.id && !closed;
    return `<article class="sprint-card${isCurrent ? ' current' : ''}${closed ? ' closed' : ''}">
      <div class="sprint-card-head">
        <div>
          <h3>${html(sprint.name)}</h3>
          <p>${sprint.goal ? html(sprint.goal) : 'No goal set'}</p>
        </div>
        <span class="pill${isCurrent ? ' marked' : ''}">${html(sprint.status)}</span>
      </div>
      <div class="sprint-figures">
        <span><b>${delivered}</b> of ${sprint.commitment} pts</span>
        <span>${html(sprint.start)} → ${html(sprint.end)}</span>
        <span>${open} open ${open === 1 ? 'story' : 'stories'}</span>
      </div>
      <div class="meter"><i style="width:${share}%"></i></div>
      ${
        closed
          ? `<div class="sprint-card-actions"><p class="sprint-note">Closed. Kept as history.</p><button class="button ai-outline" data-retro="${sprint.id}">${spark(13)}Retrospective</button></div>`
          : `<div class="sprint-card-actions">
              <button class="button outline" data-edit-sprint="${sprint.id}">Edit</button>
              <button class="button outline" data-close-sprint="${sprint.id}">Close sprint</button>
              ${totals.stories ? '' : `<button class="button outline danger" data-delete-sprint="${sprint.id}">Delete</button>`}
              <button class="button ai-outline" data-retro="${sprint.id}">${spark(13)}Retrospective</button>
            </div>`
      }
    </article>`;
  };

  return `${head('Sprints', 'Sprint history', 'Every sprint this team has run, and how each one landed.', '<button class="button dark" id="new-sprint">+ New sprint</button>')}
    ${retroPanel()}
    <div class="year-nav">
      <button class="button outline" id="prev-year" aria-label="Previous year">←</button>
      <strong>${state.year}</strong>
      <button class="button outline" id="next-year" aria-label="Next year">→</button>
      <span>${inYear.length} ${inYear.length === 1 ? 'sprint' : 'sprints'}</span>
    </div>
    ${
      inYear.length
        ? `<div class="sprint-grid">${inYear.map(row).join('')}</div>`
        : '<div class="chart-empty">No sprints ran in ' + state.year + '.</div>'
    }`;
};

export const calendar = () => {
  const cursor = new Date(`${state.month}-01T12:00:00`);
  const year = cursor.getFullYear();
  const monthIndex = cursor.getMonth();
  const monthName = cursor.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  const iso = (day) => `${state.month}-${String(day).padStart(2, '0')}`;

  // Weeks start Monday, so Sunday (0) sits at the end.
  const firstWeekday = (new Date(year, monthIndex, 1).getDay() + 6) % 7;
  const daysInMonth = new Date(year, monthIndex + 1, 0).getDate();
  const sprint = activeSprint();
  const today = localDay();

  const byMember = new Map(state.members.map((member) => [member.id, member]));
  const leaveOn = (date) =>
    state.holidays.filter((leave) => date >= leave.start_date && date <= leave.end_date);

  const cells = [];
  for (let blank = 0; blank < firstWeekday; blank += 1) {
    cells.push('<div class="cal-cell empty"></div>');
  }
  for (let day = 1; day <= daysInMonth; day += 1) {
    const date = iso(day);
    const weekday = new Date(year, monthIndex, day).getDay();
    const weekend = weekday === 0 || weekday === 6;
    const inSprint = sprint.start && date >= sprint.start && date <= sprint.end;
    const away = leaveOn(date);
    const chips = away
      .slice(0, 3)
      .map((leave) => {
        const person = byMember.get(leave.member_id);
        const name = leave.member_id ? person?.name || 'Teammate' : 'Everyone';
        const label = `${name} — ${leave.reason || 'Leave'}${leave.half_day ? ' (half day)' : ''}`;
        return `<i class="cal-away${leave.member_id ? '' : ' team'}" title="${html(label)}">${leave.member_id ? initials(name) : 'All'}</i>`;
      })
      .join('');
    const classes = [
      'cal-cell',
      weekend ? 'weekend' : '',
      inSprint ? 'in-sprint' : '',
      date === today ? 'today' : '',
      away.length ? 'has-leave' : '',
    ]
      .filter(Boolean)
      .join(' ');
    cells.push(
      `<button class="${classes}" data-book-leave="${date}" aria-label="Book leave on ${date}">
        <span class="cal-day">${day}</span>
        <span class="cal-chips">${chips}${away.length > 3 ? `<i class="cal-away more">+${away.length - 3}</i>` : ''}</span>
      </button>`,
    );
  }

  const upcoming = state.holidays
    .filter((leave) => leave.end_date >= today)
    .sort((a, b) => a.start_date.localeCompare(b.start_date))
    .slice(0, 6)
    .map((leave) => {
      const person = byMember.get(leave.member_id);
      const span =
        leave.start_date === leave.end_date
          ? leave.start_date
          : `${leave.start_date} → ${leave.end_date}`;
      return `<div class="leave-row">
        <span class="person"><i class="avatar">${leave.member_id ? initials(person ? person.name : '?') : 'All'}</i>${html(leave.member_id ? person?.name || 'Teammate' : 'Everyone')}</span>
        <span>${html(span)}${leave.half_day ? ' · half day' : ''}</span>
        <span class="reason">${html(leave.reason || 'Leave')}</span>
        <button class="link-danger" data-remove-leave="${leave.id}" aria-label="Remove this leave">Remove</button>
      </div>`;
    })
    .join('');

  return `${head(
    'Calendar',
    'Who is away',
    'Leave reduces the hours the planner has to work with. Click any day to book it.',
    '<button class="button" id="calendar-subscribe">Subscribe</button><button class="button dark" id="add-holiday">+ Book leave</button>',
  )}
  ${
    state.feed
      ? `<section class="panel feed-panel"><div class="panel-head"><div><h2>Subscribe in your calendar</h2><p>Sprints, everyone’s leave and the standup, in Google Calendar, Outlook or Apple Calendar. Add it “from URL”; it keeps itself up to date.</p></div><button type="button" class="drawer-close" id="feed-close" aria-label="Close">✕</button></div><div class="feed-row"><input id="feed-url" readonly value="${html(state.feed)}" aria-label="Calendar address" /><button type="button" class="button dark" id="feed-copy">Copy</button></div><p class="muted-note">Anyone with this address can see this calendar, so keep it to yourself. <button type="button" class="link-danger" id="feed-reset">Make a new address</button> and the old one stops working.</p></section>`
      : ''
  }
  <div class="panel">
    <div class="panel-head">
      <div><h2>${html(monthName)}</h2><p>${sprint.start ? `${html(sprint.name)} runs ${html(sprint.start)} to ${html(sprint.end)}` : 'No sprint running'}</p></div>
      <div class="month-nav">
        <button class="button outline" id="prev-month" aria-label="Previous month">←</button>
        <button class="button outline" id="this-month">Today</button>
        <button class="button outline" id="next-month" aria-label="Next month">→</button>
      </div>
    </div>
    <div class="cal-scroll"><div class="cal-grid">
      ${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((day) => `<b class="cal-head">${day}</b>`).join('')}
      ${cells.join('')}
    </div></div>
    <p class="cal-legend"><i class="swatch sprint"></i> sprint days <i class="swatch leave"></i> someone away</p>
  </div>
  <div class="section-title" style="margin-top:var(--s6)"><h2>Upcoming leave</h2></div>
  ${upcoming ? `<div class="leave-list">${upcoming}</div>` : '<div class="chart-empty">No leave booked. Click a day above to add some.</div>'}`;
};

export const team = () => {
  const away = (member) => {
    const today = localDay();
    const days = state.holidays
      .filter((leave) => leave.member_id === member.id && leave.end_date >= today)
      .map((leave) =>
        leave.start_date === leave.end_date
          ? leave.start_date.slice(5)
          : `${leave.start_date.slice(5)}–${leave.end_date.slice(5)}`,
      );
    return days.length ? `Away ${days.slice(0, 2).join(', ')}` : 'No leave booked';
  };
  const rows = state.members
    .map((member) => {
      const stats = memberStats(member);
      return `<div class="team-row" data-member="${member.id}">
        <div class="person"><i class="avatar">${initials(member.name)}</i><span>${html(member.name)}${
          isOwner() && member.id !== state.project.owner_id
            ? `<select class="role-select" data-role-member="${member.id}" aria-label="Role for ${html(member.name)}"><option value="member"${member.role === 'Lead' ? '' : ' selected'}>Member</option><option value="lead"${member.role === 'Lead' ? ' selected' : ''}>Lead</option></select>`
            : `<small>${html(member.role)}</small>`
        }</span></div>
        <label class="field"><span>Hours a day</span><input type="number" min="1" max="24" step="0.5" value="${member.capacityPerDay ?? 8}" data-field="capacity_hours_per_day" /></label>
        <label class="field wide"><span>Skills the planner matches on</span><input type="text" value="${html(member.skills || '')}" placeholder="React, Postgres, CI" data-field="skills" /></label>
        <label class="field"><span>GitHub username</span><input type="text" value="${html(member.githubLogin || '')}" placeholder="gracehopper" data-field="github_login" /></label>
        <div class="team-meta">
          <span class="meter"><i style="width:${Math.min(100, stats.utilization)}%"></i></span>
          <small>${stats.utilization}% used · ${away(member)}</small>
        </div>
        <div class="team-actions">
          <button class="button outline" data-save-member="${member.id}">Save</button>
          ${
            isOwner() && member.id !== state.project.owner_id
              ? `<button class="link-danger" data-remove-member="${member.id}">Remove</button>`
              : ''
          }
        </div>
      </div>`;
    })
    .join('');
  const current = state.project?.timezone || 'UTC';
  // The saved zone is always offered. Browsers spell some zones the old way
  // ("Asia/Calcutta"), and a saved "Asia/Kolkata" missing from the list left
  // nothing selected -- so saving any other setting moved the team to UTC.
  const zones = [
    ...new Set([current, 'UTC', ...(Intl.supportedValuesOf?.('timeZone') || [])]),
  ].sort();
  const settings = isLead()
    ? `<section class="panel project-settings">
      <div class="panel-head"><div><h2>Project settings</h2><p>“Today” for the standup, the burndown, reviews and when a story was finished is the date in this timezone.</p></div></div>
      <form id="project-settings" class="board-tools">
        <label>Timezone<select id="project-timezone">${zones
          .map((zone) => `<option${zone === current ? ' selected' : ''}>${html(zone)}</option>`)
          .join('')}</select></label>
        <label>Post standup to Slack at<input type="time" id="standup-time" value="${html(state.project?.standup_post_time || '')}" /></label>
        <label>Remind about journals at<input type="time" id="reminder-time" value="${html(state.project?.journal_reminder_time || '')}" /></label>
        <button class="button dark" type="submit">Save settings</button>
      </form>
      <p class="muted-note">Weekdays only, in the timezone above. Leave a time empty to turn it off. Reminders go to whoever has written nothing that day and is not away.</p>
      <div class="board-tools slack-tools">
        ${
          state.integrations?.github_connected
            ? '<span class="pill">GitHub connected</span><button class="link-danger" id="github-disconnect" type="button">Disconnect</button>'
            : '<button class="button" id="github-connect" type="button">Connect GitHub</button>'
        }
        ${
          state.githubSetup
            ? `<div class="github-setup"><p><b>Add this webhook to your repository</b>, for pull request events only. The secret is shown once.</p><code>${html(location.origin)}${html(state.githubSetup.webhook_path)}</code><code>${html(state.githubSetup.secret)}</code><p class="muted-note">A merged pull request naming a story (${html(state.project?.key || 'ATL')}-12, in its title, body or branch) marks that story done.</p><button class="button" id="github-done" type="button">Done</button></div>`
            : ''
        }
      </div>
      <div class="board-tools slack-tools">
        ${
          state.integrations?.slack_connected
            ? `<span class="pill">Slack connected</span><button class="button" id="slack-post" type="button">Post today’s standup now</button><button class="link-danger" id="slack-disconnect" type="button">Disconnect</button>`
            : `<label>Slack webhook<input type="url" id="slack-webhook" placeholder="https://hooks.slack.com/services/…" /></label><button class="button" id="slack-connect" type="button">Connect Slack</button>`
        }
      </div>
      <div class="board-tools slack-tools">
        ${
          state.integrations?.sentry_connected
            ? `<span class="pill">Sentry connected</span><code class="webhook-address">${html(location.origin)}/integrations/sentry/${html(state.project.id)}</code><button class="link-danger" id="sentry-disconnect" type="button">Disconnect</button>`
            : `<label>Sentry client secret<input type="password" id="sentry-secret" autocomplete="off" placeholder="From your Sentry integration" /></label><button class="button" id="sentry-connect" type="button">Connect Sentry</button>`
        }
      </div>
      <div class="board-tools slack-tools">
        ${
          state.integrations?.slack_command_connected
            ? `<span class="pill">/standup connected</span><code class="webhook-address">${html(location.origin)}/integrations/slack/${html(state.project.id)}/command</code><button class="link-danger" id="slack-command-disconnect" type="button">Disconnect</button>`
            : `<label>Slack signing secret<input type="password" id="slack-signing-secret" autocomplete="off" placeholder="For the /standup command" /></label><button class="button" id="slack-command-connect" type="button">Turn on /standup</button>`
        }
      </div>
      <p class="muted-note">With /standup on, people answer the standup in Slack and it lands in their journal. In your Slack app, make a /standup slash command whose request URL is the address shown once it is on.</p>
      <p class="muted-note">New GitHub issues and Sentry errors arrive in the backlog's triage list, drafted as stories, for someone to take in or dismiss. For Sentry, make an internal integration with an issue webhook to the address shown once connected.</p>
      ${
        isOwner() && state.members.length > 1
          ? `<div class="board-tools transfer-tools">
        <label>Hand the project to<select id="transfer-to">${state.members
          .filter((member) => member.id !== state.project.owner_id)
          .map((member) => `<option value="${member.id}">${html(member.name)}</option>`)
          .join('')}</select></label>
        <button class="button" id="transfer-project" type="button">Hand over ownership</button>
      </div>`
          : ''
      }
    </section>`
    : '';
  const waiting = pendingInvites();
  // Leads only, because only a lead can read or cancel them -- and only when
  // somebody is actually waiting. An empty panel here is a screen of nothing on
  // the view a lead opens most, and the count is in the people panel already.
  const invited =
    isLead() && waiting.length
      ? `<div class="panel">
      <div class="panel-head"><div><h2>${waiting.length} pending ${waiting.length === 1 ? 'invitation' : 'invitations'}</h2><p>Nobody counts toward capacity until they accept.</p></div></div>
      <div class="invite-list">${waiting
        .map(
          (invite) => `<div class="invite-row">
        <i class="avatar">${initials(invite.email)}</i>
        <div class="invite-who"><strong>${html(invite.email)}</strong><small>Invitation expires ${html((invite.expires_at || '').slice(0, 10))}</small></div>
        <button class="link-danger" data-cancel-invite="${invite.id}">Cancel</button>
      </div>`,
        )
        .join('')}</div>
    </div>`
      : '';
  return `${head('Team', 'People and capacity', 'Hours and skills are what the planner assigns against. Edit them here.', isLead() ? '<button class="button dark" id="invite-team">+ Invite teammate</button>' : '')}
    <div class="panel">
      <div class="panel-head"><div><h2>${state.members.length} ${state.members.length === 1 ? 'person' : 'people'}</h2><p>${waiting.length} pending ${waiting.length === 1 ? 'invitation' : 'invitations'}</p></div><button class="button outline" id="book-leave-team">+ Book leave</button></div>
      <div class="team-list">${rows || '<div class="chart-empty">Invite teammates to plan against their capacity.</div>'}</div>
    </div>
    ${invited}
    ${settings}`;
};

const STATES = [
  ['todo', 'To do'],
  ['in_progress', 'In progress'],
  ['done', 'Done'],
];

/**
 * The board's columns, in state order: every "to do" column before every "in
 * progress" one, so a column added later lands where its state says.
 */
export const boardColumns = () => {
  const columns = state.project?.columns?.length
    ? state.project.columns
    : STATES.map(([id, name]) => ({ id, name, status: id, limit: null }));
  const rank = (column) => STATES.findIndex(([id]) => id === column.status);
  return columns
    .map((column, index) => [column, index])
    .sort(([a, i], [b, j]) => rank(a) - rank(b) || i - j)
    .map(([column]) => column);
};

/** The column a story shows in: its own while that fits its state, else its state's first. */
export const columnOf = (issue) => {
  const columns = boardColumns();
  return (
    columns.find((column) => column.id === issue.column && column.status === issue.status) ||
    columns.find((column) => column.status === issue.status) ||
    columns[0]
  );
};

/** A lead's editor for the board's columns, open above the board. */
const columnEditor = () => {
  const draft = state.columnsDraft;
  if (!draft) return '';
  return `<section class="panel column-editor">
    <div class="panel-head"><div><h2>Board columns</h2><p>Each column is one of to do, in progress or done, which is what the standup, the burndown and the planner read. A limit is shown, never enforced.</p></div></div>
    <ol class="column-rows">${draft
      .map(
        (column, index) => `<li class="column-row">
        <label>Name<input data-col-name="${index}" value="${html(column.name)}" maxlength="30" required /></label>
        <label>Counts as<select data-col-status="${index}">${STATES.map(([id, name]) => `<option value="${id}"${column.status === id ? ' selected' : ''}>${name}</option>`).join('')}</select></label>
        <label>Limit<input data-col-limit="${index}" type="number" min="1" max="99" value="${column.limit ?? ''}" placeholder="None" /></label>
        <button type="button" class="link-danger" data-col-remove="${index}"${draft.length <= 3 ? ' disabled' : ''}>Remove</button>
      </li>`,
      )
      .join('')}</ol>
    <div class="plan-actions"><button type="button" class="button" id="column-add"${draft.length >= 10 ? ' disabled' : ''}>+ Add column</button><button type="button" class="button dark" id="columns-save">Save columns</button><button type="button" class="button" id="columns-cancel">Cancel</button></div>
  </section>`;
};

/** Whether a story passes the epic and label filters, which board and backlog share. */
export const filtered = (issue) =>
  (state.issueEpic === 'all' ||
    (state.issueEpic === 'none' ? !issue.epicId : issue.epicId === state.issueEpic)) &&
  (state.issueLabel === 'all' || (issue.labels || []).includes(state.issueLabel));

/** An epic's chip: its name, and a dot of a colour that is its own across the workspace. */
const epicChip = (epic) =>
  `<span class="epic-chip" style="--hue:${(state.epics.indexOf(epic) * 67) % 360}">${html(epic.name)}</span>`;

const tags = (issue) => {
  const epic = state.epics.find((item) => item.id === issue.epicId);
  const chips = [
    epic ? epicChip(epic) : '',
    ...(issue.labels || []).map((label) => `<span class="label-chip">${html(label)}</span>`),
  ].join('');
  return chips ? `<div class="issue-tags">${chips}</div>` : '';
};

const issueCard = (issue) => {
  const owner = state.members.find((member) => member.id === issue.assignee);
  const waiting = (issue.blockedBy || [])
    .map((id) => state.issues.find((item) => item.id === id))
    .filter((blocker) => blocker && blocker.status !== 'done');
  // The key a pull request names, so the board and GitHub talk about the same
  // story. Stories made before numbering have none, and simply show none.
  const key = issue.number ? `${state.project?.key || ''}-${issue.number}` : '';
  return `<article class="issue-card${waiting.length ? ' blocked' : ''}${issue.risk ? ' at-risk' : ''}${issue.status === 'done' ? ' done' : ''}" draggable="true" data-issue="${issue.id}" tabindex="0" role="button" aria-label="Open ${html(issue.title)}">
    ${waiting.length ? `<p class="blocked-flag" title="${html(waiting.map((b) => b.title).join(', '))}">Waiting on ${html(waiting[0].title)}${waiting.length > 1 ? ` +${waiting.length - 1}` : ''}</p>` : ''}
    ${issue.risk ? `<p class="risk-flag" title="${html(issue.risk)}">${icon('standup', 12)}Running long</p>` : ''}
    <div class="issue-type"><span class="issue-key">${html(key || issue.type || 'story')}</span><span class="issue-points">${issue.points} pts</span></div>
    <h3>${html(issue.title)}</h3>
    ${plainText(issue.description) ? `<p class="issue-note">${html(plainText(issue.description).slice(0, 90))}${plainText(issue.description).length > 90 ? '…' : ''}</p>` : ''}
    ${tags(issue)}
    <div class="issue-foot">
      ${
        owner
          ? `<i class="avatar" title="${html(owner.name)}">${initials(owner.name)}</i><small>${html(owner.name.split(' ')[0])}</small>`
          : '<i class="avatar none" title="Unassigned">–</i><small class="muted">Unassigned</small>'
      }
      ${issue.type && issue.type !== 'story' ? `<span class="issue-tag ${html(issue.type)}">${html(issue.type)}</span>` : ''}
      ${issue.pullRequests?.length ? `<span class="issue-pull ${html(issue.pullRequests[0].state)}" title="Pull request #${issue.pullRequests[0].number}, ${html(issue.pullRequests[0].state)}">${icon('pull', 13)}${issue.pullRequests.length > 1 ? issue.pullRequests.length : ''}</span>` : ''}
      ${issue.checklist?.length ? `<span class="issue-checks${issue.checklist.every((item) => item.done) ? ' complete' : ''}" title="Checklist">${icon('check', 13)}${issue.checklist.filter((item) => item.done).length}/${issue.checklist.length}</span>` : ''}
      ${issue.commentCount ? `<span class="issue-comments" title="${issue.commentCount} ${issue.commentCount === 1 ? 'comment' : 'comments'}">${icon('comment', 13)}${issue.commentCount}</span>` : ''}
    </div>
  </article>`;
};

export const work = () => {
  const sprint = activeSprint();
  const query = state.issueQuery.toLowerCase();
  const inSprint = state.issues.filter((issue) => !issue.sprintId || issue.sprintId === sprint.id);
  const visible = inSprint.filter(
    (issue) =>
      (!query ||
        issue.title.toLowerCase().includes(query) ||
        (issue.description || '').toLowerCase().includes(query)) &&
      (state.issueAssignee === 'all' ||
        (state.issueAssignee === 'none'
          ? !issue.assignee
          : issue.assignee === state.issueAssignee)) &&
      filtered(issue),
  );
  const labels = [
    ...new Set([
      ...inSprint.flatMap((issue) => issue.labels || []),
      ...(state.issueLabel === 'all' ? [] : [state.issueLabel]),
    ]),
  ].sort();
  const committed = inSprint.reduce((sum, issue) => sum + Number(issue.points), 0);
  const done = inSprint
    .filter((issue) => issue.status === 'done')
    .reduce((sum, issue) => sum + Number(issue.points), 0);
  const coverage = sprint.commitment ? Math.round((committed / sprint.commitment) * 100) : 0;

  const shown = boardColumns();
  const columns = shown
    .map((column) => {
      const cards = visible.filter((issue) => columnOf(issue).id === column.id);
      const points = cards.reduce((sum, issue) => sum + Number(issue.points), 0);
      // Against everything in it, not what the filters leave showing.
      const held = inSprint.filter((issue) => columnOf(issue).id === column.id).length;
      const over = column.limit && held > column.limit;
      return `<section class="board-column${over ? ' over-limit' : ''}" data-column="${html(column.id)}">
      <div class="board-column-head"><h2>${html(column.name)}</h2><span${over ? ` title="Over its limit of ${column.limit}"` : ''}>${column.limit ? `${held} / ${column.limit}` : cards.length} · ${points} pts</span></div>
      <div class="board-drop" data-drop="${html(column.id)}">
        ${cards.map(issueCard).join('') || '<p class="empty-column">Drop work here.</p>'}
      </div>
    </section>`;
    })
    .join('');

  return `${head(
    'Board',
    'Sprint work',
    state.sprints.length
      ? `Everything committed to ${html(sprint.name)}.`
      : 'Create a sprint, then add the work it commits to.',
    '<button class="button dark" id="new-issue">+ Add story</button>',
  )}
    <div class="planning-signal">
      <div><span class="eyebrow">Planning signal</span><strong>${committed} / ${sprint.commitment} pts scoped</strong><p>${coverage > 100 ? `Overcommitted by ${committed - sprint.commitment} points.` : `${sprint.commitment - committed} points of sprint room remain.`}</p></div>
      <div class="planning-meter"><i style="width:${Math.min(100, coverage)}%"></i></div>
      <span class="planning-status ${coverage > 100 ? 'warning' : ''}">${done} pts done</span>
    </div>
    <div class="board-tools">
      <label>Find work<input id="issue-search" value="${html(state.issueQuery)}" placeholder="Title or description…" /></label>
      <label>Assignee<select id="issue-assignee"><option value="all">Everyone</option><option value="none"${state.issueAssignee === 'none' ? ' selected' : ''}>Unassigned</option>${state.members
        .map(
          (member) =>
            `<option value="${member.id}"${state.issueAssignee === member.id ? ' selected' : ''}>${html(member.name)}</option>`,
        )
        .join('')}</select></label>
      ${
        state.epics.length
          ? `<label>Epic<select id="issue-epic"><option value="all">All</option><option value="none"${state.issueEpic === 'none' ? ' selected' : ''}>No epic</option>${state.epics
              .map(
                (epic) =>
                  `<option value="${epic.id}"${state.issueEpic === epic.id ? ' selected' : ''}>${html(epic.name)}</option>`,
              )
              .join('')}</select></label>`
          : ''
      }
      ${
        labels.length
          ? `<label>Label<select id="issue-label"><option value="all">All</option>${labels
              .map(
                (label) =>
                  `<option${state.issueLabel === label ? ' selected' : ''}>${html(label)}</option>`,
              )
              .join('')}</select></label>`
          : ''
      }
      <span>${visible.length} of ${inSprint.length} issues</span>
      ${isLead() && !state.columnsDraft ? '<button type="button" class="button" id="edit-columns">Edit columns</button>' : ''}
    </div>
    ${columnEditor()}
    <div class="board" style="--columns:${shown.length}">${columns}</div>
    ${issuePanel()}`;
};

/** The open story, as a side panel. Nothing else on the board moves. */
/** Every story in the project, wherever it sits. */

const moment = (iso) =>
  new Date(iso).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

/**
 * A comment's text with the people it mentions picked out. Escaped first, so
 * nothing anyone writes becomes markup; only the names the server found as
 * mentions are wrapped.
 */
const withMentions = (comment) => {
  const escape = (value) => html(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // Its Markdown first -- escaped, then formatted -- and mentions picked out of
  // the text between tags only, never inside an attribute.
  let text = markdown(comment.text);
  for (const id of comment.mentions || []) {
    const member = state.members.find((item) => item.id === id);
    if (!member) continue;
    // Full name first, so "@Priya Nair" is one mention rather than "@Priya" and a stray word.
    const pattern = new RegExp(
      `@(?:${escape(member.name)}|${escape(member.name.split(' ')[0])})\\b`,
      'gi',
    );
    text = text
      .split(/(<[^>]+>)/)
      .map((part, index) =>
        index % 2 ? part : part.replace(pattern, (found) => `<b class="mention">${found}</b>`),
      )
      .join('');
  }
  return text;
};

/** Who an @ being typed could mean: teammates whose name starts with what follows it. */
export const mentionPicks = () => {
  if (!state.mention) return [];
  const typed = state.mention.query.toLowerCase();
  return state.members
    .filter((member) => member.id !== state.user?.id)
    .filter((member) =>
      member.name
        .toLowerCase()
        .split(/\s+/)
        .some((part) => part.startsWith(typed)),
    )
    .slice(0, 6);
};

/**
 * A sprint looked back on. The facts are always shown; what went well, what to
 * change and what to do next are ticked to keep, and saved to the team's
 * memory, where the assistant and the planner will find them.
 */
const retroPanel = () => {
  const retro = state.retro;
  if (!retro) return '';
  const sprint = state.sprints.find((item) => item.id === retro.sprintId);
  if (retro.loading || !retro.data) {
    return `<section class="panel retro ai"><p class="eyebrow">${spark()}Retrospective · ${html(sprint?.name || '')}</p><div class="ask-turn ai thinking"><span></span><span></span><span></span></div></section>`;
  }
  const { data } = retro;
  const byModel = data.generated_by !== 'rules';
  const group = (name, label, items, kind) =>
    items.length
      ? `<div class="retro-group"><h3>${label}</h3><ul>${items
          .map(
            (item, index) =>
              `<li><label class="check"><input type="checkbox" data-retro-item="${name}:${index}" data-kind="${kind}" checked /> ${html(item)}</label></li>`,
          )
          .join('')}</ul></div>`
      : '';
  return `<section class="panel retro${byModel ? ' ai' : ''}">
    <div class="panel-head"><div><p class="eyebrow">${byModel ? spark() : ''}Retrospective · ${html(sprint?.name || '')}</p><h2>How the sprint went</h2></div><button type="button" class="drawer-close" id="retro-close" aria-label="Close">✕</button></div>
    <ul class="retro-facts">${data.facts.map((fact) => `<li>${html(fact)}</li>`).join('')}</ul>
    <div class="retro-groups">
      ${group('went_well', 'Went well', data.went_well, 'event')}
      ${group('to_improve', 'To improve', data.to_improve, 'event')}
      ${group('actions', 'Next time', data.actions, 'decision')}
    </div>
    ${
      data.went_well.length + data.to_improve.length + data.actions.length
        ? '<div class="plan-actions"><button class="button dark" id="retro-save">Save the ticked ones to team memory</button><span class="spacer">Next steps are kept as decisions.</span></div>'
        : ''
    }
    <p class="refresh">${byModel ? `Written by ${html(data.generated_by)}` : 'From the sprint’s data'}</p>
  </section>`;
};

/** Smaller stories proposed to replace a big one, for a person to accept. */
const splitPanel = (issue) => {
  const split = state.split;
  if (!split || split.issueId !== issue.id) return '';
  const body = split.loading
    ? '<div class="ask-turn ai thinking"><span></span><span></span><span></span></div>'
    : split.parts.length
      ? `<ol class="split-parts">${split.parts
          .map(
            (part) =>
              `<li><b>${html(part.title)}</b><span class="figure">${part.story_points ? `${part.story_points} pts` : '—'}</span>${part.description ? `<small>${html(part.description)}</small>` : ''}</li>`,
          )
          .join('')}</ol>
        <label class="check"><input type="checkbox" id="split-keep" /> Keep the original story as well</label>
        <div class="split-actions"><button class="button dark" id="split-apply">Replace with these ${split.parts.length}</button><button class="button" id="split-cancel">Cancel</button></div>`
      : `<p class="muted-note">${html(split.note)}</p><div class="split-actions"><button class="button" id="split-cancel">Close</button></div>`;
  return `<section class="split ai"><p class="eyebrow">${spark()}Split into smaller stories</p>${body}</section>`;
};

/** What the team has said on a story, and a place to say more. */
const discussion = (issue) => {
  const thread = state.comments?.issueId === issue.id ? state.comments.items : null;
  const said =
    thread === null
      ? '<p class="muted-note">Reading the discussion…</p>'
      : thread.length
        ? `<ol class="comment-list">${thread
            .map(
              (comment) => `<li class="comment">
        <i class="avatar">${initials(comment.author_name)}</i>
        <div>
          <p class="comment-meta"><strong>${html(comment.author_name)}</strong><time datetime="${html(comment.created_at)}">${html(moment(comment.created_at))}</time>${
            comment.author_id === state.user?.id
              ? `<button class="link-danger" data-delete-comment="${comment.id}">Delete</button>`
              : ''
          }</p>
          <div class="comment-text md">${withMentions(comment)}</div>
        </div>
      </li>`,
            )
            .join('')}</ol>`
        : '<p class="muted-note">Nothing said yet. Questions, decisions, and why it changed belong here.</p>';
  const picks = mentionPicks();
  const recap = state.threadSummary?.issueId === issue.id ? state.threadSummary : null;
  const summary = recap
    ? recap.loading
      ? '<div class="ask-turn ai thinking"><span></span><span></span><span></span></div>'
      : `<div class="thread-summary${recap.data.generated_by === 'rules' ? '' : ' ai'}"><p>${html(recap.data.summary)}</p>${
          recap.data.decisions.length
            ? `<p class="field-label">Decided</p><ul>${recap.data.decisions.map((line) => `<li>${html(line)}</li>`).join('')}</ul>`
            : ''
        }</div>`
    : '';
  return `<section class="discussion" aria-label="Discussion">
    <div class="discussion-head"><span class="field-label">Discussion</span>${
      thread && thread.length >= 3 && !recap
        ? `<button type="button" class="ai-inline" id="catch-up">${spark(12)}Catch me up</button>`
        : ''
    }</div>
    ${summary}
    ${said}
    <label>Add a comment<textarea id="comment-text" rows="3" placeholder="Ask, decide, explain… @name tells them" aria-autocomplete="list"${picks.length ? ' aria-controls="mention-list"' : ''}>${html(state.commentDraft)}</textarea></label>
    ${
      picks.length
        ? `<ul class="mention-list" id="mention-list" role="listbox" aria-label="People to mention">${picks
            .map(
              (member, index) =>
                `<li role="option" id="pick-${member.id}" data-pick="${member.id}" aria-selected="${index === state.mentionIndex}"${index === state.mentionIndex ? ' class="active"' : ''}><i class="avatar">${initials(member.name)}</i>${html(member.name)}</li>`,
            )
            .join('')}</ul>`
        : ''
    }
    <div class="comment-actions"><button class="button" id="post-comment"${thread === null ? ' disabled' : ''}>Comment</button><small>⌘↵ to post</small></div>
  </section>`;
};

/** What the story needs done, ticked off as it happens. Saved as each box is ticked. */
const checklist = (issue) => {
  const items = issue.checklist || [];
  const ticked = items.filter((item) => item.done).length;
  return `<section class="checklist" aria-label="Checklist">
    <p class="field-label">Checklist${items.length ? ` <small>${ticked} of ${items.length} done</small>` : ''}</p>
    ${items.length ? `<div class="planning-meter" aria-hidden="true"><i style="width:${Math.round((ticked / items.length) * 100)}%"></i></div>` : ''}
    <ul class="checklist-items">${items
      .map(
        (item) => `<li${item.done ? ' class="done"' : ''}>
        <label class="check"><input type="checkbox" data-check-item="${item.id}"${item.done ? ' checked' : ''} /> <span>${html(item.text)}</span></label>
        <button type="button" class="link-danger" data-check-remove="${item.id}" aria-label="Remove ${html(item.text)}">✕</button>
      </li>`,
      )
      .join('')}</ul>
    ${items.length < 30 ? '<input class="checklist-new" data-check-new placeholder="Add an item, then Enter" maxlength="200" aria-label="New checklist item" />' : ''}
  </section>`;
};

export const issuePanel = () => {
  const all = allStories();
  const issue = all.find((item) => item.id === state.openIssue);
  if (!issue) return '';
  const blocking = (issue.blockedBy || [])
    .map((id) => {
      const other = all.find((item) => item.id === id);
      return other
        ? `<li class="blocker${other.status === 'done' ? ' done' : ''}">
             <span>${html(other.title)}</span>
             <button class="link-danger" data-unblock="${id}">Remove</button>
           </li>`
        : '';
    })
    .join('');
  const candidates = all
    .filter((item) => item.id !== issue.id && !(issue.blockedBy || []).includes(item.id))
    .map((item) => `<option value="${item.id}">${html(item.title)}</option>`)
    .join('');
  const options = state.members
    .map(
      (member) =>
        `<option value="${member.id}"${member.id === issue.assignee ? ' selected' : ''}>${html(member.name)}</option>`,
    )
    .join('');
  return `<aside class="drawer" id="issue-drawer" role="dialog" aria-modal="true" aria-label="${html(issue.title)}">
    <div class="drawer-head">
      <span class="pill">${html(issue.type || 'story')}</span>
      <button class="drawer-close" id="close-issue" aria-label="Close">✕</button>
    </div>
    ${issue.risk ? `<p class="risk-note">${icon('standup', 14)}<span><b>Running long.</b> ${html(issue.risk)}</span></p>` : ''}
    <label class="drawer-title">Title<input id="issue-title" value="${html(issue.title)}" /></label>
    ${
      // Read as written until someone chooses to edit it.
      issue.description && state.editingDescription !== issue.id
        ? `<div class="description-view"><div class="field-label">Description <button type="button" class="link" id="edit-description">Edit</button></div><div class="md">${markdown(issue.description)}</div></div>`
        : `<label>Description<textarea id="issue-description" rows="6" placeholder="What needs to happen, and anything that makes it tricky.">${html(issue.description || '')}</textarea></label><small class="md-hint">Markdown works, and a pasted image is attached.</small>`
    }
    ${checklist(issue)}
    ${
      issue.pullRequests?.length
        ? `<section class="pull-requests" aria-label="Pull requests"><p class="field-label">Pull requests</p><ul>${issue.pullRequests
            .map(
              (pr) =>
                `<li><span class="pr-state ${html(pr.state)}">${html(pr.state)}</span><a href="${html(pr.url)}" target="_blank" rel="noopener noreferrer">#${pr.number} ${html(pr.title)}</a>${pr.author ? `<small>@${html(pr.author)}</small>` : ''}</li>`,
            )
            .join('')}</ul></section>`
        : ''
    }
    <div class="drawer-grid">
      <label>Story points<input id="issue-points" type="number" min="0" value="${issue.points}" /></label>
      <label>Status<select id="issue-state">${boardColumns()
        .map(
          (column) =>
            `<option value="${html(column.id)}"${columnOf(issue).id === column.id ? ' selected' : ''}>${html(column.name)}</option>`,
        )
        .join('')}</select></label>
    </div>
    <label>Assignee<select id="issue-owner"><option value="">Unassigned</option>${options}</select></label>
    <div class="drawer-grid">
      <label>Epic<select id="issue-epic-pick"><option value="">No epic</option>${state.epics
        .map(
          (epic) =>
            `<option value="${epic.id}"${epic.id === issue.epicId ? ' selected' : ''}>${html(epic.name)}</option>`,
        )
        .join('')}</select></label>
      <label>Labels<input id="issue-labels" value="${html((issue.labels || []).join(', '))}" placeholder="ios, payments" /></label>
    </div>
    <div class="blockers">
      <span class="field-label">Waiting on</span>
      ${blocking ? `<ul class="blocker-list">${blocking}</ul>` : '<p class="muted-note">Nothing. This can start whenever.</p>'}
      ${candidates ? `<select id="add-blocker" aria-label="Add a story it waits on"><option value="">Add a story it waits on…</option>${candidates}</select>` : ''}
    </div>
    <div class="drawer-actions">
      <button class="button dark" id="save-issue" data-issue="${issue.id}">Save changes</button>
      <button class="button" id="cancel-issue">Cancel</button>
      ${
        // Time can only be logged against a sprint, so backlog stories have no timer.
        issue.sprintId && issue.status !== 'done'
          ? state.timer?.issue_id === issue.id
            ? '<span class="timing">Being timed</span>'
            : `<button class="button" id="time-issue" data-issue="${issue.id}">▶ Start timer</button>`
          : ''
      }
      ${
        // Worth splitting: work that is not done and too big to sit comfortably in a sprint.
        issue.status !== 'done' && Number(issue.points) >= 5
          ? `<button class="button ai-outline" id="split-issue">${spark(13)}Split</button>`
          : ''
      }
    </div>
    ${splitPanel(issue)}
    ${discussion(issue)}
  </aside>`;
};

export const viewTemplate = () =>
  (
    ({ overview, work, standup, backlog, plan, memory, analytics, sprints, calendar, team })[
      state.view
    ] || overview
  )();

/**
 * The burndown the server computed, as an inline SVG.
 *
 * Points outstanding per working day against a straight ideal line. The actual
 * line stops at today because the server sends null for days that have not
 * happened, and drawing a guess there would be the same lie the old hardcoded
 * bar chart told.
 */
export const burndownChart = () => {
  // Nothing cached and the first sync still running: show the shape of what is
  // coming rather than an empty state that may turn out to be wrong.
  if (!state.summary && !state.hydrated) {
    return '<div class="skeleton chart-skeleton" aria-label="Loading the burndown"></div>';
  }
  const series = state.summary?.burndown || [];
  if (series.length < 2) {
    return '<p class="chart-empty">A burndown appears once the sprint has working days and a commitment.</p>';
  }
  const width = 560;
  const height = 168;
  const pad = { top: 14, right: 14, bottom: 26, left: 34 };
  const ceiling = Math.max(...series.map((point) => point.ideal_remaining), 1);
  const x = (index) =>
    pad.left + (index * (width - pad.left - pad.right)) / Math.max(1, series.length - 1);
  const y = (value) => pad.top + (1 - value / ceiling) * (height - pad.top - pad.bottom);
  const path = (pick) =>
    series
      .map((point, index) => [index, pick(point)])
      .filter(([, value]) => value !== null && value !== undefined)
      .map(([index, value], position) => `${position ? 'L' : 'M'}${x(index)} ${y(value)}`)
      .join(' ');

  const elapsed = series.filter((point) => point.actual_remaining !== null);
  const last = elapsed[elapsed.length - 1];
  const label = (day) => day.slice(5).replace('-', '/');

  const area =
    path((point) => point.actual_remaining) &&
    `${path((point) => point.actual_remaining)} L${x(elapsed.length - 1)} ${y(0)} L${x(0)} ${y(0)} Z`;
  // Four lines across, so a reader can place a point without tracing to the axis.
  const grid = [0, 0.25, 0.5, 0.75, 1].map((share) => y(ceiling * share));

  return `<svg class="burndown" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" role="img" aria-label="Sprint burndown: ${
    last ? `${last.actual_remaining} points remaining` : 'not started'
  }">
    <defs>
      <linearGradient id="burndown-fill" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="var(--accent)" stop-opacity="0.18" />
        <stop offset="100%" stop-color="var(--accent)" stop-opacity="0" />
      </linearGradient>
    </defs>
    ${grid.map((line) => `<line class="grid" x1="${pad.left}" y1="${line}" x2="${width - pad.right}" y2="${line}" />`).join('')}
    <text class="tick" x="${pad.left - 8}" y="${y(ceiling) + 4}">${Math.round(ceiling)}</text>
    <text class="tick" x="${pad.left - 8}" y="${y(ceiling / 2) + 4}">${Math.round(ceiling / 2)}</text>
    <text class="tick" x="${pad.left - 8}" y="${y(0) + 4}">0</text>
    <path class="ideal" d="${path((point) => point.ideal_remaining)}" />
    ${area ? `<path class="area" d="${area}" fill="url(#burndown-fill)" />` : ''}
    <path class="actual" d="${path((point) => point.actual_remaining)}" />
    ${
      last
        ? `<circle class="dot today" cx="${x(elapsed.length - 1)}" cy="${y(last.actual_remaining)}" r="4.5" />`
        : ''
    }
    ${elapsed
      .map(
        (point, index) =>
          `<circle class="dot" cx="${x(index)}" cy="${y(point.actual_remaining)}" r="3"><title>${point.day}: ${point.actual_remaining} points left</title></circle>`,
      )
      .join('')}
    <text class="tick" x="${pad.left}" y="${height - 8}">${label(series[0].day)}</text>
    <text class="tick end" x="${width - pad.right}" y="${height - 8}">${label(series[series.length - 1].day)}</text>
  </svg>
  <p class="chart-key"><b class="key-actual"></b> outstanding <b class="key-ideal"></b> ideal</p>`;
};

/** The written read on the sprint, with the signals it was written from. */
/** What others did since this device last opened the project. */
const digestPanel = () => {
  const digest = state.digest;
  if (!digest || digest.projectId !== state.project?.id || !digest.count) return '';
  const byModel = digest.generated_by !== 'rules';
  return `<section class="panel digest${byModel ? ' ai' : ''}">
    <div class="panel-head"><div><p class="eyebrow">${byModel ? spark() : ''}Since you were last here</p><h2>${digest.count} ${digest.count === 1 ? 'thing' : 'things'} happened</h2></div><button type="button" class="link-quiet" id="digest-done">Got it</button></div>
    ${digest.summary ? `<p class="digest-summary">${html(digest.summary)}</p>` : ''}
    <ul class="digest-items">${digest.items.map((item) => `<li>${html(item)}</li>`).join('')}</ul>
  </section>`;
};

export const insightPanel = () => {
  const narrative = state.narrative;
  if (!state.sprints.length && state.hydrated) {
    return `<div class="panel insight"><p class="eyebrow">Summary</p><h2>Your workspace is ready.</h2><p>Create your first sprint to begin turning capacity into a shared plan.</p></div>`;
  }
  if (!narrative) {
    return `<div class="panel insight ai"><p class="eyebrow">${spark()}Summary</p><h2>Reading the sprint…</h2><div class="skeleton line"></div><div class="skeleton line"></div><div class="skeleton line short"></div></div>`;
  }
  const signals = (narrative.signals || [])
    .map(
      (signal) =>
        `<li class="signal ${signal.level}"><b aria-hidden="true"></b><span class="sr-only">${signal.level}: </span><span>${html(signal.message)}${
          // The one signal with a fix the product can propose in a click.
          signal.code === 'over_assigned'
            ? ' <button type="button" data-rebalance>Rebalance the sprint</button>'
            : ''
        }</span></li>`,
    )
    .join('');
  const byModel = narrative.generated_by !== 'rules';
  return `<div class="panel insight${byModel ? ' ai' : ''}"><p class="eyebrow">${byModel ? `${spark()}AI summary` : 'Summary'}</p><h2>${html(narrative.headline)}</h2><p>${html(narrative.narrative)}</p>${
    signals ? `<ul class="signals">${signals}</ul>` : ''
  }<span class="refresh">${
    narrative.generated_by === 'rules'
      ? 'Written from your data'
      : `Written by ${html(narrative.generated_by)}`
  } · <button type="button" id="refresh-narrative">refresh ↻</button></span></div>`;
};

/**
 * Review a proposed sprint plan before any of it is written.
 *
 * Every estimate and owner is editable here: the plan is a proposal, and what
 * the lead accepts is what gets saved. The workload bars are the honest part --
 * they show the capacity each person actually has once their leave is removed.
 */
export const plan = () => {
  const proposal = state.plan;
  const action = state.planning
    ? '<button class="button dark" disabled>Planning…</button>'
    : `<div class="page-actions">${
        proposal
          ? '<button class="button" id="make-plan">Re-plan</button>'
          : '<button class="button dark" id="make-plan">Plan this sprint</button>'
      }<button class="button" id="rebalance" title="Put owned, unfinished work back in the pot and share it out around current leave">Rebalance</button></div>`;
  const intro = head(
    'Plan sprint',
    'Assign the work',
    'Estimates and owners proposed from each teammate’s real availability.',
    action,
  );
  if (!state.sprints.length) {
    return `${intro}<div class="chart-empty">Create a sprint first, then add the stories you want planned.</div>`;
  }
  if (!proposal) {
    return `${intro}<div class="chart-empty">Add stories to the board, then plan the sprint. Nothing is saved until you accept it.</div>`;
  }

  const options = (selected) =>
    state.members
      .map(
        (member) =>
          `<option value="${member.id}"${member.id === selected ? ' selected' : ''}>${html(member.name)}</option>`,
      )
      .join('');

  if (!proposal.assignments.length && !proposal.unplanned.length) {
    return `${intro}<div class="chart-empty">${
      proposal.rebalance
        ? 'Nothing on this board is unfinished, so there is no work to move.'
        : 'Every story on this board already has an owner. Rebalance to share them out again around current leave.'
    }</div>`;
  }

  const rows = proposal.assignments
    .map(
      (row) => `<div class="plan-row" data-issue="${row.issue_id}">
        <div class="title">${html(row.title)}</div>
        <input type="number" min="0" step="1" value="${row.story_points}" data-field="points" aria-label="Story points for ${html(row.title)}" />
        <select data-field="assignee" aria-label="Assignee for ${html(row.title)}">${options(row.assignee_id)}</select>
        <div class="why">${html(row.reason)}</div>
      </div>`,
    )
    .join('');

  const unplanned = proposal.unplanned.length
    ? `<div class="plan-unplanned"><p>${proposal.unplanned.length} ${
        proposal.unplanned.length === 1 ? 'story does' : 'stories do'
      } not fit this sprint</p><ul>${proposal.unplanned
        .map((row) => `<li>${html(row.title)} — ${html(row.reason)}</li>`)
        .join('')}</ul>${
        proposal.rebalance
          ? '<p class="plan-note">Accepting takes these off their current owners, so nobody is left holding work there is no time for. They stay on the board, unassigned.</p>'
          : ''
      }</div>`
    : '';

  const load = proposal.workload
    .map((row) => {
      const width = Math.min(100, Math.round(row.utilization_percent));
      // The share that was already theirs, so a plan is not blamed for a
      // backlog someone was carrying before it ran.
      const existing = row.available_hours
        ? Math.min(100, Math.round((row.existing_hours / row.available_hours) * 100))
        : 0;
      const leave = row.holiday_days ? `<em>${row.holiday_days}d leave</em>` : '';
      const note = row.over_capacity
        ? `<em class="over">${Math.round(row.assigned_hours - row.available_hours)}h over</em>`
        : '';
      return `<div class="plan-load-row">
        <span class="name">${html(row.member_name)}${leave}${note}</span>
        <span class="load-bar${row.over_capacity ? ' over' : ''}"><i style="width:${width}%"></i><b style="width:${existing}%"></b></span>
        <span class="figure">${row.assigned_hours}h of ${row.available_hours}h · ${row.assigned_points} pts</span>
      </div>`;
    })
    .join('');

  return `${intro}
    <div class="plan-summary">
      <span>Estimated by <strong>${proposal.generated_by === 'rules' ? 'capacity rules' : html(proposal.generated_by)}</strong></span>
      <span>This team averages <strong>${proposal.hours_per_point}h</strong> per point</span>
      <span><strong>${proposal.assignments.length}</strong> ${proposal.assignments.length === 1 ? 'story' : 'stories'} placed</span>
      <span><strong>${proposal.headroom_percent}%</strong> of each person's time left free</span>
      ${proposal.rebalance ? '<span><strong>Rebalanced</strong>: owned work may change hands</span>' : ''}
    </div>
    ${
      proposal.assignments.length
        ? `<div class="plan-table"><div class="plan-row head"><span>Story</span><span>Points</span><span>Owner</span><span>Why</span></div>${rows}</div>`
        : ''
    }
    ${unplanned}
    <div class="section-title" style="margin-top:var(--s6)"><h2>Resulting workload</h2></div>
    <div class="plan-load">${load}</div>
    <p class="plan-legend"><b class="key-planned"></b> total load <b class="key-existing"></b> already assigned before this plan</p>
    <div class="plan-actions">
      ${
        // Accepting has to write something: an owner, or -- on a rebalance --
        // a story taken off someone it no longer fits. A plan that placed
        // nothing offered "Accept" anyway, and reported "0 stories assigned".
        proposal.assignments.length || (proposal.rebalance && proposal.unplanned.length)
          ? '<button class="button dark" id="apply-plan">Accept and assign</button><button class="button" id="discard-plan">Discard</button><span class="spacer">Nothing is written until you accept.</span>'
          : '<button class="button" id="discard-plan">Discard</button><span class="spacer">Nothing here to accept. Make room, or split what does not fit, and plan again.</span>'
      }
    </div>`;
};

/** Work collected but not yet committed to a sprint. */
/**
 * The backlog check: likely duplicates and bare titles, found by counting, and
 * estimates for what has none, proposed by the model and applied only if ticked.
 */
const tidyPanel = () => {
  const tidy = state.tidy;
  if (!tidy) return '';
  const thinking =
    '<div class="ask-turn ai thinking"><span></span><span></span><span></span></div>';
  const head = `<div class="panel-head"><div><p class="eyebrow">${spark()}Backlog check</p><h2>${
    tidy.review ? `${tidy.review.checked} stories looked at` : 'Looking over the backlog…'
  }</h2></div><button type="button" class="drawer-close" id="tidy-close" aria-label="Close">✕</button></div>`;
  if (!tidy.review) return `<section class="panel tidy ai">${head}${thinking}</section>`;
  const { duplicates, unclear, unestimated } = tidy.review;
  const story = (ref) =>
    `<button type="button" class="ask-source" data-open-story="${ref.issue_id}">${html(ref.label)}</button>`;
  const some = (refs) =>
    refs.slice(0, 8).map(story).join('') +
    (refs.length > 8 ? `<span class="muted-note">and ${refs.length - 8} more</span>` : '');
  const estimates = tidy.estimating
    ? thinking
    : tidy.estimates
      ? tidy.estimates.estimates.length
        ? `<ul class="estimate-list">${tidy.estimates.estimates
            .map(
              (item) => `<li>
          <label class="check"><input type="checkbox" data-estimate="${item.issue_id}" checked /> ${html(item.label)}</label>
          <input type="number" min="1" max="100" value="${item.story_points}" data-estimate-points="${item.issue_id}" aria-label="Points for ${html(item.label)}" />
          ${item.why ? `<small>${html(item.why)}</small>` : ''}
        </li>`,
            )
            .join('')}</ul>
          <div class="plan-actions"><button type="button" class="button dark" id="estimates-apply">Apply the ticked estimates</button><span class="spacer">Written by ${html(tidy.estimates.generated_by)}</span></div>`
        : `<p class="muted-note">${html(tidy.estimates.note)}</p>`
      : unestimated.length
        ? `<button type="button" class="button ai-outline" id="estimate-backlog">${spark(13)}Propose estimates</button>`
        : '';
  const section = (title, why, body) =>
    `<div class="tidy-group"><h3>${title}</h3><p class="muted-note">${why}</p>${body}</div>`;
  const clean = !duplicates.length && !unclear.length && !unestimated.length;
  return `<section class="panel tidy ai">${head}
    ${clean ? '<p class="muted-note">Nothing to tidy. Every story has a description or checklist and an estimate, and no two look alike.</p>' : ''}
    ${
      duplicates.length
        ? section(
            `${duplicates.length} possible ${duplicates.length === 1 ? 'duplicate' : 'duplicates'}`,
            'Their titles share most of their words. Open them to compare, and delete one if they are the same.',
            `<ul class="duplicate-list">${duplicates
              .map(
                (pair) =>
                  `<li>${pair.stories.map(story).join('<span class="muted-note">and</span>')}<small>Both say ${html(pair.shared.join(', '))}</small></li>`,
              )
              .join('')}</ul>`,
          )
        : ''
    }
    ${
      unclear.length
        ? section(
            `${unclear.length} with only a title`,
            'No description and no checklist: whoever picks one up has to guess what done means.',
            `<div class="ask-sources">${some(unclear)}</div>`,
          )
        : ''
    }
    ${
      unestimated.length
        ? section(
            `${unestimated.length} without an estimate`,
            'The planner guesses a size for these. An estimate the team agrees with is better.',
            `<div class="ask-sources">${some(unestimated)}</div>${estimates}`,
          )
        : ''
    }
  </section>`;
};

const shortDate = (day) =>
  new Date(`${day}T00:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

/**
 * Each epic across time: solid where its stories have been worked on, dashed
 * from today to when it is likely done, with today marked. Drawn from the
 * server's sprint dates and forecast; nothing is worked out here.
 */
const epicTimeline = () => {
  const today = localDay();
  const rows = state.epics
    .map((epic) => {
      const sprints = epic.sprints || [];
      const start = sprints[0]?.start_date || (epic.finish_if_typical ? today : null);
      const worked = sprints.length ? sprints[sprints.length - 1].end_date : null;
      // Finished, or with no forecast: its bar stops at today, not at its sprint's end.
      const end = epic.finish_if_typical || (worked && worked > today ? today : worked);
      return start && end ? { epic, start, worked, end } : null;
    })
    .filter(Boolean);
  if (!rows.length) return '';
  const days = (day) => new Date(`${day}T00:00:00`).getTime() / 86400000;
  const first = Math.min(days(today), ...rows.map((row) => days(row.start)));
  const last = Math.max(days(today) + 7, ...rows.map((row) => days(row.end)));
  const at = (day) => ((days(day) - first) / (last - first)) * 100;
  const span = (from, to, kind) =>
    `<i class="${kind}" style="left:${at(from).toFixed(2)}%;width:${Math.max(0.8, at(to) - at(from)).toFixed(2)}%"></i>`;
  return `<div class="epic-timeline" aria-label="Epic timeline">
    ${rows
      .map(({ epic, start, worked, end }) => {
        const doneToday = worked && worked < today ? worked : today;
        const finish = epic.finish_if_typical;
        return `<div class="timeline-row">
        <span class="timeline-name">${epicChip(epic)}</span>
        <div class="timeline-track" title="${html(epic.forecast_note || '')}">
          ${span(start, finish ? (doneToday < start ? start : doneToday) : end, 'worked')}
          ${finish ? span(doneToday < start ? start : doneToday, finish, 'ahead') : ''}
          <b class="today" style="left:${at(today).toFixed(2)}%"></b>
        </div>
        <small>${finish ? `Likely done ${html(shortDate(finish))}` : html(epic.forecast_note || '')}</small>
      </div>`;
      })
      .join('')}
    <p class="timeline-key"><span>${html(shortDate(localDay(new Date(first * 86400000))))}</span><span>Today is the line. Dashed: still to do, at the team’s usual pace.</span><span>${html(shortDate(localDay(new Date(last * 86400000))))}</span></p>
  </div>`;
};

/** The week, written for people outside the team: edited here, sent from the reader's own email. */
const updatePanel = () => {
  const update = state.update;
  if (!update) return '';
  const thinking =
    '<div class="ask-turn ai thinking"><span></span><span></span><span></span></div>';
  const byModel = update.data && update.data.generated_by !== 'rules';
  return `<section class="panel update${byModel ? ' ai' : ''}">
    <div class="panel-head"><div><p class="eyebrow">${spark()}Stakeholder update</p><h2>The week, for people outside the team</h2></div><button type="button" class="drawer-close" id="update-close" aria-label="Close">✕</button></div>
    ${
      update.loading || !update.data
        ? thinking
        : `<div class="update-form">
      <label>Subject<input id="update-subject" value="${html(update.data.subject)}" /></label>
      <label>Message<textarea id="update-body" rows="12">${html(update.data.body)}</textarea></label>
      <details class="update-facts"><summary>What it was written from</summary><ul>${update.data.facts.map((fact) => `<li>${html(fact)}</li>`).join('')}</ul></details>
      <div class="plan-actions"><button type="button" class="button dark" id="update-email">Open in email</button><button type="button" class="button" id="update-copy">Copy</button><span class="spacer">${byModel ? `Written by ${html(update.data.generated_by)}. Read it before it goes.` : 'From the workspace’s facts. Add a word of your own.'}</span></div>
    </div>`
    }
  </section>`;
};

/** What came in from GitHub or Sentry, drafted as stories, waiting for a person. */
const triagePanel = () => {
  const waiting = state.triage || [];
  if (!waiting.length) return '';
  const SOURCE = { github: 'GitHub issue', sentry: 'Sentry error' };
  return `<section class="panel triage ai">
    <div class="panel-head"><div><p class="eyebrow">${spark()}Needs triage</p><h2>${waiting.length} ${waiting.length === 1 ? 'report' : 'reports'} from outside the team</h2></div></div>
    <ul class="triage-list">${waiting
      .map(
        (item) => `<li>
        <span class="triage-source ${html(item.source)}">${SOURCE[item.source] || html(item.source)}</span>
        ${
          item.draft
            ? `<b>${html(item.draft.title)}</b><p>${html(plainText(item.draft.description).slice(0, 220))}</p><small>${item.draft.story_points ? `${item.draft.story_points} pts · ` : ''}${html(item.draft.issue_type)}${item.draft.acceptance.length ? ` · ${item.draft.acceptance.length} to check` : ''}${item.url ? ` · <a href="${html(item.url)}" target="_blank" rel="noopener noreferrer">the original</a>` : ''}</small>`
            : `<b>${html(item.title)}</b><p class="muted-note">Drafting a story from it…</p>`
        }
        <div class="triage-actions"><button type="button" class="button dark small" data-triage-accept="${item.id}">Take into backlog</button><button type="button" class="button small" data-triage-dismiss="${item.id}">Dismiss</button></div>
      </li>`,
      )
      .join('')}</ul>
  </section>`;
};

/** Stories a meeting's notes asked for, ticked to be added to the backlog. */
const notesPanel = () => {
  const drafts = state.fromNotes?.data;
  if (!drafts) return '';
  return `<section class="panel from-notes ai">
    <div class="panel-head"><div><p class="eyebrow">${spark()}From meeting notes</p><h2>${drafts.stories.length} ${drafts.stories.length === 1 ? 'story' : 'stories'} the notes ask for</h2></div><button type="button" class="drawer-close" id="notes-close" aria-label="Close">✕</button></div>
    ${drafts.note ? `<p class="muted-note">${html(drafts.note)}</p>` : ''}
    ${
      drafts.stories.length
        ? `<ul class="draft-list">${drafts.stories
            .map(
              (story, index) => `<li>
          <label class="check"><input type="checkbox" data-draft="${index}" checked /> <b>${html(story.title)}</b><span class="figure">${story.story_points ? `${story.story_points} pts` : '—'} · ${html(story.issue_type)}</span></label>
          ${story.description ? `<p>${html(story.description)}</p>` : ''}
          ${story.acceptance.length ? `<ul class="draft-checks">${story.acceptance.map((line) => `<li>${html(line)}</li>`).join('')}</ul>` : ''}
        </li>`,
            )
            .join('')}</ul>
      <div class="plan-actions"><button type="button" class="button dark" id="notes-add">Add the ticked stories to the backlog</button><span class="spacer">Written by ${html(drafts.generated_by)}</span></div>`
        : ''
    }
    ${drafts.already.length ? `<p class="muted-note">Already in the backlog, so left out: ${drafts.already.map(html).join('; ')}.</p>` : ''}
  </section>`;
};

/** Epics, with how far each has got. Picking one narrows the board and the backlog to it. */
const epicsPanel = () => {
  const rows = state.epics
    .map((epic) => {
      const share = epic.points ? Math.round((epic.done_points / epic.points) * 100) : 0;
      const active = state.issueEpic === epic.id;
      return `<li class="epic-row${active ? ' active' : ''}">
        <button class="epic-pick" data-filter-epic="${epic.id}" aria-pressed="${active}">${epicChip(epic)}<small>${epic.done_stories} of ${epic.stories} ${epic.stories === 1 ? 'story' : 'stories'} done · ${epic.done_points} of ${epic.points} pts</small></button>
        <div class="planning-meter" role="img" aria-label="${share}% of its points done"><i style="width:${share}%"></i></div>
        <button class="link-danger" data-delete-epic="${epic.id}">Delete</button>
      </li>`;
    })
    .join('');
  return `<section class="panel epics">
    <div class="panel-head"><div><h2>Epics</h2><p>${rows ? 'Larger pieces of work, counted across the sprint and the backlog. Pick one to see only its stories.' : 'Group stories into larger pieces of work, and see how far each has got.'}</p></div></div>
    ${rows ? `<ul class="epic-list">${rows}</ul>` : ''}
    ${epicTimeline()}
    <form class="epic-form" id="epic-form"><input name="name" maxlength="80" placeholder="New epic, e.g. Payments" aria-label="New epic name" required /><button class="button" type="submit">+ Add epic</button></form>
  </section>`;
};

export const backlog = () => {
  const sprint = activeSprint();
  const points = state.backlog.reduce((sum, issue) => sum + Number(issue.points || 0), 0);
  const action = state.sprints.length
    ? `<button class="button outline" id="plan-from-backlog">${spark(14)}Plan into ${html(sprint.name)}</button>`
    : '';
  const narrowed = state.issueEpic !== 'all' || state.issueLabel !== 'all';
  const matching = state.backlog.filter(filtered);
  const rows = matching
    .map(
      (issue) => `<div class="backlog-row" data-issue="${issue.id}" draggable="true">
      <span class="pill">${html(issue.type || 'story')}</span>
      <button class="backlog-title" id="open-${issue.id}" data-open-issue="${issue.id}" aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown" title="Drag, or Alt+↑ / Alt+↓, to rank">
        <strong>${html(issue.title)}</strong>
        ${plainText(issue.description) ? `<small>${html(plainText(issue.description).slice(0, 110))}${plainText(issue.description).length > 110 ? '…' : ''}</small>` : ''}
        ${tags(issue)}
      </button>
      <span class="figure">${issue.points || '—'} pts</span>
      <button class="button outline" data-to-sprint="${issue.id}"${state.sprints.length ? '' : ' disabled'}>To sprint</button>
      <button class="link-danger" data-drop-issue="${issue.id}">Delete</button>
    </div>`,
    )
    .join('');

  const preview = state.importPreview
    ? `<section class="panel import-preview">
      <div class="panel-head"><div><h2>${state.importPreview.rows.length} ${state.importPreview.rows.length === 1 ? 'story' : 'stories'} ready to import</h2><p>Nothing is written until you accept. They arrive in the backlog.</p></div></div>
      ${state.importPreview.warnings.length ? `<ul class="review-record">${state.importPreview.warnings.map((warning) => `<li>${html(warning)}</li>`).join('')}</ul>` : ''}
      <ul class="review-record">${state.importPreview.rows
        .slice(0, 12)
        .map(
          (row) =>
            `<li>${html(row.title)} <small>${row.story_points} pts · ${html(row.issue_type)}${row.assignee_name ? ` · ${html(row.assignee_name)}` : ''}</small></li>`,
        )
        .join(
          '',
        )}${state.importPreview.rows.length > 12 ? `<li class="muted-note">and ${state.importPreview.rows.length - 12} more</li>` : ''}</ul>
      <div class="plan-actions">${state.importPreview.rows.length ? '<button class="button dark" id="import-accept">Import them</button>' : ''}<button class="button" id="import-cancel">Cancel</button></div>
    </section>`
    : '';
  const total = Math.max(state.backlogTotal || 0, state.backlog.length);
  const shown = state.backlog.length;
  // Only the loaded page is summed, so the points are left off until it is all here.
  const summary =
    shown < total
      ? `${total} stories. Showing the first ${shown}.`
      : `${total} ${total === 1 ? 'story' : 'stories'}, ${points} points collected.`;
  const more =
    shown < total
      ? `<div class="plan-actions"><button class="button" id="backlog-more">Show ${Math.min(BACKLOG_PAGE, total - shown)} more</button><span class="spacer">${total - shown} not shown</span></div>`
      : '';
  // Two actions in view, as every page has; the rest wait in More.
  const extras = `<details class="more-menu"><summary class="button outline">More ${icon('chevron', 14)}</summary><div class="more-list"><button type="button" id="stories-from-notes">${spark(13)}Stories from meeting notes</button>${state.backlog.length && !state.tidy ? `<button type="button" id="tidy-backlog">${spark(13)}Tidy up the backlog</button>` : ''}${isLead() ? `<button type="button" id="import-csv">${icon('arrow', 14)}Import a CSV</button>` : ''}</div></details>`;
  return `${head('Backlog', 'Work waiting to be scheduled', summary, `<button class="button dark" id="new-backlog-issue">${icon('plus', 16)}Add story</button>${action}${extras}`)}
    ${preview}
    ${triagePanel()}
    ${notesPanel()}
    ${tidyPanel()}
    ${epicsPanel()}
    ${
      narrowed
        ? `<div class="board-tools"><span class="filter-note">${matching.length} of ${shown} loaded stories match${state.issueEpic === 'none' ? ' · no epic' : ''}${state.issueEpic !== 'all' && state.issueEpic !== 'none' ? ` · ${html(state.epics.find((epic) => epic.id === state.issueEpic)?.name || '')}` : ''}${state.issueLabel !== 'all' ? ` · ${html(state.issueLabel)}` : ''}</span><button class="button" id="clear-filters">Show everything</button></div>`
        : ''
    }
    ${
      rows
        ? `<div class="backlog-list">${rows}</div>${more}`
        : narrowed && state.backlog.length
          ? '<div class="chart-empty">None of the loaded stories match.</div>'
          : '<div class="chart-empty">Nothing waiting. Stories you add without a sprint collect here, and unfinished work returns here when a sprint closes.</div>'
    }
    ${issuePanel()}`;
};

const MEMORY_KINDS = ['fact', 'decision', 'preference', 'event'];

/**
 * Recent working days with nothing in your journal, oldest first.
 *
 * Looks back over the last three weekdays before today -- today is not over --
 * and skips days you were on leave and days before your first entry, so
 * someone who has just started is not greeted with a list of failures.
 */
export const unwrittenDays = (
  journal = state.journal,
  holidays = state.holidays,
  memberId = state.user?.id,
  today = localDay(),
) => {
  const written = new Set(journal.map((entry) => entry.day));
  if (!written.size) return [];
  const first = [...written].sort()[0];
  const [year, month, day] = today.split('-').map(Number);
  const missing = [];
  for (let back = 1, weekdays = 0; weekdays < 3 && back <= 7; back += 1) {
    const date = new Date(year, month - 1, day - back);
    if (date.getDay() === 0 || date.getDay() === 6) continue;
    weekdays += 1;
    const iso = localDay(date);
    const away = holidays.some(
      (leave) => leave.member_id === memberId && leave.start_date <= iso && iso <= leave.end_date,
    );
    if (iso >= first && !written.has(iso) && !away) missing.unshift(iso);
  }
  return missing;
};

// "Mon 14 Sep": short enough to list several in one sentence without the
// commas inside a longer date blurring into the commas between dates.
const shortDay = (day) =>
  new Date(`${day}T00:00:00`)
    .toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })
    .replace(',', '');

const dayLabel = (day) =>
  new Date(`${day}T00:00:00`).toLocaleDateString(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });

/** Review periods worth offering: this and recent quarters, halves and years. */
export const periodOptions = (now = new Date()) => {
  const year = now.getFullYear();
  const quarter = Math.floor(now.getMonth() / 3) + 1;
  const half = now.getMonth() < 6 ? 1 : 2;
  const soFar = (back) => (back === 0 ? ' (so far)' : '');
  // The next quarter is offered so its goals can be set before it starts.
  return [
    [
      'Quarter',
      [-1, 0, 1, 2, 3].map((back) => {
        const raw = quarter - back;
        const index = raw < 1 ? raw + 4 : raw > 4 ? raw - 4 : raw;
        const inYear = year - (raw < 1 ? 1 : 0) + (raw > 4 ? 1 : 0);
        return [
          `${inYear}-Q${index}`,
          `Q${index} ${inYear}${back === -1 ? ' (next)' : soFar(back)}`,
        ];
      }),
    ],
    [
      'Half year',
      [0, 1].map((back) => {
        const index = half - back || 2;
        const inYear = year - (half - back < 1 ? 1 : 0);
        return [`${inYear}-H${index}`, `H${index} ${inYear}${soFar(back)}`];
      }),
    ],
    ['Year', [0, 1].map((back) => [`${year - back}`, `${year - back}${soFar(back)}`])],
  ];
};

/** A review as plain text, to paste into one-to-one notes. */
export const reviewAsText = (review) =>
  review.people
    ? [
        `Whole team, ${review.period} (${review.start} to ${review.end})`,
        '',
        review.summary,
        review.delivery && `\nDelivery: ${review.delivery}`,
        review.collaboration && `Working together: ${review.collaboration}`,
        review.highlights.length &&
          `\nHighlights:\n${review.highlights.map((h) => `- ${h}`).join('\n')}`,
        review.sprints.length &&
          `\nSprints:\n${review.sprints.map((s) => `- ${s.name}: ${s.delivered} of ${s.committed} points`).join('\n')}`,
        `\nPeople:\n${review.people.map((p) => `- ${p.member_name}: ${p.entries_logged} entries on ${p.days_logged} of ${p.working_days} working days, ${p.stories_completed} stories (${p.points_completed} points), ${p.hours_logged}h`).join('\n')}`,
      ]
        .filter((line) => line || line === '')
        .join('\n')
    : [
        `${review.member_name}, ${review.period} (${review.start} to ${review.end})`,
        '',
        review.summary,
        review.developer && `\nAs a developer: ${review.developer}`,
        review.team_player && `As a team player: ${review.team_player}`,
        review.highlights.length &&
          `\nHighlights:\n${review.highlights.map((h) => `- ${h}`).join('\n')}`,
        `\nCounted: ${review.entries_logged} journal entries on ${review.days_logged} of ${review.working_days} working days; ${review.stories_completed} stories finished (${review.points_completed} points); ${review.hours_logged} hours logged; ${review.leave_days} days of leave.`,
        review.completed_titles.length &&
          `\nStories finished:\n${review.completed_titles.map((t) => `- ${t}`).join('\n')}`,
        review.entries.length &&
          `\nJournal:\n${review.entries.map((e) => `${e.day}  ${e.text}`).join('\n')}`,
      ]
        .filter((line) => line || line === '')
        .join('\n');

/**
 * The daily journal: what you got done, a line each.
 *
 * Private to its writer and the project lead. The point is that nothing done
 * in March is forgotten by the time a one-to-one asks about it in June.
 */
/**
 * Stories you finished lately that your journal does not mention yet.
 *
 * The board already knows about them, so offering them costs a click instead
 * of retyping. Dismissed ones stay dismissed on this device.
 */
export const journalSuggestions = (
  issues = recentWork(),
  journal = state.journal,
  dismissed = state.dismissedSuggestions,
  memberId = state.user?.id,
  today = localDay(),
) => {
  const [year, month, day] = today.split('-').map(Number);
  const since = localDay(new Date(year, month - 1, day - 7));
  return issues.filter(
    (issue) =>
      issue.assignee === memberId &&
      issue.status === 'done' &&
      issue.completedOn &&
      issue.completedOn >= since &&
      !dismissed.includes(issue.id) &&
      !journal.some(
        (entry) =>
          entry.day === issue.completedOn &&
          entry.text.toLowerCase().includes(issue.title.toLowerCase()),
      ),
  );
};

const journal = (tabs) => {
  const today = localDay();
  const missing = unwrittenDays();
  const suggestions = journalSuggestions();
  const days = [];
  for (const entry of state.journal) {
    const last = days.at(-1);
    if (last?.day === entry.day) last.entries.push(entry);
    else days.push({ day: entry.day, entries: [entry] });
  }
  return `${head(
    'Work memory',
    'What you got done',
    'A line for each thing you did. Your reviews are written from it and stay between you and the project lead; lines you share also appear in the team’s standup.',
  )}
  ${tabs}
  ${
    missing.length
      ? `<div class="journal-nudge"><p>Nothing written for ${html(
          missing.map(shortDay).join(missing.length === 2 ? ' or ' : ', '),
        )} yet.</p>${missing
          .map(
            (day) =>
              `<button type="button" class="button" data-journal-day="${day}">Write up ${html(shortDay(day))}</button>`,
          )
          .join('')}</div>`
      : ''
  }
  ${
    suggestions.length
      ? `<section class="panel journal-suggestions"><p class="standup-label">Finished on the board, not in your journal yet</p><ul>${suggestions
          .map(
            (issue) =>
              `<li><span>${html(issue.title)}<small>${html(shortDay(issue.completedOn))}</small></span><button type="button" class="button" data-suggest-add="${issue.id}">Add</button><button type="button" class="link-danger" data-suggest-dismiss="${issue.id}">Dismiss</button></li>`,
          )
          .join('')}</ul></section>`
      : ''
  }
  <section class="panel journal-panel">
    <form id="journal-form" class="journal-form">
      <label class="journal-day-field">Day<input type="date" id="journal-day" value="${state.journalDay || today}" max="${today}" required /></label>
      <textarea id="journal-text" rows="5" aria-label="What you got done, one thing per line" placeholder="One thing per line&#10;Fixed the flaky checkout test&#10;Reviewed Grace's billing PR&#10;Paired with Ada on the search index"></textarea>
      <label class="journal-share"><input type="checkbox" id="journal-shared"${state.journalShared ? ' checked' : ''} /> Show these in the team’s standup</label>
      <div class="plan-actions"><button class="button dark" type="submit">Add to journal</button><span class="spacer">Each line becomes its own entry.</span></div>
    </form>
  </section>
  ${
    days.length
      ? `<div class="journal-days">${days
          .map(
            ({ day, entries }) => `<section class="journal-day">
          <h3>${html(dayLabel(day))}<small>${entries.length} ${entries.length === 1 ? 'thing' : 'things'}</small></h3>
          <ul>${entries
            .map(
              (entry) =>
                `<li><span>${html(entry.text)}${entry.shared === false ? ' <small class="pill">private</small>' : ''}</span><button class="link-danger" data-unlog="${entry.id}" aria-label="Remove: ${html(entry.text)}">Remove</button></li>`,
            )
            .join('')}</ul>
        </section>`,
          )
          .join('')}</div>`
      : '<div class="chart-empty">Nothing in the last 30 days. Add today’s work above: at review time it is the difference between remembering five things and remembering all of them.</div>'
  }`;
};

/** The whole team's period: totals, sprints, remarks, and everyone's counts. */
const teamReview = (review) => {
  const tile = (value, label, note) =>
    `<div class="stat"><strong>${value}</strong><span>${label}</span><small>${note}</small></div>`;
  const delivered = review.sprints.reduce((sum, sprint) => sum + sprint.delivered, 0);
  const committed = review.sprints.reduce((sum, sprint) => sum + sprint.committed, 0);
  const written = review.generated_by !== 'rules';
  return `<div class="stats">${[
    tile(review.stories_completed, 'Stories finished', `${review.points_completed} points`),
    tile(
      review.sprints.length,
      review.sprints.length === 1 ? 'Sprint ended' : 'Sprints ended',
      committed ? `${delivered} of ${committed} points delivered` : 'none in this period',
    ),
    tile(`${review.hours_logged}h`, 'Hours logged', 'against sprints'),
    tile(review.people.length, 'People', 'counted below, never ranked'),
  ].join('')}</div>
  <section class="panel review-panel">
    <p class="eyebrow">Whole team · ${html(review.period)} · ${html(review.start)} to ${html(review.end)}</p>
    <h2>Summary</h2>
    <p>${html(review.summary)}</p>
    ${
      written
        ? `<div class="review-columns">
        <div><h3>Delivery</h3><p>${html(review.delivery)}</p></div>
        <div><h3>Working together</h3><p>${html(review.collaboration)}</p></div>
      </div>
      ${review.highlights.length ? `<h3>Highlights</h3><ul class="review-highlights">${review.highlights.map((item) => `<li>${html(item)}</li>`).join('')}</ul>` : ''}`
        : ''
    }
    <div class="plan-actions">
      <button class="button" id="copy-review">Copy as text</button>
      <span class="spacer">${
        written
          ? `Written by ${html(review.generated_by)} from every journal, story and sprint in the period.`
          : 'Written remarks need a model to be configured. Everything counted is below.'
      }</span>
    </div>
  </section>
  ${
    review.sprints.length
      ? `<div class="section-title" style="margin-top:var(--s6)"><h2>Sprints that ended</h2></div><ul class="review-record">${review.sprints.map((sprint) => `<li>${html(sprint.name)}: ${sprint.delivered} of ${sprint.committed} points</li>`).join('')}</ul>`
      : ''
  }
  <div class="section-title" style="margin-top:var(--s6)"><h2>Everyone’s record</h2></div>
  <div class="table-scroll"><table class="review-table">
    <thead><tr><th>Person</th><th>Journal entries</th><th>Days written</th><th>Leave</th><th>Stories</th><th>Points</th><th>Hours</th></tr></thead>
    <tbody>${review.people
      .map(
        (person) =>
          `<tr><td>${html(person.member_name)}</td><td>${person.entries_logged}</td><td>${person.days_logged} of ${person.working_days}</td><td>${person.leave_days}</td><td>${person.stories_completed}</td><td>${person.points_completed}</td><td>${person.hours_logged}</td></tr>`,
      )
      .join('')}</tbody>
  </table></div>
  <p class="muted-note">In the order people joined. Open someone’s own review for what they did.</p>`;
};

/**
 * Quarter, half and year reviews, written from the journal and the board.
 *
 * A lead can open anyone's; everyone else only their own.
 */
const reviews = (tabs) => {
  const lead = isLead();
  const groups = periodOptions();
  // The quarter so far, not the next one listed above it.
  const period = state.reviewPeriod || groups[0][1][1][0];
  const member = state.reviewMember || state.user?.id;
  const review = state.review;
  const controls = `<div class="board-tools review-tools">
    ${
      lead
        ? `<label>Person<select id="review-member"><option value="team"${member === 'team' ? ' selected' : ''}>Whole team</option>${state.members
            .map(
              (person) =>
                `<option value="${person.id}"${person.id === member ? ' selected' : ''}>${html(person.name)}</option>`,
            )
            .join('')}</select></label>`
        : ''
    }
    <label>Period<select id="review-period">${groups
      .map(
        ([label, options]) =>
          `<optgroup label="${label}">${options
            .map(
              ([value, name]) =>
                `<option value="${value}"${value === period ? ' selected' : ''}>${name}</option>`,
            )
            .join('')}</optgroup>`,
      )
      .join('')}</select></label>
    <button class="button dark" id="write-review"${state.reviewing ? ' disabled' : ''}>${state.reviewing ? 'Reading the record…' : 'Write review'}</button>
  </div>`;

  const intro = head(
    'Work memory',
    'Reviews',
    lead
      ? 'A quarter, half or year of anyone’s work, for a one-to-one. Written from their journal, the stories they finished, their hours and their leave.'
      : 'A quarter, half or year of your work, for your one-to-one. Only you and the project lead can open it.',
  );
  const person = member !== 'team';
  const me = member === state.user?.id;
  const periodName = (value) =>
    groups.flatMap(([, options]) => options).find(([key]) => key === value)?.[1] || value;
  const goals = state.goals.filter((goal) => goal.period === period);
  const goalsPanel = person
    ? `<section class="panel goals-panel">
      <div class="panel-head"><div><h2>Goals for ${html(periodName(period).replace(/ \((so far|next)\)$/, ''))}</h2><p>${me ? 'What you mean to do this period.' : 'What they mean to do this period.'} Reviews report what the record shows against each one.</p></div></div>
      ${goals.length ? `<ul class="goal-list">${goals.map((goal) => `<li><span>${html(goal.text)}</span><button class="link-danger" data-drop-goal="${goal.id}" aria-label="Remove goal: ${html(goal.text)}">Remove</button></li>`).join('')}</ul>` : '<p class="muted-note">No goals set for this period.</p>'}
      <form id="goal-form" class="memory-ask-form"><input id="goal-text" maxlength="280" autocomplete="off" aria-label="New goal" placeholder="Own the billing service end to end" /><button class="button" type="submit">Add goal</button></form>
    </section>`
    : '';
  const past =
    person && state.savedReviews.length
      ? `<div class="past-reviews"><span class="standup-label">Saved reviews</span>${state.savedReviews
          .map(
            (saved) =>
              `<button type="button" class="chip${saved.period === period && review ? ' active' : ''}" data-open-review="${saved.period}">${html(periodName(saved.period).replace(/ \((so far|next)\)$/, ''))}</button>`,
          )
          .join('')}</div>`
      : '';
  if (!review) {
    return `${intro}${tabs}${controls}${past}${goalsPanel}<div class="chart-empty">Pick a period and write the review. Nothing is judged from the numbers alone.</div>`;
  }
  if (review.people) return `${intro}${tabs}${controls}${teamReview(review)}`;
  const saved = state.savedReviews.find((item) => item.period === review.period);
  const leadWrites = isLead() && !me;
  const notes = saved
    ? `<section class="panel review-notes">
      <p class="eyebrow">Saved ${html(new Date(saved.saved_at).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }))} for the one-to-one</p>
      <div class="review-columns">
        <div><h3>Self-review</h3>${
          me
            ? `<textarea id="self-review" rows="5" maxlength="4000" placeholder="How the period went for you, in your words.">${html(saved.self_review)}</textarea>`
            : `<p>${html(saved.self_review) || '<span class="muted-note">Not written yet.</span>'}</p>`
        }</div>
        <div><h3>Lead’s comment</h3>${
          leadWrites
            ? `<textarea id="lead-comment" rows="5" maxlength="4000" placeholder="What you want to say about this period.">${html(saved.lead_comment)}</textarea>`
            : `<p>${html(saved.lead_comment) || '<span class="muted-note">Not written yet.</span>'}</p>`
        }</div>
      </div>
      ${me || leadWrites ? '<div class="plan-actions"><button class="button dark" id="save-review-notes">Save notes</button></div>' : ''}
    </section>`
    : '';

  const tile = (value, label, note) =>
    `<div class="stat"><strong>${value}</strong><span>${label}</span><small>${note}</small></div>`;
  const months = [];
  for (const entry of review.entries) {
    const month = entry.day.slice(0, 7);
    const last = months.at(-1);
    if (last?.month === month) last.entries.push(entry);
    else months.push({ month, entries: [entry] });
  }
  const written = review.generated_by !== 'rules';

  return `${intro}${tabs}${controls}${past}
  <div class="stats">${[
    tile(
      review.entries_logged,
      'Journal entries',
      `on ${review.days_logged} of ${review.working_days} working days`,
    ),
    tile(review.stories_completed, 'Stories finished', `${review.points_completed} points`),
    tile(`${review.hours_logged}h`, 'Hours logged', 'against sprints'),
    tile(review.leave_days, 'Days of leave', 'not counted as gaps'),
  ].join('')}</div>
  <section class="panel review-panel">
    <p class="eyebrow">${html(review.member_name)} · ${html(review.period)} · ${html(review.start)} to ${html(review.end)}</p>
    <h2>Summary</h2>
    <p>${html(review.summary)}</p>
    ${
      written
        ? `<div class="review-columns">
        <div><h3>As a developer</h3><p>${html(review.developer)}</p></div>
        <div><h3>As a team player</h3><p>${html(review.team_player)}</p></div>
      </div>
      ${review.highlights.length ? `<h3>Highlights</h3><ul class="review-highlights">${review.highlights.map((item) => `<li>${html(item)}</li>`).join('')}</ul>` : ''}`
        : ''
    }
    ${
      review.goals?.length
        ? `<h3>Against the goals</h3><ul class="review-highlights">${review.goals.map((goal) => `<li>${html(goal.text)}</li>`).join('')}</ul>${review.against_goals ? `<p>${html(review.against_goals)}</p>` : ''}`
        : ''
    }
    <div class="plan-actions">
      <button class="button dark" id="save-review">${saved ? 'Update the saved review' : 'Save for the one-to-one'}</button>
      <button class="button" id="copy-review">Copy as text</button>
      <span class="spacer">${
        written
          ? `Written by ${html(review.generated_by)} from the record below. Check it against the record before relying on it.`
          : 'Written remarks need a model to be configured. Everything counted and recorded is below.'
      }</span>
    </div>
  </section>
  ${notes}
  ${goalsPanel}
  ${
    review.completed_titles.length
      ? `<div class="section-title" style="margin-top:var(--s6)"><h2>Stories finished</h2></div><ul class="review-record">${review.completed_titles.map((title) => `<li>${html(title)}</li>`).join('')}</ul>`
      : ''
  }
  <div class="section-title" style="margin-top:var(--s6)"><h2>The journal</h2></div>
  ${
    months.length
      ? months
          .map(
            ({ month, entries }) => `<details class="review-month" open>
        <summary>${html(new Date(`${month}-01T00:00:00`).toLocaleDateString(undefined, { month: 'long', year: 'numeric' }))}<small>${entries.length} ${entries.length === 1 ? 'entry' : 'entries'}</small></summary>
        <ul class="review-record">${entries.map((entry) => `<li><time>${html(entry.day.slice(5))}</time>${html(entry.text)}</li>`).join('')}</ul>
      </details>`,
          )
          .join('')
      : '<div class="chart-empty">No journal entries in this period.</div>'
  }`;
};

const MEMORY_TABS = [
  ['journal', 'My journal'],
  ['reviews', 'Reviews'],
  ['knowledge', 'Team knowledge'],
];

export const memory = () => {
  const tabs = `<div class="memory-tabs" role="tablist">${MEMORY_TABS.map(
    ([id, label]) =>
      `<button type="button" role="tab" class="memory-tab${state.memoryTab === id ? ' active' : ''}" data-memory-tab="${id}" aria-selected="${state.memoryTab === id}">${label}</button>`,
  ).join('')}</div>`;
  return ({ journal, reviews, knowledge }[state.memoryTab] || journal)(tabs);
};

/**
 * The team's work memory: ask it, feed it notes, see what it holds.
 *
 * Answers show the memories they came from, so a reader can check them rather
 * than trust prose. Extracted notes are a proposal, like a sprint plan: nothing
 * is kept until someone ticks it.
 */
const knowledge = (tabs) => {
  const nameOf = (id) => state.members.find((member) => member.id === id)?.name;
  const sources = (items) =>
    items.length
      ? `<ol class="memory-sources">${items
          .map(
            (item) => `<li><span class="pill">${html(item.kind)}</span>${html(item.summary)}</li>`,
          )
          .join('')}</ol>`
      : '';
  const thread = state.memoryThread
    .map(
      (turn) => `<div class="memory-turn">
        <p class="memory-q">${html(turn.question)}</p>
        <div class="memory-a">
          <p>${html(turn.answer)}</p>
          ${sources(turn.sources)}
          ${
            turn.sources.length
              ? `<small>${turn.generated_by === 'rules' ? 'Matched from the team memory' : `Written by ${html(turn.generated_by)} from the notes above`}</small>`
              : ''
          }
        </div>
      </div>`,
    )
    .join('');
  const pending = state.memoryPending
    ? `<div class="memory-turn"><p class="memory-q">${html(state.memoryPending)}</p><div class="memory-a"><div class="skeleton line"></div><div class="skeleton line short"></div></div></div>`
    : '';

  const ask = `<section class="panel memory-ask">
    <div class="panel-head"><div><h2>Ask</h2><p>Answers come only from what the team has recorded.</p></div></div>
    ${
      thread || pending
        ? `<div class="memory-thread">${thread}${pending}</div>`
        : '<p class="muted-note">Try “why did checkout slip?” or “who knows the billing service?”</p>'
    }
    <form class="memory-ask-form" id="memory-ask-form">
      <input id="memory-question" maxlength="500" autocomplete="off" aria-label="Ask the team memory" placeholder="Ask about a decision, a person, a past sprint…" />
      <button class="button dark" type="submit"${state.memoryPending ? ' disabled' : ''}>Ask</button>
    </form>
  </section>`;

  const proposals = state.memoryProposals;
  const notes = `<section class="panel memory-notes">
    <div class="panel-head"><div><h2>From notes</h2><p>Paste retro or meeting notes. Nothing is kept until you tick it.</p></div></div>
    ${
      proposals
        ? proposals.length
          ? `<ul class="memory-proposals">${proposals
              .map(
                (item, index) => `<li><label>
                  <input type="checkbox" data-proposal="${index}" checked />
                  <span class="pill">${html(item.kind)}</span>
                  <span>${html(item.summary)}${item.member_id && nameOf(item.member_id) ? `<small>about ${html(nameOf(item.member_id))}</small>` : ''}</span>
                </label></li>`,
              )
              .join('')}</ul>
            <div class="plan-actions"><button class="button dark" id="keep-proposals">Remember ticked</button><button class="button" id="discard-proposals">Discard</button></div>`
          : `<p class="muted-note">Nothing in those notes looked worth keeping.</p><div class="plan-actions"><button class="button" id="discard-proposals">Try other notes</button></div>`
        : `<textarea id="memory-notes-text" rows="6" maxlength="8000" aria-label="Notes to pull memory from" placeholder="- Grace will own the billing migration&#10;- We agreed: no releases on Fridays"></textarea>
          <div class="plan-actions"><button class="button" id="extract-memory"${state.memoryExtracting ? ' disabled' : ''}>${state.memoryExtracting ? 'Reading…' : 'Find what to remember'}</button></div>`
    }
  </section>`;

  const query = state.memoryQuery.trim().toLowerCase();
  const shown = state.memories.filter(
    (item) =>
      (state.memoryKind === 'all' || item.kind === state.memoryKind) &&
      (!query || `${item.summary} ${nameOf(item.member_id) || ''}`.toLowerCase().includes(query)),
  );
  const rows = shown
    .map(
      (item) => `<div class="backlog-row memory-row">
      <span class="pill">${html(item.kind)}</span>
      <div class="backlog-title">
        <strong>${html(item.summary)}</strong>
        <small>${[
          item.member_id && nameOf(item.member_id) ? `About ${html(nameOf(item.member_id))}` : '',
          item.author_id
            ? `recorded by ${html(nameOf(item.author_id) || 'a former member')}`
            : 'recorded automatically',
          html(item.created_at.slice(0, 10)),
        ]
          .filter(Boolean)
          .join(' · ')}</small>
      </div>
      <button class="link-danger" data-forget="${item.id}" aria-label="Forget: ${html(item.summary)}">Forget</button>
    </div>`,
    )
    .join('');

  return `${head(
    'Work memory',
    'What the team knows',
    `${state.memories.length} ${state.memories.length === 1 ? 'memory' : 'memories'}. The planner reads what is recorded about each person.`,
    '<button class="button dark" id="remember">Remember something <span>+</span></button>',
  )}
  ${tabs}
  <div class="grid-two memory-grid">${ask}${notes}</div>
  <div class="section-title" style="margin-top:var(--s6)"><h2>Recorded</h2></div>
  <div class="board-tools memory-tools">
    <div class="memory-kinds" role="group" aria-label="Filter by kind">${['all', ...MEMORY_KINDS]
      .map(
        (kind) =>
          `<button type="button" class="chip${state.memoryKind === kind ? ' active' : ''}" data-memory-kind="${kind}" aria-pressed="${state.memoryKind === kind}">${kind}</button>`,
      )
      .join('')}</div>
    <input id="memory-search" type="search" value="${html(state.memoryQuery)}" placeholder="Search memory" aria-label="Search memory" />
  </div>
  ${
    rows
      ? `<div class="backlog-list">${rows}</div>`
      : `<div class="chart-empty">${
          state.memories.length
            ? 'Nothing recorded matches that.'
            : 'Nothing recorded yet. Closing a sprint and moving work between people record themselves; add what only people know with Remember.'
        }</div>`
  }`;
};

/**
 * The daily standup.
 *
 * Read off the board rather than typed by anyone: what each person finished
 * since the last working day, what they have running, and what is in their way.
 * Nothing here is generated prose -- the value is that every line is a fact
 * somebody can check.
 */
export const standup = () => {
  const report = state.standup;
  const sprint = activeSprint();
  if (!state.sprints.length) {
    return `${head('Standup', 'Where everyone is', 'A sprint has to be running first.')}<div class="chart-empty">Start a sprint and the standup writes itself.</div>`;
  }
  if (!report) {
    return `${head('Standup', 'Where everyone is', 'Reading the board…')}<div class="skeleton chart-skeleton"></div>`;
  }

  const list = (items, className = '') =>
    items.map((item) => `<li class="${className}">${html(item)}</li>`).join('');

  const person = (row) => `<article class="standup-person${row.quiet ? ' quiet' : ''}">
    <div class="standup-who">
      <i class="avatar">${initials(row.member_name)}</i>
      <div>
        <strong>${html(row.member_name)}</strong>
        <small>${row.hours_logged ? `${row.hours_logged}h logged` : 'no hours logged'}</small>
      </div>
      ${row.quiet ? '<span class="pill">quiet</span>' : ''}
    </div>
    <div class="standup-cols">
      <div>
        <span class="standup-label">Finished</span>
        ${row.finished.length ? `<ul>${list(row.finished)}</ul>` : row.noted?.length ? '' : '<p class="muted-note">Nothing yet.</p>'}
        ${row.noted?.length ? `<span class="standup-label">From their journal</span><ul class="standup-noted">${list(row.noted)}</ul>` : ''}
      </div>
      <div>
        <span class="standup-label">In flight</span>
        ${row.in_flight.length ? `<ul>${list(row.in_flight)}</ul>` : '<p class="muted-note">Nothing running.</p>'}
      </div>
      <div>
        <span class="standup-label">In the way</span>
        ${
          row.blocked.length
            ? `<ul>${row.blocked
                .map(
                  (item) =>
                    `<li class="blocked-item">${html(item.title)}<small>waiting on ${html(item.waiting_on.join(', '))}</small></li>`,
                )
                .join('')}</ul>`
            : '<p class="muted-note">Nothing.</p>'
        }
      </div>
    </div>
  </article>`;

  return `${head(
    'Standup',
    'Where everyone is',
    `Since ${html(report.since)} · ${report.days_left} working ${report.days_left === 1 ? 'day' : 'days'} and ${report.points_left} points left in ${html(sprint.name)}.`,
  )}
  ${
    report.ownerless_in_flight.length
      ? `<div class="plan-unplanned"><p>${report.ownerless_in_flight.length} in flight with nobody's name on it</p><ul>${list(report.ownerless_in_flight)}</ul></div>`
      : ''
  }
  <div class="standup-list">${report.people.map(person).join('')}</div>`;
};

/**
 * How long the outstanding work is likely to take.
 *
 * Shown as a range across the team's slowest and fastest finished sprints,
 * because a single number reads as a promise. When there is not enough history
 * the caveats are the answer.
 */
export const forecastPanel = () => {
  const f = state.forecast;
  if (!f) return '';
  const caveats = f.caveats.length
    ? `<ul class="forecast-caveats">${f.caveats.map((c) => `<li>${html(c)}</li>`).join('')}</ul>`
    : '';

  if (f.sprints_if_typical === null) {
    return `<div class="panel forecast">
      <div class="panel-head"><div><h2>Forecast</h2><p>When the outstanding work lands</p></div></div>
      <p class="chart-empty">Not enough finished sprints to say yet.</p>
      ${caveats}
    </div>`;
  }

  const plural = (n) => `${n} ${n === 1 ? 'sprint' : 'sprints'}`;
  return `<div class="panel forecast">
    <div class="panel-head">
      <div><h2>Forecast</h2><p>${f.backlog_points} points outstanding</p></div>
      <span class="pill ${f.confidence === 'fair' ? 'marked' : ''}">${html(f.confidence)} confidence</span>
    </div>
    <div class="forecast-range">
      <div><span class="forecast-label">If it goes slowly</span><strong>${plural(f.sprints_if_slow)}</strong><small>${f.slowest} pts a sprint</small></div>
      <div class="likely"><span class="forecast-label">Typically</span><strong>${plural(f.sprints_if_typical)}</strong><small>${f.average_velocity} pts a sprint</small></div>
      <div><span class="forecast-label">If it goes well</span><strong>${plural(f.sprints_if_fast)}</strong><small>${f.fastest} pts a sprint</small></div>
    </div>
    ${f.finish_if_typical ? `<p class="forecast-date">At the usual pace that finishes around <strong>${html(f.finish_if_typical)}</strong>.</p>` : ''}
    ${caveats}
  </div>`;
};
