import {
  BACKLOG_PAGE,
  PEOPLE_PAGE,
  activeSprint,
  allStories,
  historyFor,
  isLead,
  isManager,
  isOrgAdmin,
  canReview,
  isOwner,
  memberStats,
  pendingInvites,
  planningSprint,
  recentWork,
  projectDay,
  state,
} from './state.js';
import {
  dayLabel,
  html,
  initials,
  localDay,
  markdown,
  plainText,
  safeAvatarDataUrl,
  safeExternalUrl,
} from './format.js';
import { setupPending, setupSteps } from './setup.js';
import { reviewPlan } from './planning.js';
import { SYMBOLS } from './symbols.js';
import { emailProfile, entryShell } from './entry.js';
import { apiUrl } from './api-origin.js';
import { actionDashboard, impactDashboard, personalDashboard } from './workspace.js';
import { businessDashboard } from './business.js';
import { companyDashboard } from './company.js';
import {
  adminOrganizations,
  organizationDashboard,
  organizationFeed,
  organizationCalendar,
  organizationEventsOn,
} from './organization.js';

// Every export here returns an HTML string and touches nothing else.

/** The Arc mark is self-contained and retains contrast in both colour themes. */
const logo = () =>
  `<img class="brand-logo" src="/static/arc-mark.svg" alt="" width="32" height="32" />`;

export const journalDraftNotice = () => {
  const recovery = state.journalRecovery;
  if (!state.journalDraft && !recovery?.pending) return '';
  const status = state.journalSaving
    ? 'Saving your entry… Keep this page open until it’s confirmed.'
    : recovery?.pending
      ? 'The previous save wasn’t confirmed. Review it or safely retry the same operation.'
      : recovery?.persistent
        ? `${recovery.restored ? 'Draft recovered.' : 'Draft saved.'} Not posted. Syncs while connected; expires after 7 days.`
        : 'Draft is only held in this tab. Device storage is unavailable; a reload may lose it.';
  return `<div class="draft-note${recovery?.pending ? ' uncertain' : ''}"><p role="status">${html(status)}</p>${
    recovery?.pending
      ? `<details><summary>Review the unconfirmed entry</summary><p>${html(recovery.pending.day)} · ${recovery.pending.shared ? 'Team standup' : 'Private'}</p><pre>${html(recovery.pending.text)}</pre></details>`
      : ''
  }<button type="button" class="text-button" id="journal-discard"${state.journalSaving ? ' disabled' : ''}>Discard draft</button></div>`;
};

/** A connected orbit: project scope around a shared centre, not generic layers. */
const projectMark = (size = 20) =>
  `<svg class="project-mark" viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" aria-hidden="true"><path d="M5.3 8.7a7.4 7.4 0 0 1 11.9-2.2M18.7 15.3a7.4 7.4 0 0 1-11.9 2.2M7.2 17.6 4.7 18l.4-2.5M16.8 6.4l2.5-.4-.4 2.5" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/><path d="m12 8.2 3.3 1.9V14L12 15.8 8.7 14v-3.9L12 8.2Z" fill="currentColor"/></svg>`;

const entryWorkspace = () =>
  window.__TAURI__
    ? `<div class="entry-workspace"><span>${icon('layers', 16)}<span>Arc desktop</span></span><button type="button" class="entry-link" data-change-account>Use another email</button></div>`
    : '';

export const invitationTemplate = () =>
  entryShell(
    `<section aria-labelledby="entry-title" aria-busy="${Boolean(state.inviteRequest)}"><p class="entry-kicker">Team invitation</p><h1 id="entry-title">You're invited.</h1><p class="entry-description">Join your team's workspace to see the sprint and get started.</p><p class="entry-email-hint">Signed in as ${html(state.user?.email || '')}. Use the account that received this invitation.</p><p class="auth-error" id="invitation-error" role="status" tabindex="-1">${html(state.inviteError || '')}</p><button class="auth-submit" id="accept-invite" type="button"${state.inviteRequest ? ' disabled' : ''}>${state.inviteRequest ? 'Joining project…' : 'Join project'}</button><p class="auth-switch"><button type="button" id="invitation-switch-account">Sign out and use another account</button></p><p class="auth-switch"><button type="button" id="decline-invite">Not now</button></p></section>`,
  );
const AUTH = {
  signin: {
    eyebrow: 'Welcome back',
    title: 'Welcome back.',
    hint: 'Sign in to pick up where you left off.',
    fields: ['email', 'password'],
    submit: 'Sign in',
    other: ['New to Arc?', 'signup', 'Create an account'],
  },
  signup: {
    eyebrow: 'Start a workspace',
    title: 'Create your account.',
    hint: 'Your team, your work. Start here.',
    fields: ['name', 'email', 'password'],
    submit: 'Create account',
    other: ['Already have an account?', 'signin', 'Sign in'],
  },
  forgot: {
    eyebrow: 'Forgot your password',
    title: 'Reset your password.',
    hint: 'Enter your account email and we’ll send a reset link.',
    fields: ['email'],
    submit: 'Send the link',
    other: ['Remembered it?', 'signin', 'Sign in'],
  },
  '2fa': {
    eyebrow: 'Two-step sign-in',
    title: 'Enter your code.',
    hint: 'Enter the code from your authenticator app, or use a recovery code.',
    fields: ['code'],
    submit: 'Sign in',
    other: ['Need to start again?', 'signin', 'Back to sign in'],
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
const passwordField = (mode) =>
  `<div class="entry-field"><div class="entry-label-row"><label for="auth-password">${mode === 'reset' ? 'New password' : 'Password'}</label>${mode === 'signin' ? '<button type="button" class="entry-link" data-auth="forgot">Forgot password?</button>' : ''}</div><div class="entry-password"><input id="auth-password" name="password" type="password" required minlength="8" maxlength="200" autocomplete="${mode === 'signin' ? 'current-password' : 'new-password'}" placeholder="${mode === 'signin' ? 'Enter your password' : 'At least 8 characters'}" /><button type="button" data-password-toggle aria-label="Show password" aria-pressed="false">Show</button></div></div>`;
const AUTH_FIELDS = {
  name: '<div class="entry-field"><label for="auth-name">Full name</label><input id="auth-name" name="name" autocomplete="name" required placeholder="Alex Morgan" /></div>',
  email:
    '<div class="entry-field"><label for="auth-email">Email address</label><input id="auth-email" name="email" type="email" required maxlength="254" autocomplete="email" autocapitalize="none" spellcheck="false" placeholder="you@company.com or you@gmail.com" /></div>',
  password: passwordField,
  code: '<div class="entry-field"><label for="auth-code">Verification code</label><input id="auth-code" name="code" required autocomplete="one-time-code" autocapitalize="none" spellcheck="false" maxlength="20" placeholder="6-digit or recovery code" /></div>',
  'new-password': passwordField,
};
export const authSubmitLabel = (mode) =>
  mode === 'signin' && !state.authEmail
    ? 'Continue with email'
    : (AUTH[mode] || AUTH.signin).submit;

const PROVIDER_NAMES = { google: 'Google', github: 'GitHub' };

/**
 * Sign in with Google or GitHub, where this server offers them. Not Google in
 * the desktop app: Google refuses to sign anyone in inside an app's own window.
 */
export const providerButtons = (mode) => {
  if (mode !== 'signin' && mode !== 'signup') return '';
  const offered = (state.providers || []).filter(
    (name) => PROVIDER_NAMES[name] && !(name === 'google' && window.__TAURI__),
  );
  if (!offered.length) return '';
  const next = encodeURIComponent(location.pathname);
  return `<div class="auth-providers">${offered
    .map(
      (name) =>
        `<a class="auth-provider" href="${apiUrl(`/auth/oauth/${name}/start?next=${next}`)}">Continue with ${PROVIDER_NAMES[name]}</a>`,
    )
    .join('')}<span class="auth-or">or use email</span></div>`;
};

export const authTemplate = (mode) => {
  const screen = AUTH[mode] || AUTH.signin;
  const hint = mode === 'signin' && state.sessionNotice ? html(state.sessionNotice) : screen.hint;
  const [question, target, label] = screen.other;
  const emailFirst = mode === 'signin' && !state.authEmail;
  const credentials = mode === 'signin' && state.authEmail;
  const profile = emailProfile(state.authEmail);
  const identity = credentials
    ? `<div class="entry-email-identity"><span>${html(state.authEmail)}</span><button type="button" class="entry-link" data-auth-email>Change email</button></div><input id="auth-email" type="hidden" name="email" value="${html(state.authEmail)}" />`
    : '';
  const fields = emailFirst ? ['email'] : credentials ? ['password'] : screen.fields;
  return entryShell(
    `<section aria-labelledby="entry-title">${entryWorkspace()}<p class="entry-kicker">${mode === 'signin' ? 'Welcome to Arc' : screen.eyebrow}</p><h1 id="entry-title">${emailFirst ? 'Start with your email.' : screen.title}</h1><p class="entry-description">${emailFirst ? (state.sessionNotice ? html(state.sessionNotice) : 'One place for your work, and a clearer way forward.') : hint}</p><div id="auth-providers">${providerButtons(mode)}</div><form class="auth-form" id="auth-form" data-mode="${mode}" data-step="${emailFirst ? 'email' : 'credentials'}">${identity}${fields
      .map((field) =>
        typeof AUTH_FIELDS[field] === 'function' ? AUTH_FIELDS[field](mode) : AUTH_FIELDS[field],
      )
      .join(
        '',
      )}<p class="auth-error" id="auth-error" role="status" tabindex="-1"></p><button class="auth-submit" type="submit">${authSubmitLabel(mode)}</button></form>${emailFirst ? '<p class="entry-email-hint">Personal or work email. Both welcome.</p>' : credentials && profile ? `<p class="entry-email-hint">${profile.personal ? 'Personal email' : `Work email · ${html(profile.domain)}`} · Sign in to this workspace.</p>` : ''}<p class="auth-switch">${question} <button type="button" data-auth="${target}">${label}</button></p>${['signin', 'signup'].includes(mode) ? '<p class="auth-switch">Just looking? <button type="button" id="try-demo">Try the demo, no sign-up</button></p>' : ''}${mode === 'signup' ? `<p class="entry-email-hint auth-legal">By creating an account you agree to the <a href="${apiUrl('/terms')}" target="_blank" rel="noopener">Terms</a> and <a href="${apiUrl('/privacy')}" target="_blank" rel="noopener">Privacy Policy</a>.</p>` : ''}</section>`,
  );
};
/**
 * Icons: Material Symbols outlines, the set the design draws with, inlined as
 * SVG so they are sharp at any size and coloured by currentColor. The app's
 * own names map onto the design's; any symbol can also be named directly.
 */
const ALIASES = {
  overview: 'grid_view',
  work: 'view_kanban',
  backlog: 'inventory_2',
  journal: 'edit_note',
  standup: 'mic',
  reviews: 'fact_check',
  plan: 'account_tree',
  analytics: 'monitoring',
  sprints: 'history',
  memory: 'hub',
  calendar: 'calendar_month',
  team: 'groups',
  settings: 'tune',
  organization: 'shield',
  plus: 'add',
  arrow: 'arrow_forward',
  external: 'north_east',
  chevron: 'expand_more',
  comment: 'chat_bubble',
  check: 'task_alt',
  pull: 'call_merge',
  bell: 'notifications',
};

/** The spark that marks what the AI wrote. */
export const spark = (size = 13) =>
  `<svg class="spark" viewBox="0 0 20 20" width="${size}" height="${size}" aria-hidden="true"><path d="M10 1.5l2.1 5.6 5.6 2.1-5.6 2.1L10 17l-2.1-5.7-5.6-2.1 5.6-2.1z" fill="currentColor"/></svg>`;

export const icon = (name, size = 18) =>
  `<svg class="icon" viewBox="0 -960 960 960" width="${size}" height="${size}" fill="currentColor" aria-hidden="true"><path d="${SYMBOLS[ALIASES[name] || name] || ''}"/></svg>`;

/** A lighter outline glyph so the theme control matches the top-bar icons. */
export const themeIcon = (dark) =>
  dark
    ? '<svg class="theme-glyph" viewBox="0 0 24 24" width="20" height="20" fill="none" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M4.6 4.6 6 6M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4 6 18M18 6l1.4-1.4"/></svg>'
    : '<svg class="theme-glyph" viewBox="0 0 24 24" width="20" height="20" fill="none" aria-hidden="true"><path d="M20.2 15.2A8.4 8.4 0 0 1 8.8 3.8 8.5 8.5 0 1 0 20.2 15.2Z"/></svg>';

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
  'Who is over capacity?',
];
const STAKEHOLDER_STARTERS = [
  'What could delay the release?',
  'What should leadership know this week?',
  'Which epic needs attention, and why?',
];

const ASK_STARTERS_BY_VIEW = {
  work: [
    'What is at risk, and why?',
    'Who has room this sprint?',
    'Who is over capacity?',
    'Draft my standup.',
  ],
  backlog: [
    'What is at risk, and why?',
    'Who has room this sprint?',
    'Who is over capacity?',
    'Draft my standup.',
  ],
  plan: [
    'Who has room this sprint?',
    'Who is over capacity?',
    'What is at risk, and why?',
    'Draft my standup.',
  ],
  standup: [
    'Draft my standup.',
    'Who is over capacity?',
    'What is at risk, and why?',
    'Who has room this sprint?',
  ],
  analytics: [
    'Who is over capacity?',
    'What is at risk, and why?',
    'Who has room this sprint?',
    'Draft my standup.',
  ],
  team: [
    'Who has room this sprint?',
    'Who is over capacity?',
    'What is at risk, and why?',
    'Draft my standup.',
  ],
};

// With no sprint running, "this sprint" questions have nothing to answer about.
/**
 * Whether this project writes with the model: what the server says, and until
 * it answers, what the last written summary says. Settings, Memory and the
 * reviews all read this, so they cannot disagree.
 */
const usesAI = () =>
  state.ai
    ? Boolean(state.ai.configured && state.ai.use_model)
    : Boolean(state.narrative?.generated_by && state.narrative.generated_by !== 'rules');

const CLOSED_STARTERS = [
  'How did the last sprint go?',
  'What moved on unfinished?',
  'What should the next sprint start with?',
  'Draft my standup.',
];
/** A sprint's last day: the day it closed, or its planned end while it runs. */
const lastDay = (sprint) => (sprint.closed_at ? sprint.closed_at.slice(0, 10) : sprint.end);

const askStarters = () =>
  activeSprint()?.closed_at ? CLOSED_STARTERS : ASK_STARTERS_BY_VIEW[state.view] || ASK_STARTERS;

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
        .map((action, at) => {
          const reference = `${index}:${at}`;
          const details =
            action.kind === 'reassign'
              ? `<dl><div><dt>Change</dt><dd>Story owner</dd></div><div><dt>Result</dt><dd>${html(action.summary)}</dd></div></dl>`
              : `<dl><div><dt>Create</dt><dd>${html(action.title || 'Untitled story')}</dd></div><div><dt>Estimate</dt><dd>${Number(action.story_points || 0) || 'Not estimated'}${action.story_points ? ' points' : ''}</dd></div>${action.description ? `<div><dt>Description</dt><dd>${html(action.description)}</dd></div>` : ''}</dl>`;
          return `<div class="ask-action${action.reviewing ? ' reviewing' : ''}"><div class="ask-action-summary"><span class="ask-action-kind">${action.kind === 'reassign' ? 'Assignment proposal' : 'Story proposal'}</span><b>${html(action.summary)}</b></div>${
            action.applied
              ? '<b class="ask-applied">Applied</b>'
              : action.reviewing
                ? `<div class="ask-action-review"><p><b>Review before applying</b><span>Arc will make only the change shown below.</span></p>${details}<small>Human approval required · this action has not been applied</small><div><button type="button" class="button" data-cancel-proposal="${reference}">Cancel</button><button type="button" class="button dark" data-confirm-proposal="${reference}">Confirm &amp; apply</button></div></div>`
                : `<button type="button" class="button" data-review-proposal="${reference}">Review change</button>`
          }</div>`;
        })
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
        <small class="ask-by">${turn.interrupted ? 'Incomplete answer · no actions applied' : byModel ? `<span title="${html(turn.generated_by)}">${spark(11)}AI</span>` : 'From your data'}</small>
      </div>`;
    })
    .join('');
  const empty = `<div class="ask-empty"><span class="ask-orbit">${spark(18)}</span><h2>Ask, plan or prepare a change.</h2><p>Arc reads this workspace before it answers. Ask about capacity and risk—or describe a story or assignment you want prepared for review.</p><div class="ask-starters">${askStarters()
    .map(
      (question) =>
        `<button type="button" class="ask-starter" data-ask="${html(question)}">${html(question)}</button>`,
    )
    .join(
      '',
    )}</div><div class="stakeholder-ask"><span>FOR STAKEHOLDER QUESTIONS</span>${STAKEHOLDER_STARTERS.map((question) => `<button type="button" class="ask-starter" data-ask="${html(question)}">${html(question)}</button>`).join('')}<small>Answers use delivery facts, forecasts, decisions and cited work—not invented business impact.</small></div></div>`;
  return `<aside class="assistant" id="assistant" aria-label="Ask AI">
    <div class="assistant-head"><div><strong>${spark(15)}Ask Arc</strong><small>Workspace assistant</small></div><span class="assistant-head-actions">${state.askThread.length ? `<button type="button" class="assistant-new" id="ask-new" ${state.asking ? 'disabled' : ''}>New chat</button>` : ''}<button type="button" class="drawer-close" id="ask-close" aria-label="Close">✕</button></span></div>
    <div class="ask-thread" id="ask-thread">${turns || empty}</div>
    <form class="ask-form" id="ask-form">
      <textarea id="ask-text" rows="2" placeholder="Ask a question or describe a change…" aria-label="Your question or requested change">${html(state.askDraft)}</textarea>
      ${state.asking ? '<button class="button" type="button" id="ask-stop">Stop</button>' : '<button class="button dark" type="submit">Ask</button>'}
    </form>
  </aside>`;
};

/** The bell in the top bar, and its panel when open. */
const bell = () => {
  const { items, unread: storyUnread } = state.inbox;
  const unread = state.workspaceData?.actions?.unread ?? state.inbox.unread;
  const feedback = state.inboxError
    ? `<div class="inbox-feedback" role="alert"><span>${html(state.inboxError)}</span><button type="button" class="link-quiet" id="inbox-retry">Retry</button></div>`
    : state.inboxLoading && items.length
      ? '<p class="inbox-refreshing" role="status">Checking for new notifications…</p>'
      : '';
  const content = items.length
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
    : state.inboxLoading
      ? '<p class="inbox-empty" role="status">Loading notifications…</p>'
      : state.inboxError
        ? ''
        : state.workspaceData?.actions?.unread
          ? `<p class="inbox-empty">No story notifications. ${state.workspaceData.actions.unread} new ${state.workspaceData.actions.unread === 1 ? 'item is' : 'items are'} waiting in your action inbox.</p>`
          : '<p class="inbox-empty">Nothing yet. Mentions, replies and work put on your name land here.</p>';
  const panel = state.inboxOpen
    ? `<section class="inbox-panel" id="inbox-panel" aria-label="Notifications">
      <div class="inbox-head"><strong>Notifications</strong>${storyUnread ? '<button type="button" class="link-quiet" id="inbox-read-all">Mark stories read</button>' : ''}</div>
      <button class="button wide" data-view="actions">Open action inbox${state.workspaceData?.actions?.unread ? ` · ${state.workspaceData.actions.unread} new` : ''}</button>
      ${feedback}${content}
      <label class="inbox-native"><input type="checkbox" id="inbox-native"${state.nativeNews ? ' checked' : ''} /> Also show them as notifications on this device</label>
    </section>`
    : '';
  return `<div class="inbox"><button type="button" class="inbox-button" id="inbox" aria-expanded="${state.inboxOpen}"><span class="sr-only">Notifications${unread ? `, ${unread} unread` : ''}</span>${icon('bell', 17)}${unread ? `<b class="inbox-count" aria-hidden="true">${unread > 9 ? '9+' : unread}</b>` : ''}</button>${panel}</div>`;
};

/**
 * Shown while there is a confirmation to do: the address is unconfirmed and
 * this server can send the link. Without SMTP nobody could open one, so it
 * stays out of the way rather than asking for the impossible.
 */
const syncBanner = () =>
  state.syncError
    ? `<div class="workspace-alert" role="alert" aria-live="assertive"><span>${icon('sync', 18)}</span><div><b>Workspace refresh needs attention</b><p>${html(state.syncError)}</p>${state.lastSyncedAt ? `<small>Last refreshed at ${html(new Date(state.lastSyncedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))}</small>` : ''}</div><button type="button" class="button" id="sync-retry">Retry</button></div>`
    : '';
const reviewRecovery = () => {
  const records = state.reviewDrafts.filter(
    ({ record }) =>
      !(
        state.activeReview?.kind === record.kind && state.activeReview.entityId === record.entityId
      ) && !(record.kind === 'split' && state.split?.issueId === record.entityId),
  );
  if (!records.length) return '';
  return `<section class="review-recovery" aria-label="Saved reviews"><div class="review-recovery-head"><i class="tile soft">${icon('rule', 20)}</i><div><h2>Pick up your reviews</h2><p>Nothing applies automatically. Signed-in drafts sync when connected.</p></div><span class="tag">${records.length}</span></div><ul>${records.map(({ record, persistent }) => `<li><div><b>${html(record.title || 'Untitled review')}</b><small>${record.kind === 'split' ? 'Story split' : 'Incoming report'} · ${record.request ? 'Needs confirmation' : 'Not applied'}${persistent ? '' : ' · This tab only'}</small></div><button type="button" class="button small" data-resume-review="${html(record.entityId)}" data-review-kind="${record.kind}">${record.request ? 'Check saved result' : 'Continue review'}</button><button type="button" class="icon-button" data-discard-review="${html(record.entityId)}" data-review-kind="${record.kind}" aria-label="Discard review for ${html(record.title)}">${icon('close', 18)}</button></li>`).join('')}</ul></section>`;
};
const verifyBanner = () =>
  syncBanner() +
  reviewRecovery() +
  (state.aiError && ['settings', 'memory'].includes(state.view)
    ? `<div class="workspace-alert" role="status"><span>${icon('psychology', 18)}</span><div><b>AI status is unavailable</b><p>${html(state.aiError)} Your saved work is still available.</p></div><button type="button" class="button" id="ai-status-retry">Retry AI status</button></div>`
    : '') +
  (state.timerRequest &&
  state.timerRequest.userId === state.user?.id &&
  state.timerRequest.workspaceId === state.project?.id
    ? `<div class="workspace-alert" role="status"><span>${icon('timer', 18)}</span><div><b>${state.timerBusy ? 'Saving timer change…' : 'Timer change needs confirmation'}</b><p>${state.timerBusy ? 'Other timer controls are locked until this finishes.' : 'The saved result was not confirmed. Safely retry the same change before starting another.'}</p></div><button type="button" class="button" id="timer-retry" ${state.timerBusy ? 'disabled' : ''}>Check saved result / retry</button></div>`
    : '') +
  (state.user?.guest
    ? '<div class="verify-banner" role="status"><span>You’re in a <b>demo workspace</b>. Look around and change anything; it’s erased after a day, and it sends no email.</span><button type="button" class="link-quiet" id="guest-signup">Sign up for your own</button></div>'
    : '') +
  (state.user?.confirmation_pending
    ? `<div class="verify-banner" role="status"><span>Confirm <b>${html(state.user.email)}</b> from the link we sent, and work put on your name will reach your inbox.</span><button type="button" class="link-quiet" id="resend-verification">Send the link again</button></div>`
    : '');
/**
 * The sidebar's sections, in the order a day uses them. The journal, the
 * reviews and the team's memory are one view with three tabs, each its own
 * entry here: [key, label, view, tab].
 */
const NAV = [
  ['Organization', [['organization', 'Organization Admin', 'organization']]],
  [
    'Menu',
    [
      ['overview', 'Dashboard', 'overview'],
      ['work', 'Sprint Board', 'work'],
      ['backlog', 'Backlog', 'backlog'],
      ['journal', 'Work Journal', 'memory', 'journal'],
      ['standup', 'Standup', 'standup'],
      ['reviews', '1-on-1 Reviews', 'memory', 'reviews'],
      ['plan', 'Plan Sprint', 'plan'],
    ],
  ],
  [
    'Insights',
    [
      ['analytics', 'Analytics', 'analytics'],
      ['sprints', 'Sprint History', 'sprints'],
      ['memory', 'Work Memory Engine', 'memory', 'knowledge'],
    ],
  ],
  [
    'Team',
    [
      ['calendar', 'Team Calendar', 'calendar'],
      ['team', 'Members & Capacity', 'team'],
    ],
  ],
  [
    'Personal',
    [
      ['bell', 'Action inbox', 'actions'],
      ['schedule', 'Time & expenses', 'operations'],
      ['badge', 'Company hub', 'company'],
      ['star', 'Arc Impact', 'impact'],
      ['today', 'Your rhythm', 'personal'],
    ],
  ],
  ['General', [['settings', 'Settings', 'settings']]],
];

// Time & expenses and the Company hub opened from the organization sidebar
// keep it, rather than swapping in the workspace's and losing your place.
const ORGANIZATION_PAGES = ['organization', 'operations', 'company'];
const organizationMode = () =>
  ORGANIZATION_PAGES.includes(state.view) && state.organizationNav && adminOrganizations().length;
const navigation = () =>
  organizationMode()
    ? [
        [
          'Organization',
          [
            ['organization', 'Admin overview', 'organization'],
            ['schedule', 'Time & expenses', 'operations'],
            ['badge', 'Company hub', 'company'],
          ],
        ],
        [
          'Workspace',
          [
            ['overview', 'Work dashboard', 'overview'],
            ['bell', 'Action inbox', 'actions'],
            ['today', 'Your rhythm', 'personal'],
          ],
        ],
        ['General', [['settings', 'Settings', 'settings']]],
      ]
    : NAV;

// Sections of the admin overview, reached like any other page.
const navLink = ([key, label, view, tab]) => {
  if (view === 'organization' && !adminOrganizations().length) return '';
  if (state.project?.access_policy === 2 && key === 'plan' && !isLead()) return '';
  const here = state.view === view && (!tab || (state.memoryTab || 'journal') === tab);
  return `<button class="side-link${here ? ' active' : ''}" data-view="${view}"${tab ? ` data-memory-tab="${tab}"` : ''}${here ? ' aria-current="page"' : ''}>${icon(key, 20)}<span class="side-label">${label}</span>${
    key === 'journal' && unwrittenDays().length
      ? '<i class="nav-dot" title="Your journal is missing recent days"></i>'
      : ''
  }</button>`;
};

const mobileNavLink = ([key, label, view, tab]) => {
  if (view === 'organization' && !adminOrganizations().length) return '';
  const here = state.view === view && (!tab || (state.memoryTab || 'journal') === tab);
  return `<button class="mobile-nav-link${here ? ' active' : ''}" data-view="${view}"${tab ? ` data-memory-tab="${tab}"` : ''}${here ? ' aria-current="page"' : ''}>${icon(key, 20)}<span>${label}</span>${key === 'journal' && unwrittenDays().length ? '<i class="nav-dot" aria-label="Journal update needed"></i>' : ''}</button>`;
};

const mobileNavigation = (sprint) => {
  if (organizationMode())
    return `<nav class="mobile-tabbar" aria-label="Organization navigation">${mobileNavLink(['organization', 'Admin', 'organization'])}${mobileNavLink(['schedule', 'Time', 'operations'])}${mobileNavLink(['badge', 'Company', 'company'])}${mobileNavLink(['overview', 'Work', 'overview'])}${mobileNavLink(['person', 'Account', 'settings'])}</nav>`;
  const primary = [
    ['overview', 'Home', 'overview'],
    ['work', 'Sprint', 'work'],
    ['backlog', 'Backlog', 'backlog'],
    ['journal', 'Journal', 'memory', 'journal'],
  ];
  const more = NAV.map(([section, links]) => [
    section,
    links.filter(
      ([, , view, tab]) =>
        !primary.some(([, , primaryView, primaryTab]) =>
          tab ? primaryView === view && primaryTab === tab : primaryView === view,
        ),
    ),
  ]).filter(([, links]) => links.length);
  const moreActive = more.some(([, links]) =>
    links.some(([, , view, tab]) =>
      tab ? state.view === view && (state.memoryTab || 'journal') === tab : state.view === view,
    ),
  );
  return `<nav class="mobile-tabbar" aria-label="Primary navigation">${primary.map(mobileNavLink).join('')}<details class="mobile-more"><summary class="mobile-nav-link${moreActive ? ' active' : ''}">${icon('more_horiz', 20)}<span>More</span></summary><div class="mobile-more-sheet"><div class="mobile-more-head"><div><b>${html(state.project?.name || 'Set up project')}</b><small>${sprint ? `${html(sprint.name)} · ${sprint.closed_at ? 'Closed' : 'Active'}` : 'No active sprint'}</small></div><span>All pages</span></div>${more
    .filter(([section]) => section !== 'Organization' || adminOrganizations().length)
    .map(
      ([section, links]) =>
        `<section><p>${section}</p><div>${links.map(mobileNavLink).join('')}</div></section>`,
    )
    .join(
      '',
    )}<button class="mobile-nav-link mobile-project-switch" type="button" id="mobile-project-switch">${icon('layers', 20)}<span>Switch project</span></button></div></details></nav>`;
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
    : `<div class="app-card">${icon('download', 18)}<span><b>Desktop app</b><small>Its own window, and notifications</small></span><button type="button" class="app-card-button" id="get-app">${state.installPrompt ? 'Install' : 'Get'}</button><button type="button" class="app-card-close" id="app-card-close" aria-label="Hide this">${icon('close', 14)}</button></div>`;

/** You, as a member of this project: where your title and photo are. */
const me = () => state.members.find((member) => member.id === state.user?.id);

/** The pill names your role where you are; its tooltip says where each role applies. */
const roleWhere = () => {
  const here = me()?.role || roleNames();
  const project = `${here} in ${state.project?.name || 'this workspace'}`;
  return isOrgAdmin() ? `Org admin in the organization · ${project}` : project;
};

/** Keep the utility bar calm even when an account has a long legal name. */
const shortAccountName = () => state.user?.name?.trim().split(/\s+/)[0] || 'Account';

/** Your roles on this project, then in the organization; the top bar shows the first. */
const roleNames = () =>
  state.project?.access_policy === 2
    ? // Project roles first, as the roster and standup show them; Org admin last.
      [isLead() ? 'Team lead' : '', isManager() ? 'Manager' : '', isOrgAdmin() ? 'Org admin' : '']
        .filter(Boolean)
        .join(' · ') || 'Team member'
    : state.project?.owner_id === state.user?.id
      ? 'Project owner'
      : state.members.find((member) => member.id === state.user?.id)?.role === 'Lead'
        ? 'Lead'
        : 'Team member';

export const appTemplate = () => {
  const sprint = state.sprints.length ? activeSprint() : null;
  const dark = document.documentElement.dataset.theme === 'dark';
  const initialWorkspaceLoad = !state.hydrated && !state.syncError;
  return `<div class="app${state.openIssue ? ' has-drawer' : ''}"><a class="app-skip-link" href="#workspace-content">Skip to workspace</a><div class="sync-bar" aria-hidden="true"></div><div class="offline-banner" role="status">${icon('bolt', 16)}<span><b>You’re offline.</b> Your workspace is still here; changes will need a connection.</span></div><aside class="sidebar"><a class="brand" href="#">${logo()}<span class="brand-name">Arc<small>Work intelligence</small></span></a><button class="project-select" id="project-switch" title="Switch project"><i class="project-glyph">${projectMark(20)}</i><span class="project-name"><b>${html(state.project?.name || 'Set up project')}</b><small><i class="dot"></i>${sprint ? `${html(sprint.name)} · ${sprint.closed_at ? 'Closed' : 'Active'}` : 'No sprint yet'}</small></span><span class="sr-only">Switch project</span>${icon('unfold_more', 20)}</button><nav class="side-nav" aria-label="Pages">${navigation()
    .filter(([section]) => section !== 'Organization' || adminOrganizations().length)
    .map(
      ([section, links]) =>
        `<p class="side-section">${section}</p>${links.map(navLink).join('')}${
          section === 'General'
            ? `<button class="side-link" id="side-logout">${icon('logout', 20)}<span class="side-label">Sign out</span></button>`
            : ''
        }`,
    )
    .join(
      '',
    )}<div class="side-bottom">${appCard()}</div></nav></aside><div class="main"><header class="topbar"><a class="brand mobile-brand" href="#" aria-label="Arc">${logo()}</a><button class="kbd-hint" id="open-palette" title="Open the command palette">${icon('search', 20)}<span>Search stories, people, pages…</span><kbd>⌘K</kbd><span class="sr-only">Open the command palette</span></button><span class="topbar-gap"></span>${topbarTimer()}<button type="button" class="icon-button theme-toggle" id="theme-toggle" aria-label="Switch to ${dark ? 'light' : 'dark'} theme" title="Switch to ${dark ? 'light' : 'dark'} theme">${themeIcon(dark)}</button>${bell()}<button type="button" class="ask-button" id="ask-open" aria-expanded="${state.askOpen}" aria-label="Ask Arc" title="Ask Arc">${spark(15)}<span>Ask Arc</span></button><button class="user-chip" id="account" title="Account menu for ${html(state.user.name)}"><span class="user-who"><b>${html(shortAccountName())}</b><small title="${html(roleWhere())}">${html(me()?.role || roleNames().split(' · ')[0])}</small></span>${face(me() || state.user)}<span class="sr-only">Account menu</span>${icon('chevron', 18)}</button></header><main class="content" id="workspace-content" tabindex="-1" aria-busy="${initialWorkspaceLoad}"><p class="sr-only" id="workspace-sync-status" role="status" aria-live="polite" aria-atomic="true">${initialWorkspaceLoad ? 'Loading workspace data…' : ''}</p>${verifyBanner()}${viewTemplate()}</main></div>${mobileNavigation(sprint)}${assistantPanel()}</div>`;
};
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
        <div class="setup-bar"><i data-width="${Math.round((done / steps.length) * 100)}%"></i></div>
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

export const head = (
  label,
  title,
  copy,
  action = '',
  { eyebrow = '', tag = '', className = '' } = {},
) =>
  // A title and a line under it, and the page's actions together at its right.
  // The longer title the page used to carry is its tooltip now, not a second heading.
  `<div class="page-head${className ? ` ${className}` : ''}"><div class="page-title">${eyebrow ? `<p class="page-eyebrow">${eyebrow}</p>` : ''}<div class="title-row"><h1 title="${title}">${label}</h1>${tag ? `<span class="title-tag">${tag}</span>` : ''}</div><p class="subhead">${copy}</p></div>${action && !action.startsWith('<div class="page-actions">') ? `<div class="page-actions">${action}</div>` : action}</div>`;
/** Working days (Monday to Friday) from `from` to `to`, both counted. */
const workingDaysBetween = (from, to) => {
  let count = 0;
  for (let day = new Date(`${from}T00:00:00`); localDay(day) <= to; day.setDate(day.getDate() + 1))
    if (day.getDay() % 6) count += 1;
  return count;
};

/**
 * A person's face: their photo if they have set one, else their initials on a
 * tint of their own. `person` is a member, or anything with a name.
 */
export const face = (person, extra = '', name = person?.name || '?') => {
  const index = state.members.findIndex((member) => member.id === person?.id);
  const avatar = safeAvatarDataUrl(person?.avatar);
  return avatar
    ? `<img class="avatar${extra ? ` ${extra}` : ''}" src="${html(avatar)}" alt="" title="${html(name)}" />`
    : `<i class="avatar${extra ? ` ${extra}` : ''}" title="${html(name)}" data-hue="${index < 0 ? 150 : (index * 83) % 360}">${initials(name)}</i>`;
};

/**
 * A KPI card: a small uppercase title and a round arrow to where it can be
 * acted on, a large figure, and a line under it led by a mint chip. The first
 * card on a page is the deep green one.
 */
export const statCard = ({
  title,
  value,
  unit = '',
  sub = '',
  chip = '',
  chipTone = '',
  note = '',
  hero = false,
  view = '',
  small = false,
  extra = '',
}) =>
  `<article class="stat-card${hero ? ' hero' : ''}${small ? ' small' : ''}"><div class="stat-card-head"><h2>${title}</h2>${view ? `<button type="button" class="card-arrow" data-view="${view}" aria-label="Open ${html(title.toLowerCase())}">${icon('north_east', 18)}</button>` : ''}</div><p class="stat-value"><strong>${value}</strong>${unit ? `<span class="unit">${unit}</span>` : ''}</p>${sub ? `<p class="stat-sub">${sub}</p>` : ''}<p class="stat-foot">${chip ? `<b class="delta${chipTone ? ` ${chipTone}` : ''}">${chip}</b>` : ''}${note ? `<span>${note}</span>` : ''}</p>${extra}</article>`;

const sprintPoints = (status) =>
  state.issues
    .filter((issue) => issue.status === status)
    .reduce((sum, issue) => sum + Number(issue.points || 0), 0);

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
  const finished = state.issues.filter((issue) => issue.status === 'done').length;
  const moving = state.issues.filter((issue) => issue.status === 'in_progress');
  const today = projectDay();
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
  // What is on the board and not done: the commitment is a target, not work.
  const remaining = state.issues
    .filter((issue) => issue.status !== 'done')
    .reduce((sum, issue) => sum + Number(issue.points || 0), 0);
  // The server's one count of what the close moved on (History reads it too).
  const carried = historyFor(sprint.id).carried_stories || 0;
  // A closed sprint is judged by what it delivered and what it handed on, not
  // by days and work it no longer has.
  const closing = sprint.closed_at
    ? [
        statCard({
          title: 'Carried over',
          value: carried,
          unit: carried === 1 ? 'story' : 'stories',
          note: carried ? 'Moved on unfinished' : 'Nothing left unfinished',
          view: 'sprints',
        }),
        statCard({
          title: 'Closed',
          value: shortDay(sprint.closed_at.slice(0, 10)),
          note: sprint.end ? `Planned to end ${shortDay(sprint.end)}` : '',
          view: 'sprints',
        }),
      ]
    : null;
  return `<div class="stat-cards">${[
    statCard({
      title: 'Sprint commitment',
      value: sprint.commitment || 0,
      unit: 'pts',
      chip: `${icon('arrow_upward', 14)}${share}%`,
      note: closing ? 'delivered' : 'delivered so far',
      view: 'work',
      hero: true,
    }),
    statCard({
      title: 'Points completed',
      value: done,
      unit: 'pts',
      chip: week
        ? `${icon('trending_up', 14)}${week} this week`
        : `${icon('trending_up', 14)}${finished} ${finished === 1 ? 'story' : 'stories'}`,
      note: week ? 'Finished this week' : 'finished',
      view: 'work',
    }),
    statCard({
      title: 'Remaining work',
      value: remaining,
      unit: 'pts',
      chip: `${icon('pending', 14)}${moving.length} ${moving.length === 1 ? 'story' : 'stories'}`,
      chipTone: 'soft',
      note: 'in progress',
      view: 'work',
    }),
    chance && !closing
      ? statCard({
          title: 'Sprint health',
          value: chance.probability,
          unit: '%',
          note: `<em class="verified" title="${html(chanceWhy)}">${icon('science', 16)}Monte Carlo: on-time chance</em>`,
          view: 'analytics',
        })
      : statCard({
          title: 'Days left',
          value: left,
          unit: left === 1 ? 'day' : 'days',
          note: sprint.end ? `Ends ${shortDay(sprint.end)}` : 'No sprint running',
          view: 'sprints',
        }),
  ]
    .slice(0, closing ? 2 : 4)
    .concat(closing || [])
    .join('')}</div>`;
};

/**
 * Points finished each working day of the sprint, as the design's capsules:
 * solid for the days gone, today dotted in mint, and hatched for the days
 * still to come, at the pace the commitment needs.
 */
/** A sprint closed before it had two days to chart: say what happened, not what's missing. */
const closedEarly = (sprint, series) => {
  if (!sprint?.closed_at || series.length > 1) return '';
  const points = historyFor(sprint.id).delivered_points || 0;
  return `<p class="chart-empty">${html(sprint.name)} closed on day ${Math.max(1, series.length)} with ${points} ${points === 1 ? 'point' : 'points'} finished.</p>`;
};

const sprintDays = (sprint) => {
  const series = state.summary?.burndown || [];
  if (series.length < 2)
    return (
      closedEarly(sprint, series) ||
      '<p class="chart-empty">Each day’s finished points appear once the sprint has working days.</p>'
    );
  const needed = series[0].ideal_remaining / Math.max(1, series.length - 1);
  const today = projectDay();
  // A closed sprint has no days to come: its chart stops on the day it closed.
  const closedOn = sprint.closed_at?.slice(0, 10);
  // The first day is measured from the whole commitment, which is where the ideal starts.
  const days = series
    .map((point, index) => {
      const before = index ? series[index - 1].actual_remaining : series[0].ideal_remaining;
      const finished =
        point.actual_remaining === null || before === null
          ? null
          : Math.max(0, before - point.actual_remaining);
      return { day: point.day, finished, today: !closedOn && point.day === today };
    })
    .filter((point) => !closedOn || point.day <= closedOn);
  // One bar in a wide box, or a row of empty ones, says less than a sentence.
  if (days.length < 2 || (closedOn && !days.some((day) => day.finished))) {
    const done = sprintPoints('done');
    return `<p class="chart-empty">${
      closedOn
        ? `${html(sprint.name)} closed with ${done} ${done === 1 ? 'point' : 'points'} finished.`
        : `${done} ${done === 1 ? 'point' : 'points'} finished so far. Each day gets its own bar from the second working day.`
    }</p>`;
  }
  // Today's bar also carries what is in progress, stacked on what is finished.
  const moving = sprintPoints('in_progress');
  const peak = Math.max(
    needed,
    ...days.map((day) => (day.finished || 0) + (day.today ? moving : 0)),
    1,
  );
  const best = days.reduce(
    (top, day) => ((day.finished || 0) > (top?.finished || 0) ? day : top),
    null,
  );
  return `<div class="day-bars" role="img" aria-label="Points finished each day">${days
    .map(({ day, finished, today: isToday }) => {
      const height = Math.max(10, Math.round(((finished ?? needed) / peak) * 100));
      const name = new Date(`${day}T00:00:00`).toLocaleDateString(undefined, { weekday: 'narrow' });
      const badge =
        best && best.day === day && sprint.commitment
          ? `<span class="day-value">${Math.round((finished / sprint.commitment) * 100)}%</span>`
          : '';
      return `<div class="day${finished === null ? ' ahead' : ''}${isToday ? ' today' : ''}${badge ? ' peak' : ''}" title="${html(day)}: ${finished === null ? 'still to come' : `${finished} points finished`}">${badge}<span class="capsule">${isToday && moving && finished !== null ? `<i class="moving" data-height="${Math.round((moving / peak) * 100)}%" title="${moving} points in progress"></i>` : ''}<i data-height="${height}%"></i></span><small>${name}</small></div>`;
    })
    .join('')}</div>`;
};

const EPIC_GLYPHS = ['database', 'sync_alt', 'balance', 'hub', 'bolt', 'science'];

/** Each epic: how much of it is delivered, and when it is likely done. */
const epicCard = () => {
  const epics = state.epics.slice(0, 4);
  const faces = (epic) =>
    [
      ...new Set(
        allStories()
          .filter((issue) => issue.epicId === epic.id && issue.assignee)
          .map((issue) => issue.assignee),
      ),
    ]
      .slice(0, 3)
      .map((id) => state.members.find((member) => member.id === id))
      .filter(Boolean)
      .map((member) => face(member))
      .join('');
  return `<section class="card epic-card"><div class="card-head"><div><h2>Active epics &amp; milestone delivery</h2><p>How far each larger piece of work has got</p></div><button type="button" class="pill-button" data-view="backlog">View all epics${icon('chevron_right', 16)}</button></div>${
    epics.length
      ? `<ul class="epic-lines">${epics
          .map((epic, index) => {
            const share = epic.points ? Math.round((epic.done_points / epic.points) * 100) : 0;
            const when = epic.finish_if_typical
              ? `<em class="target">Likely done ${html(shortDate(epic.finish_if_typical))}</em>`
              : `<em>${share >= 100 ? 'Delivered' : 'In progress'}</em>`;
            return `<li><i class="tile tone-${index % 3}">${icon(EPIC_GLYPHS[index % EPIC_GLYPHS.length], 20)}</i><div class="epic-about"><p><b>${html(epic.name)}</b><span class="tag">${epic.stories} ${epic.stories === 1 ? 'story' : 'stories'}</span></p><small>${epic.done_points || 0} / ${epic.points || 0} pts delivered<span class="sep">•</span>${when}</small></div><div class="epic-progress"><b>${share}%</b><span class="bar"><i data-width="${Math.min(100, share)}%"></i></span></div><span class="faces">${faces(epic)}</span></li>`;
          })
          .join('')}</ul>`
      : '<p class="muted-note">Group stories into epics on the backlog, and see when each is likely done.</p>'
  }</section>`;
};

/** Each person's committed points against what they have time for this sprint. */
const teamWork = (sprint) => {
  const rows = state.members.map((member) => {
    const stats = memberStats(member);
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
    const use = Math.round(stats.utilization || 0);
    const committed = theirs.reduce((sum, issue) => sum + Number(issue.points || 0), 0);
    return `<li title="${story ? `Working on ${html(story.title)}` : 'Nothing on the board yet'}"><div class="who">${face(member)}<div><b>${html(member.name)}</b><small class="work-state ${member.title ? '' : tone}">${member.title ? html(member.title) : label}</small></div></div><p class="load"><span>${committed} pts committed</span><b class="${use > 100 ? 'over' : use >= 85 ? 'full' : ''} title="Share of their sprint hours">${use}% of hours</b></p><span class="bar${use > 100 ? ' over' : ''}"><i data-width="${Math.min(100, use)}%"></i></span><p class="sr-only">${story ? `Working on ${html(story.title)}` : 'Nothing on the board yet'}</p></li>`;
  });
  const over = state.members.filter((member) => memberStats(member).utilization > 100).length;
  return `<section class="card team-work"><div class="card-head"><div><h2>Team allocation &amp; headroom</h2><p>${html(sprint.name || 'The sprint')}: points committed against each person’s hours</p></div>${
    state.members.length
      ? `<span class="tag ${over ? 'risk' : 'mint'}"><i class="dot"></i>${over ? `${over} over capacity` : 'Everyone within capacity'}</span>`
      : ''
  }${isLead() && !state.members.length ? `<button type="button" class="button small" id="invite-team">${icon('person_add', 16)}Add member</button>` : ''}</div><ul class="work-lines">${rows.join('') || '<li class="muted-note">Invite teammates to see who is on what.</li>'}</ul></section>`;
};

/** How much of the sprint is done, moving and still to start, as a half circle. */
/**
 * A sprint's points against its commitment, the one split the dashboard and
 * analytics both draw. Once closed, the unfinished stories have left the
 * board: the server counts what moved on, and the rest was never on it.
 */
const commitmentParts = (sprint, done, moving, todo) => {
  const carried = sprint.closed_at ? historyFor(sprint.id).carried_points || 0 : 0;
  const missing = Math.max(0, (sprint.commitment || 0) - (done + moving + todo) - carried);
  const total = done + moving + todo + carried + missing;
  return { carried, missing, total, share: total ? Math.round((done / total) * 100) : 0 };
};

const sprintGauge = () => {
  const [done, moving, todo] = [
    sprintPoints('done'),
    sprintPoints('in_progress'),
    sprintPoints('todo'),
  ];
  const sprint = activeSprint();
  // Measured against the commitment, like the commitment card beside it.
  const { carried, missing, total, share } = commitmentParts(sprint, done, moving, todo);
  // A half circle of length π·r, drawn as three strokes laid end to end, with
  // the figure sitting inside it, under the arc.
  const r = 100;
  const length = Math.PI * r;
  const path = `M 20 120 A ${r} ${r} 0 0 1 220 120`;
  const arc = (from, part, kind) =>
    part
      ? `<path class="${kind}" d="${path}" pathLength="${length}" stroke-dasharray="${Math.max(0, (part / total) * length - 4)} ${length}" stroke-dashoffset="${-(from / total) * length}" />`
      : '';
  return `<section class="card gauge-card"><div class="card-head"><h2>Sprint goal progress</h2><button type="button" class="icon-button" data-view="analytics" aria-label="Open analytics">${icon('more_horiz', 20)}</button></div><div class="gauge"><svg viewBox="0 0 240 132" role="img" aria-label="${share}% of the sprint's points done"><path class="track" d="${path}" />${total ? arc(0, done, 'done') + arc(done, moving, 'moving') + arc(done + moving, todo, 'todo') : ''}</svg><p><strong>${share}%</strong><span>of the commitment done</span></p></div><p class="gauge-key"><span class="strong"><i class="done"></i>Completed (${done} pts)</span>${sprint.closed_at ? '' : `<span><i class="moving"></i>In progress (${moving} pts)</span><span class="quiet"><i class="todo"></i>To do (${todo} pts)</span>`}${carried ? `<span class="quiet"><i class="carried"></i>Moved on unfinished (${carried} pts)</span>` : ''}${missing ? `<span class="quiet"><i class="missing"></i>${sprint.closed_at ? 'Never on the board' : 'Not on the board'} (${missing} pts)</span>` : ''}</p></section>`;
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

/**
 * What to flag, from the latest summary. The written brief carries a copy, but
 * a brief that failed to refresh is stale, and its warnings then contradicted
 * every figure around them.
 */
const currentSignals = () => state.summary?.signals || state.narrative?.signals || [];

/** A page or panel with nothing in it yet: what it is for, and the way in. */
const emptyState = (symbol, title, text, action = '') =>
  `<section class="card empty-state"><i class="tile soft">${icon(symbol, 24)}</i><h2>${title}</h2><p>${text}</p>${action ? `<div class="empty-state-actions">${action}</div>` : ''}</section>`;

/** A running timer, wherever you are: what it times, its clock, and Stop. */
const topbarTimer = () => {
  const timer = state.timer;
  if (typeof timer?.elapsed_seconds !== 'number') return '';
  const key = timer.label?.match(/^[A-Z][A-Z0-9]*-\d+/)?.[0] || 'Timer';
  const busy = state.timerBusy || state.timerRequest;
  return `<div class="topbar-timer${timer.running ? ' running' : ''}" role="group" aria-label="Running timer"><button type="button" class="topbar-timer-open" data-view="overview" data-then-scroll=".timer-card" title="${html(timer.label || '')}"><i class="live-dot${timer.running ? ' on' : ''}"></i><b>${html(key)}</b><span class="topbar-timer-clock">${clock(timerSeconds(timer))}</span></button><button type="button" class="icon-button" id="topbar-timer-stop" aria-label="Stop the timer and log the time" title="Stop and log the time" ${busy ? 'disabled' : ''}>${icon('stop', 18)}</button></div>`;
};

/** Time on a story: started here or from its panel, stopped into the sprint's log. */
const timerCard = () => {
  const timer = state.timer;
  const mine = state.issues.filter(
    (issue) => issue.status !== 'done' && (issue.assignee === state.user?.id || !issue.assignee),
  );
  const key = timer?.label?.match(/^[A-Z][A-Z0-9]*-\d+/)?.[0];
  return `<section class="timer-card"><div class="timer-head"><p><i class="live-dot${timer?.running ? ' on' : ''}"></i>Sprint pulse &amp; timer</p>${key ? `<span class="timer-key">${html(key)}</span>` : ''}</div>${
    timer
      ? `<p class="timer-kicker">${timer.settling ? 'Time frozen · retry stopping to save' : timer.project_id && timer.project_id !== state.project?.id ? `Timing in ${html(state.projects.find((project) => project.id === timer.project_id)?.name || 'another project')}` : 'Currently active session'}</p><p class="timer-story">${html((timer.label || '').replace(/^[A-Z][A-Z0-9]*-\d+\s*/, ''))}</p><p class="timer-clock" id="timer-clock">${clock(timerSeconds(timer))}</p><div class="timer-buttons"><button type="button" class="timer-button" id="timer-toggle" aria-label="${timer.running ? 'Pause' : 'Resume'}" ${timer.settling || state.timerBusy || state.timerRequest ? 'disabled' : ''}>${icon(timer.running ? 'pause' : 'play_arrow', 22)}</button><button type="button" class="timer-button stop" id="timer-stop" aria-label="Stop and log the time" ${state.timerBusy || state.timerRequest ? 'disabled' : ''}>${icon('stop', 20)}</button><button type="button" class="timer-log" id="log-work">${icon('add_task', 18)}Log by hand</button></div>`
      : mine.length
        ? `<p class="timer-kicker">Nothing being timed</p><p class="timer-clock idle">00:00:00</p><div class="timer-start"><select id="timer-story" aria-label="Story to time">${mine
            .map((issue) => `<option value="${issue.id}">${html(issue.title)}</option>`)
            .join(
              '',
            )}</select><button type="button" class="timer-button" id="timer-start" aria-label="Start the timer">${icon('play_arrow', 22)}</button></div><button type="button" class="timer-log" id="log-work">${icon('add_task', 18)}Log by hand</button>`
        : activeSprint().closed_at || activeSprint().id === 'no-active-sprint'
          ? '<p class="timer-story wrap">No sprint is running. Time is logged against the next one once it starts.</p>'
          : `<p class="timer-story wrap">Nothing of yours in the sprint to time.</p><button type="button" class="timer-log" id="log-work">${icon('add_task', 18)}Log by hand</button>`
  }</section>`;
};

const personalFocusCard = () => {
  const mine = state.issues.filter(
    (issue) => issue.assignee === state.user?.id && issue.status !== 'done',
  );
  const active = mine.find((issue) => issue.status === 'in_progress');
  const next = mine.find((issue) => issue.status === 'todo');
  const blocked = mine.filter((issue) =>
    (issue.blockedBy || []).some(
      (id) => state.issues.find((candidate) => candidate.id === id)?.status !== 'done',
    ),
  );
  const missing = unwrittenDays();
  const row = (issue, label) =>
    issue
      ? `<button type="button" class="focus-story" data-open-issue="${issue.id}"><span class="tag">${label}</span><b>${html(issue.title)}</b><small>${issue.points || 0} pts${issue.risk ? ' · Running long' : ''}</small>${icon('chevron_right', 18)}</button>`
      : '';
  return `<section class="card personal-focus"><div class="card-head"><div><h2>My work today</h2><p>Your active story, next step, and anything needing attention</p></div><span class="tag mint">${mine.length} open</span></div><div class="focus-stories">${row(active, 'In progress')}${row(next, 'Up next')}${!active && !next ? '<p class="focus-clear">Nothing assigned right now. Check the backlog or ask your lead what is next.</p>' : ''}</div><div class="focus-signals"><button type="button" data-view="work"><b>${blocked.length}</b><span>blocked</span></button><button type="button" data-view="memory" data-memory-tab="journal"><b>${missing.length}</b><span>journal gaps</span></button><button type="button" data-view="work"><b>${mine.reduce((sum, issue) => sum + Number(issue.points || 0), 0)}</b><span>points open</span></button></div></section>`;
};

/** The lead's daily control centre: verified signals turned into reviewable next moves. */
const sprintCommander = () => {
  if (!isLead() || activeSprint().closed_at) return '';
  const signals = currentSignals();
  const actionFor = (signal) => {
    if (['overloaded', 'over_assigned', 'overcommitted', 'behind_pace'].includes(signal.code))
      return ['Rebalance the plan', 'data-rebalance'];
    if (['unassigned_work', 'under_scoped', 'nothing_scoped'].includes(signal.code))
      return ['Review sprint plan', 'data-view="plan"'];
    if (['blocked_work', 'at_risk'].includes(signal.code))
      return ['Open the board', 'data-view="work"'];
    if (signal.code === 'no_logged_work') return ['Open standup', 'data-view="standup"'];
    return ['Inspect analytics', 'data-view="analytics"'];
  };
  const priorities = signals.filter((signal) => signal.level !== 'good').slice(0, 4);
  // Called AI only when a model wrote it; the rules are labelled as the data.
  const byModel = Boolean(
    state.narrative?.generated_by && state.narrative.generated_by !== 'rules',
  );
  const cards = priorities.length
    ? priorities
        .map((signal, index) => {
          const [label, action] = actionFor(signal);
          return `<article class="commander-action ${html(signal.level)}"><span class="commander-rank">${String(index + 1).padStart(2, '0')}</span><div><p>${signal.level === 'risk' ? 'Act today' : 'Review next'}</p><h3>${html(signal.message)}</h3><small>Verified from sprint state · no change is automatic</small></div><button type="button" class="button small" ${action}>${html(label)}</button></article>`;
        })
        .join('')
    : `<div class="commander-clear">${icon('verified', 25)}<div><b>No intervention recommended.</b><p>The sprint has no current risk or watch signals. Arc will keep checking the verified facts.</p></div></div>`;
  return `<section class="sprint-commander"><div class="commander-head"><div><p class="eyebrow">${byModel ? `${spark(13)}AI SPRINT COMMANDER` : 'SPRINT COMMANDER'}</p><h2>Today’s decisions, in order.</h2><p>${html(state.narrative?.narrative || 'Arc turns delivery signals into a focused review queue. Every action stays under human control.')}</p></div><span class="tag${byModel ? ' mint' : ''}"${byModel ? ` title="${html(state.narrative.generated_by)}"` : ''}>${byModel ? `${spark(12)}AI` : 'From your data'}</span></div><div class="commander-actions">${cards}</div><footer><span>${priorities.length} ${priorities.length === 1 ? 'decision' : 'decisions'} surfaced</span><button type="button" class="link" data-view="analytics">See every signal and source →</button></footer></section>`;
};

/** Explainable early warnings from saved work, dependencies and the delivery replay. */
const predictiveRiskPanel = () => {
  const sprint = activeSprint();
  const chance = state.summary?.finish_chance;
  const sprintIssues = state.issues.filter(
    (issue) => issue.sprintId === sprint.id && issue.status !== 'done' && !issue.splitInto?.length,
  );
  const warnings = [];
  for (const issue of sprintIssues) {
    const blockers = (issue.blockedBy || []).filter(
      (id) => state.issues.find((candidate) => candidate.id === id)?.status !== 'done',
    );
    let level = '';
    let reason = '';
    let evidence = '';
    if (blockers.length) {
      level = 'risk';
      reason = `${blockers.length} unfinished ${blockers.length === 1 ? 'dependency is' : 'dependencies are'} holding this work.`;
      evidence = 'Dependency graph';
    } else if (issue.risk) {
      level = 'risk';
      reason = issue.risk;
      evidence = 'Elapsed work vs similar completed stories';
    } else if (!issue.assignee && Number(issue.points || 0) >= 3) {
      level = 'watch';
      reason = `${issue.points} points remain without an owner.`;
      evidence = 'Sprint scope and ownership';
    } else if (issue.deliveryRiskReason) {
      level = 'watch';
      reason = `Recorded delivery risk: ${String(issue.deliveryRiskReason).replaceAll('_', ' ')}.`;
      evidence = 'Team risk record';
    }
    if (level) warnings.push({ issue, level, reason, evidence });
  }
  warnings.sort((a, b) => Number(b.level === 'risk') - Number(a.level === 'risk'));
  const forecastRisk =
    chance?.probability != null && chance.probability < 70
      ? `<article class="prediction ${chance.probability < 45 ? 'risk' : 'watch'}"><span class="prediction-score"><b>${chance.probability}%</b><small>on time</small></span><div><p>${chance.probability < 45 ? 'SPRINT RISK' : 'EARLY WARNING'}</p><h3>${chance.remaining_points} points across ${chance.days_left} working days.</h3><small>Based on 2,000 replays of ${chance.days_sampled} actual delivery days.</small></div><button type="button" class="button small" data-rebalance>Test an intervention</button></article>`
      : '';
  const storyWarnings = warnings
    .slice(0, 4)
    .map(
      ({ issue, level, reason, evidence }) =>
        `<article class="prediction ${level}"><span class="prediction-score">${icon(level === 'risk' ? 'warning' : 'schedule', 20)}</span><div><p>${level === 'risk' ? 'LIKELY TO SLIP' : 'WATCH EARLY'}</p><h3>${html(issue.title)}</h3><span>${html(reason)}</span><small>Evidence: ${html(evidence)}</small></div><button type="button" class="button small" data-open-issue="${issue.id}">Review story</button></article>`,
    )
    .join('');
  const body =
    forecastRisk || storyWarnings
      ? `${forecastRisk}${storyWarnings}`
      : activeSprint().closed_at
        ? `<div class="prediction-clear">${icon('verified', 24)}<div><b>Sprint closed.</b><p>Forecasts look ahead in a running sprint.</p></div></div>`
        : `<div class="prediction-clear">${icon('verified', 24)}<div><b>No forecast warning.</b><p>The replay of the team’s days, story ownership and dependencies point to nothing slipping. Day-to-day risks are listed under Risk signals.</p></div></div>`;
  const rescueTarget =
    warnings[0]?.issue || sprintIssues.slice().sort((a, b) => b.points - a.points)[0];
  const scopeTarget = sprintIssues
    .filter((issue) => issue.status === 'todo')
    .sort((a, b) => {
      const rank = { low: 0, medium: 1, high: 2 };
      return (rank[a.priority] ?? 1) - (rank[b.priority] ?? 1) || b.points - a.points;
    })[0];
  const rescuePlans =
    forecastRisk || storyWarnings
      ? `<section class="rescue-plans"><div class="rescue-head"><div><p>${spark(12)}AI SPRINT RESCUE</p><h3>Three recovery paths. You choose the trade-off.</h3></div><span>Prepared only · nothing applied</span></div><div class="rescue-grid">
          <article><header><em>01</em><span class="tag mint">Keep scope</span></header><h4>Rebalance ownership</h4><p>Re-run verified owner matching with current capacity, leave and related-work evidence.</p><dl><div><dt>Best for</dt><dd>Overload and ownership gaps</dd></div><div><dt>Projected impact</dt><dd>Redistributes load; commitment unchanged</dd></div></dl><button type="button" class="button" data-rebalance>Preview rebalance</button></article>
          <article><header><em>02</em><span class="tag">Protect goal</span></header><h4>Reduce lower-priority scope</h4><p>${scopeTarget ? `Review “${html(scopeTarget.title)}” before moving ${scopeTarget.points || 0} points out of the sprint.` : 'Review the lowest-priority unfinished work before changing commitment.'}</p><dl><div><dt>Best for</dt><dd>Too much work for days remaining</dd></div><div><dt>Projected impact</dt><dd>${scopeTarget ? `${scopeTarget.points || 0} fewer committed points` : 'Depends on the story selected'}</dd></div></dl><button type="button" class="button" ${scopeTarget ? `data-open-issue="${scopeTarget.id}"` : 'data-view="plan"'}>Review scope</button></article>
          <article><header><em>03</em><span class="tag">Keep intent</span></header><h4>Split the riskiest story</h4><p>${rescueTarget ? `Break “${html(rescueTarget.title)}” into independently reviewable outcomes.` : 'Choose a large story and separate its smallest valuable outcome.'}</p><dl><div><dt>Best for</dt><dd>Large or blocked stories</dd></div><div><dt>Projected impact</dt><dd>Creates smaller delivery checkpoints</dd></div></dl><button type="button" class="button" ${rescueTarget ? `data-open-issue="${rescueTarget.id}"` : 'data-view="work"'}>Review split</button></article>
        </div><footer>These are decision previews, not promises. Rebalance, scope and split changes each require their own explicit review.</footer></section>`
      : '';
  return `<section class="card predictive-risk"><div class="card-head"><div class="card-title"><i class="tile soft">${icon('show_chart', 20)}</i><div><h2>Predictive risk radar</h2><p>What may slip, why, and where to intervene</p></div></div><span class="tag mint">Explainable forecast</span></div><div class="prediction-list">${body}</div>${rescuePlans}<footer>Predictions use delivery history and saved project facts—not sentiment or employee surveillance.</footer></section>`;
};

/** A rules-based focus brief: real work, not invented AI productivity scores. */
const sprintFocus = (sprint) => {
  const stories = state.issues.filter(
    (issue) => issue.sprintId === sprint.id && !issue.splitInto?.length,
  );
  const unfinished = stories.filter((issue) => issue.status !== 'done');
  const blocked = (issue) =>
    (issue.blockedBy || []).some(
      (id) => allStories().find((other) => other.id === id)?.status !== 'done',
    );
  const attention = unfinished.filter((issue) => issue.risk || blocked(issue));
  const mine = unfinished.filter((issue) => issue.assignee === state.user?.id);
  const focus = sprint.closed_at
    ? null
    : mine.find((issue) => issue.status === 'in_progress' && !blocked(issue)) ||
      mine.find((issue) => !blocked(issue)) ||
      mine[0];
  const day = new Date(`${projectDay()}T12:00:00`).toLocaleDateString(undefined, {
    weekday: 'long',
    month: 'short',
    day: 'numeric',
  });
  const headline = sprint.closed_at
    ? 'A chapter, completed.'
    : attention.length
      ? 'A little clarity. More momentum.'
      : 'Make room for your best work.';
  const description = sprint.closed_at
    ? 'Take the lessons forward. Your delivered work and its history stay right here.'
    : attention.length
      ? `${attention.length} ${attention.length === 1 ? 'story needs' : 'stories need'} a closer look. Unblock the next step, then keep moving.`
      : unfinished.length
        ? `${unfinished.length} ${unfinished.length === 1 ? 'story is' : 'stories are'} still in play. One clear next step makes all the difference.`
        : 'A clear board. Shape the next piece of work with your team.';
  return `<section class="sprint-focus" aria-label="Sprint focus">
    <div class="focus-editorial"><p class="focus-date"><span class="focus-status-dot" aria-hidden="true"></span>${html(day)}<span>${state.syncError || !state.hydrated ? 'Saved snapshot' : 'Workspace brief'}</span></p><h2>${headline}</h2><p class="focus-description">${description}</p>
    <button class="focus-board-link" type="button" ${sprint.closed_at ? 'data-view="sprints"' : 'data-focus-board'}>${sprint.closed_at ? 'Review this sprint' : 'Open the sprint'}${icon('arrow_forward', 18)}</button></div>
    <div class="focus-next"><div class="focus-next-head"><span>${icon('adjust', 16)}${focus ? 'Your next move' : 'In perspective'}</span><span>${sprint.closed_at ? 'Closed' : 'This sprint'}</span></div>
      ${focus ? `<button class="focus-next-story" data-focus-story="${html(focus.id)}"><span>${html(state.project?.key || 'ARC')}${focus.number ? `–${focus.number}` : ''} · ${blocked(focus) ? 'Blocked' : focus.status === 'in_progress' ? 'In progress' : 'Ready to start'}</span><b>${html(focus.title)}</b><small>Open story${icon('north_east', 16)}</small></button>` : `<div class="focus-next-empty"><b>${sprint.closed_at ? 'Carry the learning forward.' : 'Good work starts with a clear plan.'}</b><p>${sprint.closed_at ? 'The sprint is closed; its record is preserved.' : 'Open the sprint to see the team’s work, or plan what comes next.'}</p></div>`}
      <div class="focus-next-foot"><span><b>${unfinished.length}</b> remaining</span><span><b>${attention.length}</b> need attention</span></div>
    </div><svg class="focus-orbits" viewBox="0 0 300 300" fill="none" aria-hidden="true"><circle cx="150" cy="150" r="130"/><circle cx="150" cy="150" r="100"/><circle cx="150" cy="150" r="70"/><path d="M20 150a130 130 0 0 1 130-130"/><circle class="orbit-dot" cx="150" cy="20" r="6"/></svg>
  </section>`;
};

export const overview = () => {
  const sprint = activeSprint();
  const action =
    state.project?.access_policy === 2 && !isLead()
      ? ''
      : sprint.closed_at
        ? `<button class="button dark" id="new-sprint">${icon('add', 18)}New sprint</button>`
        : state.sprints.length
          ? `<button class="button" id="new-issue">${icon('add', 18)}Add story</button><button class="button dark" data-view="plan">${icon('auto_awesome', 18)}Plan sprint</button>`
          : `<button class="button dark" id="new-sprint">${icon('add', 18)}Create first sprint</button>`;
  const running = sprint.start && !sprint.closed_at;
  if (!state.sprints.length)
    return `${head(
      'Your workspace',
      'Set up your first sprint',
      'Bring in the team, shape the backlog, and start with a plan everyone can trust.',
      action,
      { eyebrow: 'Getting started' },
    )}${organizationFeed()}${updatePanel()}${digestPanel()}${onboarding()}<section class="card launch-card"><i class="tile mint">${icon('rocket_launch', 24)}</i><div><h2>Start with the sprint goal</h2><p>Create a sprint, add the work that supports its goal, then let capacity and leave shape the plan.</p></div><ol><li><b>1</b><span><strong>Create the sprint</strong><small>Set the dates, goal, and commitment.</small></span></li><li><b>2</b><span><strong>Add stories</strong><small>Capture the work before assigning it.</small></span></li><li><b>3</b><span><strong>Plan with capacity</strong><small>Balance work against the team’s real availability.</small></span></li></ol></section>`;
  // The sprint's figures and the dashboard first, as the day starts.
  return `${head(
    sprint.start ? `${html(sprint.name)} Overview` : 'Dashboard',
    html(sprint.name),
    sprint.start
      ? `${sprint.goal ? `${html(sprint.goal)}. ` : ''}Velocity, balance and burndown for the sprint, together.`
      : sprintRange(sprint),
    action,
    { tag: running ? 'Active run' : '' },
  )}${organizationFeed()}${updatePanel()}${digestPanel()}${onboarding()}${sprintFocus(sprint)}${sprintCommander()}${statCards(sprint)}<div class="dash-grid">
    <div class="stack">
      <section class="card days-card"><div class="card-head"><div><h2>Sprint velocity &amp; daily burn</h2><p>Points finished each day against the pace needed</p></div>${(state.summary?.burndown || []).length > 1 ? `<p class="legend"><span><i class="done"></i>Finished (${sprintPoints('done')} pts)</span>${sprint.closed_at ? '' : '<span><i class="today"></i>Today</span><span><i class="ahead"></i>Days to come, at the pace needed</span>'}</p>` : ''}</div>${sprintDays(sprint)}</section>
      ${epicCard()}
      ${teamWork(sprint)}
    </div>
    <div class="stack">
      ${sprintGauge()}
      ${isLead() ? '' : personalFocusCard()}
      ${insightPanel()}
      ${timerCard()}
    </div>
  </div>`;
};
/** Committed against delivered, per sprint, as paired capsules: the chart a lead is asked about. */
const velocityChart = (rows) => {
  if (rows.length < 1) {
    return '<div class="chart-empty">Velocity appears once a sprint has finished.</div>';
  }
  // A trend needs two points; one sprint is a sentence, not a chart.
  if (rows.length < 2) {
    const [row] = rows;
    return `<div class="chart-empty">${html(row.name || 'The first sprint')} delivered ${row.delivered} of ${row.committed} committed points. The trend appears after the next sprint.</div>`;
  }
  const ceiling = Math.max(...rows.flatMap((row) => [row.committed, row.delivered]), 1);
  return `<div class="velocity-pairs" role="img" aria-label="Committed against delivered points per sprint">${rows
    .map(
      (row, index) =>
        `<div class="pair${index === rows.length - 1 ? ' latest' : ''}"><span class="pair-figure">${row.delivered} / ${row.committed}</span><div class="pair-bars"><i class="committed" data-height="${Math.max(6, (row.committed / ceiling) * 100)}%" title="${html(row.name)}: ${row.committed} committed"></i><i class="delivered" data-height="${Math.max(6, (row.delivered / ceiling) * 100)}%" title="${html(row.name)}: ${row.delivered} delivered"></i></div><b>${html(row.name)}</b><small>${row.committed ? `${Math.round((row.delivered / row.committed) * 100)}%` : '—'}</small></div>`,
    )
    .join('')}</div>`;
};

/** A release evidence review. It can block or request evidence, never authorize deployment. */
const releaseReadiness = () => {
  const sprint = activeSprint();
  const chance = state.summary?.finish_chance;
  const active = state.issues.filter(
    (issue) => issue.sprintId === sprint.id && !issue.splitInto?.length,
  );
  const unresolved = active.filter((issue) =>
    (issue.blockedBy || []).some(
      (id) => allStories().find((candidate) => candidate.id === id)?.status !== 'done',
    ),
  );
  const risky = active.filter((issue) => issue.risk || issue.deliveryRiskReason);
  const openEpics = state.epics.filter(
    (epic) => Number(epic.done_stories || 0) < Number(epic.stories || 0),
  );
  const releaseDecisions = state.memories.filter(
    (memory) =>
      memory.kind === 'decision' &&
      /\b(release|deploy|production|launch|rollback)\b/i.test(memory.summary),
  );
  const pullRequests = active.flatMap((issue) => issue.pullRequests || []);
  const merged = pullRequests.filter((pr) => pr.state === 'merged').length;
  const connected = [
    state.integrations?.github_connected && 'GitHub',
    state.integrations?.sentry_connected && 'Sentry',
  ].filter(Boolean);
  const hardBlocks = unresolved.length + risky.length;
  const status = hardBlocks
    ? ['Blockers found', 'risk']
    : chance?.probability != null && chance.probability < 70
      ? ['Review required', 'watch']
      : ['Evidence review', 'mint'];
  const check = (tone, title, detail, action = '') =>
    `<li class="${tone}">${icon(tone === 'pass' ? 'check_circle' : tone === 'block' ? 'warning' : 'info', 18)}<div><b>${html(title)}</b><span>${html(detail)}</span></div>${action}</li>`;
  return `<section class="card release-readiness"><div class="card-head"><div class="card-title"><i class="tile soft">${icon('rocket_launch', 20)}</i><div><h2>Release-readiness review</h2><p>Delivery evidence for a human go/no-go decision</p></div></div><span class="tag ${status[1]}">${status[0]}</span></div><ul class="release-checks">
    ${check(chance?.probability == null ? 'review' : chance.probability >= 70 ? 'pass' : 'block', 'Delivery forecast', chance?.probability == null ? 'Not enough delivery history for an on-time probability.' : `${chance.probability}% on-time chance · ${chance.remaining_points} points across ${chance.days_left} working days`, '<button type="button" class="link" data-view="analytics">Inspect forecast</button>')}
    ${check(unresolved.length ? 'block' : 'pass', 'Dependencies', unresolved.length ? `${unresolved.length} ${unresolved.length === 1 ? 'story has' : 'stories have'} unfinished dependencies.` : sprint.closed_at ? `No unfinished dependency blocked ${sprint.name} work.` : 'No unfinished dependency blocks active sprint work.', '<button type="button" class="link" data-view="work">Open board</button>')}
    ${check(risky.length ? 'block' : 'pass', 'Recorded delivery risk', risky.length ? `${risky.length} active ${risky.length === 1 ? 'story needs' : 'stories need'} explicit review.` : sprint.closed_at ? `No ${sprint.name} story carried a recorded or running-long risk.` : 'No active story carries a recorded or running-long risk.', '<button type="button" class="link" data-view="work">Review risks</button>')}
    ${check(openEpics.length ? 'review' : 'pass', 'Epic completion', openEpics.length ? `${openEpics.length} ${openEpics.length === 1 ? 'epic is' : 'epics are'} still open; confirm whether release scope is smaller.` : state.epics.length ? 'Every tracked epic is complete.' : 'No epic release scope has been recorded.', '<button type="button" class="link" data-view="backlog">Review epics</button>')}
    ${check(releaseDecisions.length ? 'pass' : 'review', 'Approved release decisions', releaseDecisions.length ? `${releaseDecisions.length} release-related ${releaseDecisions.length === 1 ? 'decision is' : 'decisions are'} available for the reviewer.` : 'No approved release, rollback or production decision is recorded.', '<button type="button" class="link" data-view="memory">Open decisions</button>')}
    ${check(merged || connected.length ? 'pass' : 'review', 'Operational evidence', `${merged} merged pull ${merged === 1 ? 'request' : 'requests'} visible · ${connected.length ? `${connected.join(' and ')} connected` : 'GitHub and Sentry evidence not connected'}`, '<button type="button" class="link" data-view="settings">Check integrations</button>')}
  </ul><footer><b>Arc cannot approve or execute a release.</b> This review identifies evidence and blockers; an authorized human owns the final go/no-go decision and deployment controls.</footer></section>`;
};

export const analytics = () => {
  // Newest last, so the chart reads left to right through time.
  const rows = state.sprints
    .slice()
    .sort((a, b) => (a.start || '').localeCompare(b.start || ''))
    .map((sprint) => ({
      name: sprint.name,
      goal: sprint.goal,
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
    ? Math.round((finished.reduce((sum, row) => sum + row.delivered, 0) / finished.length) * 10) /
      10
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
  const sprint = activeSprint();
  const burnDays = (state.summary?.burndown || []).length;
  const chance =
    state.summary?.finish_chance?.probability != null ? state.summary.finish_chance : null;
  const [done, moving, todo] = [
    sprintPoints('done'),
    sprintPoints('in_progress'),
    sprintPoints('todo'),
  ];
  // Against the commitment, as everywhere else.
  const { carried, missing, total, share } = commitmentParts(sprint, done, moving, todo);
  const ceiling = Math.max(1, ...rows.map((row) => Math.max(row.committed, row.delivered)));
  const narrative = state.narrative;
  const completionGaps = state.completionGaps || [];
  const SIGNAL_ICON = { risk: 'warning', watch: 'error', good: 'verified_user', info: 'info' };

  return `${head(
    'Analytics &amp; Burndown',
    'How the team actually delivers',
    'The burndown, the Monte Carlo replay of the team’s own days, and how every sprint landed. Measured from finished stories and logged hours, not estimates.',
    `${state.sprints.length ? `<span class="filter-pill static">${icon('bolt', 18)}${html(sprint.name)}${sprint.closed_at ? ' (closed)' : ' (active)'}</span>${sprint.start ? `<span class="filter-pill static">${icon('calendar_today', 18)}${html(shortDate(sprint.start))} – ${html(shortDate(lastDay(sprint)))}</span>` : ''}${sprint.closed_at ? '' : `<button class="button dark" id="rebalance" type="button">${icon('autorenew', 18)}Rebalance simulation</button>`}` : ''}`,
    { eyebrow: 'Sprint telemetry · Measured, not estimated' },
  )}
    <div class="stat-cards titled">${[
      statCard({
        title: sprint.closed_at ? 'Delivered' : 'Monte Carlo on-time',
        value: sprint.closed_at ? `${share}%` : chance ? `${chance.probability}%` : 'Not yet',
        chip: chance && !sprint.closed_at ? `${icon('casino', 14)}2,000 replays` : '',
        note: sprint.closed_at
          ? 'of the commitment, at close'
          : chance
            ? `of ${chance.days_sampled} days so far`
            : html(state.summary?.finish_chance?.note || 'Needs a few working days of history'),
        hero: true,
      }),
      statCard({
        title: 'Velocity average',
        value: averageVelocity || '—',
        unit: averageVelocity ? 'pts/sprint' : '',
        note: `${icon('show_chart', 16)}across ${finished.length || 0} finished ${finished.length === 1 ? 'sprint' : 'sprints'}`,
      }),
      statCard({
        title: 'Hours per point',
        value: perPoint,
        unit: perPoint === '—' ? '' : 'hrs',
        note: '<i class="dot mint"></i>What the planner estimates with',
      }),
      statCard({
        title: 'Predictability index',
        value: predictability ? `${predictability}%` : '—',
        unit: predictability >= 85 ? 'optimal' : '',
        note: `${icon('verified', 16)}of what was committed`,
      }),
    ].join('')}</div>
    ${
      completionGaps.length
        ? `<section class="card"><div class="card-head"><div><h2>Repair legacy burndown dates</h2><p>Review when these finished stories completed. The sprint end is suggested, never applied automatically.</p></div><span class="tag">${completionGaps.length} missing</span></div><div class="workspace-list">${completionGaps
            .map(
              (gap) =>
                `<div class="workspace-row"><div><b>${html(state.project?.key || 'ARC')}-${gap.number} · ${html(gap.title)}</b><small>${html(gap.sprint_name)} · ${html(shortDate(gap.start_date))}–${html(shortDate(gap.end_date))}</small></div><label>Completed <input type="date" data-completion-date="${gap.issue_id}" min="${gap.start_date}" max="${gap.end_date}" value="${gap.suggested_on}" /></label><button type="button" class="button small" data-completion-repair="${gap.issue_id}">Apply date</button></div>`,
            )
            .join('')}</div></section>`
        : ''
    }
    <div class="split-grid">
      <div class="stack">
        <section class="card burndown-panel"><div class="card-head"><div><h2>Burndown &amp; Monte Carlo cone</h2><p>${burnDays > 1 ? `Points outstanding over ${burnDays} working days, and where the replays finish` : 'Points outstanding each working day, and where the replays finish'}</p></div>${burnDays > 1 ? `<p class="legend"><span><i class="line ideal"></i>Ideal line</span><span><i class="done"></i>Actual burn</span>${chance?.likely_by ? '<span class="cone-key"><i class="moving"></i>P50–P85 Monte Carlo</span>' : ''}</p>` : ''}</div>${burndownChart()}</section>
        <section class="card"><div class="card-head"><div><h2>Daily velocity rhythm</h2><p>Points finished each day of ${html(sprint.name || 'the sprint')}</p></div>${sprint.closed_at ? '' : '<p class="legend"><span><i class="done"></i>Done</span><span><i class="moving"></i>Today</span><span><i class="todo"></i>Still to come</span></p>'}</div>${sprintDays(sprint)}</section>
        <section class="card"><div class="card-head"><div><h2>Historical sprint velocity &amp; capacity</h2><p>Committed against delivered points, sprint by sprint</p></div>${predictability ? `<span class="tag mint">${icon('trending_up', 14)}${predictability}% delivery accuracy</span>` : ''}</div>
          ${
            rows.length
              ? `<div class="velocity">${rows
                  .map(
                    (row) =>
                      `<div class="velocity-row"><p><b>${html(row.name)}${row.goal ? ` <small>(${html(row.goal)})</small>` : ''}${row.closed ? '' : ' <i class="dot mint" title="Running"></i>'}</b><span>${row.committed} committed / <b>${row.delivered} ${row.closed ? 'delivered' : 'burned'}</b>${row.committed ? ` (${Math.round((row.delivered / row.committed) * 100)}%)` : ''}</span></p><span class="velocity-bar" title="${html(row.name)}: ${row.delivered} of ${row.committed}"><i class="committed" data-width="${(row.committed / ceiling) * 100}%"></i><i class="delivered${row.closed ? '' : ' open'}" data-width="${(row.delivered / ceiling) * 100}%"></i></span></div>`,
                  )
                  .join('')}</div>`
              : '<div class="chart-empty">Velocity appears once a sprint has finished.</div>'
          }
        </section>
        <section class="card"><div class="card-head"><div><h2>Where the hours went</h2><p>Logged work by person</p></div>${hours ? `<span class="tag">${Math.round(hours)}h logged</span>` : ''}</div>
          ${
            byPerson.some((row) => row.hours)
              ? `<div class="hours-list">${byPerson
                  .map(
                    (row) => `<div class="hours-row">
                    <span class="person"><i class="avatar">${initials(row.name)}</i>${html(row.name)}</span>
                    <span class="load-bar"><i data-width="${Math.round((row.hours / peak) * 100)}%"></i></span>
                    <span class="figure">${Math.round(row.hours)}h</span>
                  </div>`,
                  )
                  .join('')}</div>`
              : '<div class="chart-empty">Log work against the sprint to see where time goes.</div>'
          }
        </section>
      </div>
      <div class="stack">
        ${releaseReadiness()}
        ${predictiveRiskPanel()}
        <section class="card"><div class="card-head"><div class="card-title"><i class="tile soft">${icon('psychology', 20)}</i><h2>Risk signals</h2></div>${narrative?.generated_by && narrative.generated_by !== 'rules' ? `<span class="tag mint" title="${html(narrative.generated_by)}">${spark(12)}AI</span>` : '<span class="tag mint">From your data</span>'}</div>
          ${
            currentSignals().length
              ? `<ul class="risk-cards">${currentSignals()
                  .slice(0, 4)
                  .map(
                    (signal) =>
                      `<li class="${signal.level}"><i class="tile soft">${icon(SIGNAL_ICON[signal.level] || 'info', 18)}</i><p>${html(signal.message)}</p></li>`,
                  )
                  .join('')}</ul>`
              : `<p class="muted-note">${sprint.closed_at ? 'The sprint is closed, so nothing is flagged.' : 'Nothing flagged. Risks appear here as the sprint runs.'}</p>`
          }
        </section>
        <section class="card gauge-card"><div class="card-head"><div><h2>Sprint commitment</h2><p>${sprint.closed_at ? 'Delivered at close' : 'Delivered so far'}</p></div></div>${halfGauge(
          share,
          'of the commitment',
          total
            ? [
                [(done / total) * 100, 'done'],
                [(moving / total) * 100, 'moving'],
              ]
            : null,
        )}<p class="gauge-key boxed"><span class="strong"><i class="done"></i>Delivered (${done} pts)</span><span class="quiet"><i class="todo"></i>${sprint.closed_at ? 'Not delivered' : 'Remaining'} (${moving + todo + carried + missing} pts)</span></p></section>
        ${forecastPanel()}
        ${
          chance
            ? `<section class="timer-card replay-card"><div class="timer-head"><p>${icon('science', 18)}Monte Carlo replay</p><span class="timer-key">2,000 runs</span></div><p class="replay-text">The team’s ${chance.days_sampled} working days so far, replayed over the ${chance.days_left} left.${chance.likely_by ? ` Half the replays finish by <b>${html(shortDate(chance.likely_by))}</b>` : ''}${chance.safe_by ? `, and 85 in 100 by <b>${html(shortDate(chance.safe_by))}</b>.` : '.'}</p><div class="replay-margin"><p><span>Likely on time</span><b>${chance.probability}%</b></p><span class="glance-bar"><i data-width="${chance.probability}%"></i></span></div></section>`
            : ''
        }
      </div>
    </div>`;
};

export const sprints = () => {
  const inYear = state.sprints
    .filter(
      ({ start, end }) =>
        start && +start.slice(0, 4) <= state.year && +(end || start).slice(0, 4) >= state.year,
    )
    .sort((a, b) => (b.start || '').localeCompare(a.start || ''));
  const current = activeSprint();
  const closed = state.sprints.filter((sprint) => sprint.closed_at);
  const recent = state.sprints
    .slice()
    .sort((a, b) => (a.start || '').localeCompare(b.start || ''))
    .slice(-5)
    .map((sprint) => ({
      name: sprint.name,
      committed: sprint.commitment || 0,
      delivered: historyFor(sprint.id).delivered_points,
    }));
  const scored = closed.filter((sprint) => sprint.commitment);
  const average = scored.length
    ? (
        scored.reduce((sum, sprint) => sum + historyFor(sprint.id).delivered_points, 0) /
        scored.length
      )
        .toFixed(1)
        .replace(/\.0$/, '')
    : '—';
  const accuracy = scored.length
    ? (
        (scored.reduce(
          (sum, sprint) =>
            sum + Math.min(1, historyFor(sprint.id).delivered_points / sprint.commitment),
          0,
        ) /
          scored.length) *
        100
      ).toFixed(0)
    : '—';
  const decisions = state.memories.filter((item) => item.kind === 'decision').length;
  // A closed sprint ends the day it closed, not the day it was planned to.
  const range = (sprint) => {
    if (!sprint.start) return '';
    const end = lastDay(sprint);
    if (!sprint.closed_at)
      return `${shortDate(sprint.start)} – ${shortDate(end)}, ${end.slice(0, 4)}`;
    return end === sprint.start
      ? `Closed ${shortDate(end)}, ${end.slice(0, 4)}`
      : `${shortDate(sprint.start)} – closed ${shortDate(end)}, ${end.slice(0, 4)}`;
  };
  const ledger = state.sprintLedger;
  const ledgerSprint = state.sprints.find((sprint) => sprint.id === ledger?.sprintId);
  const ledgerPanel = ledger
    ? `<section class="card sprint-ledger-detail"><div class="card-head"><div><h2>${html(ledgerSprint?.name || 'Sprint')} story ledger</h2><p>Read-only record of what this sprint delivered and what it carried over unfinished.</p></div><button type="button" class="icon-button" id="close-sprint-ledger" aria-label="Close story ledger">${icon('close', 20)}</button></div>${
        ledger.loading
          ? '<div class="chart-empty">Loading the story ledger…</div>'
          : ledger.error
            ? `<div class="chart-empty" role="alert">${html(ledger.error)}<button type="button" class="button small" data-sprint-ledger="${html(ledger.sprintId)}">Retry story ledger</button></div>`
            : ledger.issues?.length
              ? `<ul class="review-record">${ledger.issues
                  .map((issue) => {
                    const owner = state.members.find((member) => member.id === issue.assignee);
                    return `<li><button type="button" class="link" data-open-story="${issue.id}">${html(state.project?.key || 'ARC')}-${issue.number} · ${html(issue.title)}</button><small>${issue.points} pts · ${html(issue.sprintId !== ledger.sprintId ? 'Carried over unfinished' : issue.status === 'done' ? 'Delivered' : 'Retained history')}${issue.completedOn && issue.sprintId === ledger.sprintId ? ` ${html(shortDate(issue.completedOn))}` : ''}${owner ? ` · ${html(owner.name)}` : ''}</small></li>`;
                  })
                  .join('')}</ul>`
              : '<div class="chart-empty">No stories were recorded in this sprint.</div>'
      }</section>`
    : '';
  const review = state.sprintReview;
  const reviewSprint = state.sprints.find((sprint) => sprint.id === review?.sprintId);
  const reviewPanel = review
    ? `<section class="card sprint-review-story"><div class="card-head"><div><p class="eyebrow">${spark(12)}SPRINT REVIEW STORY</p><h2>${html(reviewSprint?.name || 'Sprint')} demo narrative</h2><p>Editable talking points grounded in delivered stories</p></div><button type="button" class="icon-button" id="sprint-review-close" aria-label="Close">${icon('close', 18)}</button></div>${review.error ? `<div class="business-notice" role="alert"><p>${html(review.error)}</p><button type="button" class="button small" data-sprint-review="${html(review.sprintId)}">Retry review story</button></div>` : review.loading ? '<div class="chart-empty" role="status">Preparing verified outcomes…</div>' : `<label>Talking points<textarea id="sprint-review-draft" rows="9" maxlength="6000">${html(review.draft)}</textarea></label><div class="review-evidence"><b>Linked delivery evidence</b>${review.stories.length ? review.stories.map((story) => `<button type="button" data-open-story="${story.id}">${html(state.project?.key || 'ARC')}-${story.number} · ${html(story.title)}</button>`).join('') : '<span>No delivered stories were recorded.</span>'}</div><div class="brief-actions"><button type="button" class="button" id="sprint-review-copy">${icon('content_copy', 16)}Copy talking points</button></div><footer>Arc summarizes verified delivery records. Edit impact claims yourself; nothing is sent, published or presented automatically.</footer>`}</section>`
    : '';

  const row = (sprint) => {
    const totals = historyFor(sprint.id);
    const delivered = totals.delivered_points;
    const open = totals.stories - totals.done_stories;
    const share = sprint.commitment ? Math.round((delivered / sprint.commitment) * 100) : 0;
    const isClosed = Boolean(sprint.closed_at);
    const isCurrent = sprint.id === current.id && !isClosed;
    return `<article class="card sprint-card${isCurrent ? ' current' : ''}${isClosed ? ' closed' : ''}">
      <div class="sprint-card-head">
        <span class="sprint-chip${isCurrent ? ' live' : ''}">${html(sprint.name)}</span>
        <h3>${sprint.goal ? html(sprint.goal) : 'No goal set'}</h3>
        ${sprint.start ? `<span class="tag mint">${html(range(sprint))}</span>` : ''}
        <span class="sprint-status">${icon(isClosed ? 'archive' : isCurrent ? 'bolt' : 'schedule', 16)}${html(sprint.status)}</span>
      </div>
      <div class="sprint-figures">
        <span>${icon('check_circle', 16)}Delivered: ${delivered}/${sprint.commitment} pts (${share}%)</span>
        <span>${icon('task_alt', 16)}${totals.done_stories} of ${totals.stories} ${totals.stories === 1 ? 'story' : 'stories'}</span>
        ${open ? `<span>${icon('pending', 16)}${open} ${isClosed ? 'carried over' : `open ${open === 1 ? 'story' : 'stories'}`}</span>` : ''}
      </div>
      <div class="sprint-card-actions">
        ${isClosed ? `<button class="button" data-sprint-ledger="${sprint.id}">${icon('inventory_2', 16)}View story ledger</button>` : ''}
        <button class="button" data-sprint-review="${sprint.id}">${icon('fact_check', 16)}Sprint review</button>
        ${retroReady(sprint) ? `<button class="button${isClosed ? ' dark' : ' ai-outline'}" data-retro="${sprint.id}">${spark(13)}${isClosed ? 'Retrospective' : 'Draft retrospective'}</button>` : ''}
        ${
          isClosed
            ? ''
            : state.project?.access_policy === 2 && !isLead()
              ? '<span class="sprint-note">Your team lead manages sprint changes.</span>'
              : `<button class="button" data-edit-sprint="${sprint.id}">Edit</button>
              <button class="button" data-close-sprint="${sprint.id}">Close sprint</button>
              ${totals.stories ? '' : `<button class="button danger" data-delete-sprint="${sprint.id}">Delete</button>`}`
        }
      </div>
    </article>`;
  };
  const f = state.forecast;
  const curve = f?.average_velocity
    ? `<section class="timer-card replay-card"><div class="timer-head"><p>${icon('casino', 18)}Velocity spread</p><span class="timer-key">${scored.length} sprints</span></div><p class="replay-text">How much this team delivers in a sprint, from its finished ones.</p><div class="bell"><p><span>Slowest (${f.slowest} pts)</span><b>Typical (${f.average_velocity} pts)</b><span>Fastest (${f.fastest} pts)</span></p><svg viewBox="0 0 200 60" aria-hidden="true"><path d="M5 55 C 60 55, 75 8, 100 8 S 140 55, 195 55" /><line x1="100" y1="8" x2="100" y2="55" /></svg><p class="bell-foot">${accuracy === '—' ? '' : `${accuracy}% predictability`}</p></div><button type="button" class="button wide" data-view="analytics">${icon('refresh', 18)}See the analytics</button></section>`
    : '';

  return `${head(
    'Sprint History',
    'Sprint history',
    'Every sprint this team has run: committed against delivered, and the retrospectives kept in memory.',
    `${current.id && !current.closed_at && retroReady(current) ? `<button class="button ai-outline" type="button" data-retro="${html(current.id)}">${spark(16)}Draft retrospective</button>` : ''}<button class="button dark" id="new-sprint">${icon('add', 18)}New sprint</button>`,
    { eyebrow: 'Closed cycles · Sprint performance &amp; knowledge' },
  )}
    <div class="stat-cards titled">${[
      statCard({
        title: 'Completed sprints',
        value: closed.length,
        unit: closed.length === 1 ? 'sprint' : 'sprints',
        chip:
          state.sprints.length > closed.length
            ? `${state.sprints.length - closed.length} still open`
            : '',
        hero: true,
      }),
      statCard({
        title: 'Average velocity',
        value: average,
        unit: 'pts',
        note: 'Delivered per closed sprint',
      }),
      statCard({
        title: 'Delivery accuracy',
        value: accuracy === '—' ? '—' : `${accuracy}%`,
        note: 'Committed vs delivered',
      }),
      statCard({
        title: 'Retrospective actions',
        value: decisions,
        unit: 'kept',
        chip: 'In memory',
        chipTone: 'soft',
        note: 'Read by the planner',
        view: 'memory',
      }),
    ].join('')}</div>
    <div class="split-grid">
      <div class="stack">
        <section class="card"><div class="card-head"><div><h2>${recent.length}-sprint velocity trajectory</h2><p>Committed points against what was delivered</p></div>${recent.length > 1 ? '<p class="legend"><span><i class="done"></i>Delivered</span><span><i class="moving"></i>Committed</span></p>' : ''}</div>${velocityChart(recent)}</section>
        <div class="section-head"><h2>${icon('inventory_2', 22)}Sprint ledgers</h2><p><button class="icon-button" id="prev-year" aria-label="Previous year">${icon('chevron_left', 20)}</button><strong>${state.year}</strong><button class="icon-button" id="next-year" aria-label="Next year">${icon('chevron_right', 20)}</button>${inYear.length} ${inYear.length === 1 ? 'sprint' : 'sprints'}</p></div>
        ${inYear.length ? `<div class="sprint-grid">${inYear.map(row).join('')}</div>` : `<div class="chart-empty">No sprints ran in ${state.year}.</div>`}
      </div>
      <div class="stack">
        ${reviewPanel}
        ${ledgerPanel}
        ${retroPanel() || `<section class="card"><div class="card-head"><div class="card-title"><i class="dot mint"></i><h2>Retrospectives</h2></div></div><p class="muted-note">Open a sprint’s retrospective to see what went well, what to improve and what to do next, drafted from its data. What you tick is kept in work memory.</p></section>`}
        ${curve}
      </div>
    </div>`;
};

/**
 * The team calendar in the apps people already use. With the address in hand,
 * each link subscribes that app to it; before, each asks for the address.
 */
const calendarApps = () => {
  const feed = state.feed;
  const webcal = feed ? feed.replace(/^https?:/, 'webcal:') : '';
  const apps = [
    [
      'G',
      'Google Calendar',
      'Subscribes by address, and refreshes itself',
      feed && `https://calendar.google.com/calendar/render?cid=${encodeURIComponent(webcal)}`,
    ],
    [
      'O',
      'Microsoft Outlook',
      'Outlook on the web, Microsoft 365',
      feed &&
        `https://outlook.live.com/calendar/0/addfromweb?url=${encodeURIComponent(feed)}&name=${encodeURIComponent(state.project?.name || 'Arc')}`,
    ],
    ['A', 'Apple Calendar', 'macOS and iOS, as a webcal subscription', feed && webcal],
  ];
  return `<section class="card">
    <div class="card-head"><h2>Integrated calendar apps</h2></div>
    <ul class="app-links">${apps
      .map(
        ([letter, name, about, link]) =>
          `<li><i class="app-letter" data-letter="${letter}" aria-hidden="true">${letter}</i><div><b>${name}</b><small>${about}</small></div>${
            link
              ? `<a class="pill-button" href="${html(link)}" target="_blank" rel="noopener noreferrer">Add${icon('north_east', 14)}</a>`
              : `<button type="button" class="pill-button" data-feed-app>Set up</button>`
          }</li>`,
      )
      .join('')}</ul>
  </section>`;
};

export const calendar = () => workCalendar() + organizationCalendar();
const workCalendar = () => {
  const cursor = new Date(`${state.month}-01T12:00:00`);
  const year = cursor.getFullYear();
  const monthIndex = cursor.getMonth();
  const monthName = cursor.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  const iso = (day) => `${state.month}-${String(day).padStart(2, '0')}`;

  const daysInMonth = new Date(year, monthIndex + 1, 0).getDate();
  const sprint = activeSprint();
  const today = projectDay();

  const byMember = new Map(state.members.map((member) => [member.id, member]));
  const leaveOn = (date) =>
    state.holidays.filter((leave) => date >= leave.start_date && date <= leave.end_date);
  const who = (leave) =>
    leave.member_id ? byMember.get(leave.member_id)?.name || 'Teammate' : 'Everyone';

  // Month shows the month; sprint overlay the sprint's own weeks, across a
  // month's end if it runs over one; timeline a row per person.
  const mode = state.calendarView === 'sprint' && !sprint.start ? 'month' : state.calendarView;
  const [rangeStart, rangeEnd] =
    mode === 'sprint' ? [sprint.start, lastDay(sprint)] : [iso(1), iso(daysInMonth)];
  const cell = (when) => {
    const date = localDay(when);
    const day = when.getDate();
    if (date < rangeStart || date > rangeEnd)
      return `<div class="cal-cell empty"><span class="cal-day">${day}</span></div>`;
    const weekday = when.getDay();
    const weekend = weekday === 0 || weekday === 6;
    const inSprint = sprint.start && date >= sprint.start && date <= lastDay(sprint);
    const away = leaveOn(date);
    const orgEvents = organizationEventsOn(date);
    const chips = away
      .slice(0, 2)
      .map((leave) => {
        const name = who(leave);
        const label = `${name} — ${leave.reason || 'Leave'}${leave.half_day ? ' (half day)' : ''}`;
        return leave.member_id
          ? `<span class="cal-away" title="${html(label)}">${face(byMember.get(leave.member_id), '', name)}<span><b>${html(name.split(' ')[0])}</b><small>${leave.half_day ? 'Half day' : html(leave.reason || 'Leave')}</small></span></span>`
          : `<span class="cal-away team" title="${html(label)}"><b>${html(leave.reason || 'Team day off')}</b></span>`;
      })
      .join('');
    // One mark a day: a sprint that starts and closes on the same day says so once.
    const ends = lastDay(sprint) === date;
    const endWord = sprint.closed_at ? 'Closed' : 'End';
    const marks =
      sprint.start === date && ends
        ? `<em class="cal-mark" title="${html(sprint.name)} started and ${sprint.closed_at ? 'closed' : 'ends'} this day">1 day</em>`
        : sprint.start === date
          ? `<em class="cal-mark" title="${html(sprint.name)} starts">Start</em>`
          : ends
            ? `<em class="cal-mark" title="${html(sprint.name)} ${sprint.closed_at ? 'closed' : 'ends'}">${endWord}</em>`
            : '';
    const classes = [
      'cal-cell',
      weekend ? 'weekend' : '',
      inSprint ? 'in-sprint' : '',
      date === today ? 'today' : '',
      away.length ? 'has-leave' : '',
      away.some((leave) => !leave.member_id) ? 'team-off' : '',
    ]
      .filter(Boolean)
      .join(' ');
    return `<button class="${classes}" data-book-leave="${date}" title="Book leave on ${date}">
        <span class="sr-only">Book leave on ${date}</span>
        <span class="cal-top"><span class="cal-day">${day}</span>${marks}${date === today ? '<i class="dot mint"></i>' : ''}</span>
        <span class="cal-chips">${chips}${away.length > 2 ? `<span class="cal-away more">+${away.length - 2}</span>` : ''}${orgEvents
          .slice(0, 2)
          .map(
            (event) =>
              `<span class="cal-away team" title="${html(event.title)}"><b>${html(event.title)}</b></span>`,
          )
          .join(
            '',
          )}${orgEvents.length > 2 ? `<span class="cal-away more">+${orgEvents.length - 2} events</span>` : ''}</span>
      </button>`;
  };
  // Whole weeks, Monday to Sunday, around the range.
  const cells = [];
  const first = new Date(`${rangeStart}T12:00:00`);
  first.setDate(first.getDate() - ((first.getDay() + 6) % 7));
  const last = new Date(`${rangeEnd}T12:00:00`);
  last.setDate(last.getDate() + (6 - ((last.getDay() + 6) % 7)));
  for (const when = first; localDay(when) <= localDay(last); when.setDate(when.getDate() + 1)) {
    cells.push(cell(when));
  }

  // A row per person across the month; team days off show in everyone's.
  const monthDays = Array.from({ length: daysInMonth }, (_, n) => iso(n + 1));
  const timelineRow = (label, person, leaveFor) =>
    `<div class="tl-row"><span class="tl-who">${person ? face(person) : '<i class="avatar">All</i>'}<b>${html(label)}</b></span>${monthDays
      .map((date) => {
        const leave = leaveFor(date);
        const weekend = !(new Date(`${date}T12:00:00`).getDay() % 6);
        return `<button class="tl-cell${weekend ? ' weekend' : ''}${sprint.start && date >= sprint.start && date <= lastDay(sprint) ? ' in-sprint' : ''}${leave ? (leave.member_id ? ' pto' : ' team-off') : ''}${leave?.half_day ? ' half' : ''}" data-book-leave="${date}" aria-label="${html(label)}, ${date}${leave ? `: ${html(leave.reason || 'Leave')}` : ''}"${leave ? ` title="${html(leave.reason || 'Leave')}"` : ''}></button>`;
      })
      .join('')}</div>`;
  const timeline = `<div class="cal-scroll"><div class="timeline" data-days="${daysInMonth}"><div class="tl-row tl-head"><span class="tl-who"></span>${monthDays
    .map((date) => {
      const at = new Date(`${date}T12:00:00`);
      return `<span class="tl-day${date === today ? ' today' : ''}${sprint.start && date >= sprint.start && date <= lastDay(sprint) ? ' in-sprint' : ''}"><small>${at.toLocaleDateString(undefined, { weekday: 'narrow' })}</small>${at.getDate()}</span>`;
    })
    .join('')}</div>${state.members
    .map((member) =>
      timelineRow(member.name, member, (date) =>
        state.holidays.find(
          (leave) =>
            (leave.member_id === member.id || !leave.member_id) &&
            date >= leave.start_date &&
            date <= leave.end_date,
        ),
      ),
    )
    .join('')}</div></div>`;

  const upcomingLeave = state.holidays
    .filter((leave) => leave.end_date >= today)
    .sort((a, b) => a.start_date.localeCompare(b.start_date));
  const upcoming = upcomingLeave
    .slice(0, 6)
    .map((leave) => {
      const name = who(leave);
      const span =
        leave.start_date === leave.end_date
          ? `${shortDay(leave.start_date)} • ${leave.half_day ? 'Half day (0.5d)' : 'Full day (1.0d)'}`
          : `${shortDate(leave.start_date)} – ${shortDate(leave.end_date)} • ${workingDaysBetween(leave.start_date, leave.end_date)} ${workingDaysBetween(leave.start_date, leave.end_date) === 1 ? 'day' : 'days'}`;
      const inThisSprint =
        sprint.start && leave.start_date <= sprint.end && leave.end_date >= sprint.start;
      return `<div class="leave-row">
        <div class="leave-who">${leave.member_id ? face(byMember.get(leave.member_id), '', name) : '<i class="avatar">All</i>'}<div><b>${html(name)}</b><small>${html(span)}</small></div>${(leave.source || 'project') === 'project' && (state.project?.access_policy === 2 ? isOrgAdmin() : isLead()) ? `<button class="icon-button" data-remove-leave="${leave.id}" aria-label="Remove ${html(name)}’s leave, ${html(span)}">${icon('close', 18)}</button>` : `<small>${leave.source === 'organization' ? 'Managed by organization' : leave.source === 'availability' ? 'Managed in another workspace' : 'Managed by your lead'}</small>`}</div>
        <p class="leave-foot"><span class="tag ${inThisSprint && !sprint.closed_at ? 'watch' : 'mint'}"><i class="dot"></i>${inThisSprint && !sprint.closed_at ? `In ${html(sprint.name)}: planner counts it` : 'Booked'}</span><span class="reason">${html(leave.reason || 'Leave')}</span></p>
      </div>`;
    })
    .join('');

  // Leave inside the sprint, in hours, against everyone's hours in it.
  const sprintDays = sprint.start ? workingDaysBetween(sprint.start, sprint.end) : 0;
  const perDay = (member) => Number(member.capacityPerDay ?? 8);
  const fullHours = state.members.reduce((sum, member) => sum + perDay(member) * sprintDays, 0);
  let lostHours = 0;
  // A closed sprint has no hours left to lose: leave after it counts toward the next.
  if (sprint.start && !sprint.closed_at) {
    for (const member of state.members) {
      for (
        let day = new Date(`${sprint.start}T00:00:00`);
        localDay(day) <= sprint.end;
        day.setDate(day.getDate() + 1)
      ) {
        if (!(day.getDay() % 6)) continue;
        const date = localDay(day);
        const leave = state.holidays.find(
          (item) =>
            (!item.member_id || item.member_id === member.id) &&
            date >= item.start_date &&
            date <= item.end_date,
        );
        if (leave) lostHours += perDay(member) * (leave.half_day ? 0.5 : 1);
      }
    }
  }
  const netHours = state.summary
    ? Math.round(
        state.summary.members
          .filter((m) => !m.former)
          .reduce((sum, m) => sum + m.available_hours, 0),
      )
    : Math.round(fullHours - lostHours);
  const netShare = fullHours ? Math.round((netHours / fullHours) * 100) : 0;
  const soon = localDay(new Date(Date.now() + 14 * 86400000));
  const soonDays = upcomingLeave
    .filter((leave) => leave.start_date <= soon)
    .reduce(
      (sum, leave) =>
        sum +
        (leave.half_day
          ? 0.5
          : workingDaysBetween(
              leave.start_date < today ? today : leave.start_date,
              leave.end_date > soon ? soon : leave.end_date,
            )),
      0,
    );
  const teamDays = upcomingLeave.filter((leave) => !leave.member_id);
  const left = sprint.end && sprint.end >= today ? workingDaysBetween(today, sprint.end) : 0;

  return `${head(
    'Team Calendar &amp; Leave',
    'Who is away',
    'Leave, sprint boundaries and team days off, in one place. Leave reduces the hours the planner has to work with; click any day to book it.',
    `<button class="button" id="calendar-subscribe">${icon('sync', 18)}Subscribe iCal / Google / Apple</button><button class="button dark" id="add-holiday">${icon('add', 18)}Book leave</button>`,
    {
      eyebrow: `Schedule &amp; capacity${sprint.start ? ` · ${html(sprint.name)} ${sprint.closed_at ? 'closed' : 'running'}` : ''}`,
    },
  )}
  <div class="stat-cards titled">${[
    statCard({
      title: 'Upcoming leave',
      value: soonDays,
      unit: soonDays === 1 ? 'day' : 'days',
      chip: '<i class="dot"></i>Next 14 days',
      note:
        sprint.closed_at || !sprint.start
          ? 'Counted when the next sprint is planned'
          : 'Counted in the plan',
      hero: true,
    }),
    statCard({
      title: 'Leave booked',
      value: upcomingLeave.length,
      unit: upcomingLeave.length === 1 ? 'entry' : 'entries',
      note: `${icon('check_circle', 16)}From today on`,
    }),
    statCard({
      title: 'Public holidays',
      value: teamDays.length,
      unit: teamDays.length === 1 ? 'day' : 'days',
      note: teamDays.length
        ? `${icon('calendar_today', 16)}${html(shortDate(teamDays[0].start_date))}: ${html(teamDays[0].reason || 'Team day off')}`
        : 'None booked',
    }),
    statCard({
      title: 'Net capacity impact',
      value: Math.round(lostHours) ? `−${Math.round(lostHours)}` : '0',
      unit: 'hrs',
      chip: sprint.closed_at ? '' : `${netShare}% available`,
      note: sprint.start && !sprint.closed_at ? `in ${html(sprint.name)}` : 'No sprint running',
    }),
  ].join('')}</div>
  ${
    state.feed
      ? `<section class="card feed-panel"><div class="card-head"><div class="card-title"><i class="tile soft">${icon('calendar_month', 20)}</i><div><h2>Live calendar feed (iCal)</h2><p>Sprints, everyone’s leave and the standup, in Google Calendar, Outlook or Apple Calendar. Add it “from URL”; it keeps itself up to date.</p></div></div><button type="button" class="icon-button" id="feed-close" aria-label="Close">${icon('close', 18)}</button></div><div class="feed-row">${icon('key', 18)}<input id="feed-url" readonly value="${html(state.feed)}" aria-label="Calendar address" /><button type="button" class="button dark" id="feed-copy">${icon('content_copy', 16)}Copy feed URL</button></div><p class="rule-note">${icon('shield', 18)}<span>Anyone with this address can see this calendar, so keep it to yourself. <button type="button" class="link-danger" id="feed-reset">Make a new address</button> and the old one stops working.</span></p></section>`
      : ''
  }
  <div class="split-grid">
    <div class="stack">
      <section class="card calendar-card">
        <div class="card-head">
          <div class="card-title"><h2 class="month-title">${mode === 'sprint' ? html(sprint.name) : html(monthName)}</h2>${sprint.start ? `<span class="tag">Q${Math.floor(((mode === 'sprint' ? Number(sprint.start.slice(5, 7)) : monthIndex + 1) - 1) / 3) + 1} cycle</span>` : ''}</div>
          <div class="month-nav">
            <button class="icon-button" id="prev-month" aria-label="Previous month"${mode === 'sprint' ? ' disabled title="The sprint overlay shows one sprint"' : ''}>${icon('chevron_left', 20)}</button>
            <button class="icon-button" id="next-month" aria-label="Next month"${mode === 'sprint' ? ' disabled title="The sprint overlay shows one sprint"' : ''}>${icon('chevron_right', 20)}</button>
          </div>
          <button class="pill-button" id="this-month">Today</button>
          <div class="segmented small" role="group" aria-label="Calendar view">${[
            ['month', 'Month'],
            ['sprint', 'Sprint overlay'],
            ['timeline', 'Timeline'],
          ]
            .map(
              ([id, label]) =>
                `<button type="button" data-calendar-view="${id}" class="${mode === id ? 'active' : ''}" aria-pressed="${mode === id}"${id === 'sprint' && !sprint.start ? ' disabled' : ''}>${label}</button>`,
            )
            .join('')}</div>
        </div>
        ${sprint.start ? `<div class="sprint-banner"><p>${icon('bolt', 18)}<b>${html(sprint.name)}${sprint.goal ? `: ${html(sprint.goal)}` : ''}</b><span>• ${html(shortDate(sprint.start))} – ${html(shortDate(sprint.end))} • ${sprint.closed_at ? `Closed ${html(shortDate(sprint.closed_at.slice(0, 10)))}` : `${left} working ${left === 1 ? 'day' : 'days'} remaining`}</span></p><p><span class="tag solid">${sprint.commitment} pts committed</span></p></div>` : ''}
        ${
          mode === 'timeline'
            ? timeline
            : `<div class="cal-scroll"><div class="cal-grid">
          ${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((day) => `<b class="cal-head">${day}</b>`).join('')}
          ${cells.join('')}
        </div></div>`
        }
        <p class="cal-legend"><span><i class="swatch sprint"></i>Sprint window</span><span><i class="swatch leave"></i>Personal leave</span><span><i class="swatch team"></i>Team day off</span></p>
      </section>
    </div>
    <div class="stack">
      <section class="card">
        <div class="card-head"><div class="card-title"><h2>Booked team leave</h2><span class="tag mint">${upcomingLeave.length} ${upcomingLeave.length === 1 ? 'entry' : 'entries'}</span></div></div>
        ${upcoming ? `<div class="leave-list">${upcoming}</div>` : '<p class="muted-note">No leave booked. Click a day to add some.</p>'}
        <button type="button" class="button wide" data-book-leave-new>${icon('add_circle', 18)}Book new leave</button>
      </section>
      ${
        sprint.closed_at
          ? `<section class="timer-card capacity-card"><div class="timer-head"><p>Capacity after leave</p><span class="timer-key">${html(sprint.name)} closed</span></div><p class="capacity-title">No sprint is running</p><p class="timer-kicker">Leave booked from now on comes off the next sprint’s hours when it starts.</p></section>`
          : sprint.start
            ? `<section class="timer-card capacity-card"><div class="timer-head"><p>Capacity after leave</p><span class="timer-key">${html(sprint.name)}</span></div><p class="capacity-title">Leave comes off the plan</p><p class="timer-kicker">Booked leave lowers each person’s hours in the sprint before any work is placed.</p><div class="capacity-box"><div><b>${netHours} / ${Math.round(fullHours)} hrs</b><small>Net working hours in ${html(sprint.name)}, ${netShare}% of full capacity</small></div><span class="ring" data-share="${netShare}" aria-hidden="true"><b>${netShare}%</b></span></div>${sprint.closed_at ? '' : `<button type="button" class="button wide" data-view="plan">${icon('tune', 18)}Plan with this capacity</button>`}</section>`
            : ''
      }
      ${calendarApps()}
    </div>
  </div>`;
};

const accessEditor = (member) => {
  if (!isOrgAdmin() || state.project?.access_policy !== 2) return '';
  const project = state.project;
  return `<details class="team-edit" id="access-details-${html(member.id)}"><summary>${icon('lock', 16)}Roles &amp; reporting</summary><form class="team-fields" data-member-access="${html(member.id)}">
    <label class="check"><input id="access-lead-${html(member.id)}" name="lead" type="checkbox" ${member.id === project.owner_id || project.lead_ids?.includes(member.id) ? 'checked' : ''} ${member.id === project.owner_id ? 'disabled' : ''} />Team lead · delivery and planning</label>
    <label class="check"><input id="access-manager-${html(member.id)}" name="manager" type="checkbox" ${project.manager_ids?.includes(member.id) ? 'checked' : ''} />Manager · assigned direct reports</label>
    <label class="field wide"><span>Reports to</span><select id="access-reports-${html(member.id)}" name="reports_to"><option value="">No manager assigned</option>${state.members
      .filter((person) => person.id !== member.id && project.manager_ids?.includes(person.id))
      .map(
        (person) =>
          `<option value="${html(person.id)}" ${project.reporting_lines?.[member.id] === person.id ? 'selected' : ''}>${html(person.name)}</option>`,
      )
      .join('')}</select></label>
    <p class="muted-note">Every teammate remains a member. Delivery leadership does not grant access to private people reviews.</p><button class="button dark small" type="submit">Save access</button></form>
    ${project.organization_id ? `<label class="check"><input type="checkbox" data-org-admin="${html(member.id)}" ${state.access?.org_admin_ids?.includes(member.id) ? 'checked' : ''} ${member.id === project.owner_id ? 'disabled' : ''} />Organization admin · access and holiday policies</label>` : ''}</details>`;
};

const peopleFeedStatus = (key) => {
  const feed = state.peopleFeeds[key];
  if (feed.error)
    return `<p class="muted-note" role="alert">${html(feed.error)}${feed.loaded ? ' Showing the last loaded page.' : ''} <button type="button" class="button small" data-people-page="${key}" data-page="${feed.page}">Retry</button></p>`;
  return feed.loading || !feed.loaded
    ? '<p class="muted-note" role="status">Loading records…</p>'
    : '';
};

const peoplePager = (key) => {
  const feed = state.peopleFeeds[key];
  if (!feed.total && !feed.page) return '';
  return `<div class="people-inbox-actions"><button type="button" class="button small" data-people-page="${key}" data-page="${feed.page - 1}"${!feed.page || feed.loading ? ' disabled' : ''}>Previous</button><span class="muted-note">Page ${feed.page + 1} · ${feed.total} records</span><button type="button" class="button small" data-people-page="${key}" data-page="${feed.page + 1}"${(feed.page + 1) * PEOPLE_PAGE >= feed.total || feed.loading ? ' disabled' : ''}>Next</button></div>`;
};

const peopleInbox = () => {
  if (state.project?.access_policy !== 2) return '';
  const requests = state.leaveRequests.filter((request) => request.status === 'pending');
  const settled = state.leaveRequests
    .filter((request) => request.status !== 'pending')
    .map(
      (request) =>
        `<p class="muted-note">${html(state.members.find((member) => member.id === request.member_id)?.name || 'Teammate')} · ${html(request.start_date)} · ${html(request.status)} ${request.status === 'approved' && request.member_id === state.user?.id ? `<button class="link-quiet" data-cancel-leave="${html(request.id)}">Cancel approved leave</button>` : ''}</p>`,
    )
    .join('');
  return `<section class="card people-inbox"><div class="card-head"><div><h2>People &amp; follow-through</h2><p>Private requests and recognition, with clear ownership.</p></div></div>
    <div class="people-inbox-grid"><div><h3>Leave requests</h3>${peopleFeedStatus('leaveRequests')}${requests.length ? requests.map((request) => `<div class="people-inbox-row"><div><b>${html(state.members.find((member) => member.id === request.member_id)?.name || 'Teammate')}</b><p>${html(request.start_date)}–${html(request.end_date)}${request.half_day ? ' · Half day' : ''}</p><small>${html(request.reason)}</small></div><div class="people-inbox-actions">${request.member_id === state.user?.id ? `<span class="tag">Awaiting manager</span><button class="button small" data-cancel-leave="${html(request.id)}">Cancel request</button>` : `<button class="button dark small" data-leave-decision="approve" data-request="${html(request.id)}">Approve</button><button class="button small" data-leave-decision="decline" data-request="${html(request.id)}">Decline</button>`}</div></div>`).join('') : state.peopleFeeds.leaveRequests.loaded && !state.peopleFeeds.leaveRequests.error ? '<p class="muted-note">No pending requests on this page.</p>' : ''}${peoplePager('leaveRequests')}</div>
    <div><h3>Recognition</h3>${peopleFeedStatus('recognitions')}${
      state.recognitions.length
        ? state.recognitions
            .map(
              (item) =>
                `<div class="people-inbox-row"><div><b>${html(state.members.find((member) => member.id === item.member_id)?.name || 'Teammate')} · ${html(item.kind)}</b><p>${html(item.message)}</p><small>From ${html(state.members.find((member) => member.id === item.author_id)?.name || 'A team lead')} · ${item.shared ? 'Shared with the team' : 'Private to sender and recipient'}</small></div>${!item.shared && item.member_id === state.user?.id ? `<button class="button small" data-share-recognition="${html(item.id)}">Share with team</button>` : ''}</div>`,
            )
            .join('')
        : state.peopleFeeds.recognitions.loaded && !state.peopleFeeds.recognitions.error
          ? '<p class="muted-note">Meaningful appreciation appears here. Recipients choose whether to share it.</p>'
          : ''
    }${peoplePager('recognitions')}</div></div>${settled}${
      isOrgAdmin() && state.access?.organization_owner_id === state.user?.id
        ? `<details class="team-edit" id="organization-transfer"><summary>Organization ownership</summary><label>Hand the organization to<select id="organization-transfer-to">${state.members
            .filter((member) => member.id !== state.user.id)
            .map((member) => `<option value="${html(member.id)}">${html(member.name)}</option>`)
            .join(
              '',
            )}</select></label><label>Confirm your password<input type="password" id="organization-transfer-password" autocomplete="current-password" /></label><p class="muted-note">Separate from project ownership. You remain an admin; people-management relationships do not change.</p><button class="button" id="transfer-organization" ${state.members.length < 2 ? 'disabled' : ''}>Transfer organization</button></details>`
        : ''
    }</section>`;
};

export const team = () => {
  const today = projectDay();
  const sprint = activeSprint();
  const away = (member) => {
    const days = state.holidays
      .filter((leave) => leave.member_id === member.id && leave.end_date >= today)
      .map((leave) =>
        leave.start_date === leave.end_date
          ? shortDate(leave.start_date)
          : `${shortDate(leave.start_date)}–${shortDate(leave.end_date)}`,
      );
    return days.length ? `Away ${days.slice(0, 2).join(', ')}` : 'No leave booked';
  };
  const committedBy = (member) =>
    state.issues
      .filter((issue) => issue.assignee === member.id)
      .reduce((sum, issue) => sum + Number(issue.points || 0), 0);
  const committed = state.issues.reduce((sum, issue) => sum + Number(issue.points || 0), 0);
  const stats = state.members.map((member) => memberStats(member));
  const over = stats.filter((member) => member.utilization > 100).length;
  const worked = stats.reduce((sum, member) => sum + member.hours, 0);
  const available = stats.reduce((sum, member) => sum + member.available, 0);
  const utilization = available ? Math.round((worked / available) * 100) : 0;
  const SHADES = ['var(--accent)', 'var(--accent-2)', 'var(--mint-2)', 'var(--mint)'];
  const ceiling = Math.max(sprint.commitment || 0, committed, 1);

  const rows = state.members
    .map((member, index) => {
      const m = memberStats(member);
      const mine = committedBy(member);
      const story =
        state.issues.find(
          (issue) => issue.assignee === member.id && issue.status === 'in_progress',
        ) || state.issues.find((issue) => issue.assignee === member.id && issue.status === 'todo');
      const pr = story?.pullRequests?.[0];
      const use = m.utilization;
      const [tone, word] =
        use > 100
          ? ['risk', 'Over capacity']
          : use >= 85
            ? ['full', 'At capacity']
            : ['', 'Healthy'];
      return `<article class="card team-row" data-member="${member.id}">
        <div class="standup-who">${face(member, 'large')}<div><p><strong>${html(member.name)}</strong>${
          state.project?.access_policy !== 2 && isOwner() && member.id !== state.project.owner_id
            ? `<select class="role-select" data-role-member="${member.id}" aria-label="Role for ${html(member.name)}"><option value="member"${member.role === 'Lead' ? '' : ' selected'}>Member</option><option value="lead"${member.role === 'Lead' ? ' selected' : ''}>Lead</option></select>`
            : `<span class="tag mint">${html(member.role)}</span>`
        }</p><small>${[member.title, member.skills].filter(Boolean).map(html).join(' • ') || 'No title or skills yet'}</small></div><p class="points-cap"><b>${mine}</b><small>points committed</small></p></div>
        <div class="current-work">${
          story
            ? `${pr ? `<p>${icon('call_merge', 16)}<code>${html(pr.title || `PR #${pr.number}`)}</code><span class="tag">PR #${pr.number}</span></p>` : ''}<p>${icon(story.status === 'in_progress' ? 'sync' : 'schedule', 16)}<b>${story.number ? `${html(state.project?.key || '')}-${story.number}: ` : ''}${html(story.title)}</b></p>`
            : `<p>${icon('check_circle', 16)}<b>Nothing in hand</b><span class="tag">Free for work</span></p>`
        }</div>
        ${sprint.closed_at ? '' : `<div class="capacity-load"><p><span>Capacity load</span><b class="${tone}">${use}% (${word})</b></p><span class="bar${use > 100 ? ' over' : ''}"><i data-width="${Math.min(100, use)}%"></i></span></div>`}
        ${m.meetings || m.focus ? `<p class="muted-note">${m.meetings}h meetings · ${m.focus}h protected focus · deducted after leave, without overlap</p>` : ''}
        <div class="team-foot"><span>${icon('calendar_today', 16)}${Math.round(m.hours)}h of ${Math.round(m.available)}h · ${html(away(member))}</span>${
          isOwner() && member.id !== state.project.owner_id
            ? `<button class="link-danger" data-remove-member="${member.id}">Remove</button>`
            : ''
        }</div>
        ${accessEditor(member)}
        ${isLead() && member.id !== state.user?.id && state.project?.access_policy === 2 ? `<button class="button small" type="button" data-appreciate="${html(member.id)}">${icon('handshake', 16)}Appreciate</button>` : ''}
        ${
          isLead() || member.id === state.user?.id
            ? `<details class="team-edit" id="team-edit-${member.id}"><summary>${icon('tune', 16)}Hours, skills and GitHub</summary>
          <div class="team-fields">
            <label class="field"><span>Hours a day</span><input type="number" min="1" max="24" step="0.5" value="${member.capacityPerDay ?? 8}" data-field="capacity_hours_per_day" id="team-capacity-hours-per-day-${member.id}" /></label>
            ${isLead() || member.id === state.user?.id ? `<label class="field wide"><span>Title</span><input type="text" value="${html(member.title || '')}" placeholder="Engineering Lead" maxlength="60" data-field="title" id="team-title-${member.id}" /></label>` : ''}
            <label class="field wide"><span>Skills the planner matches on</span><input type="text" value="${html(member.skills || '')}" placeholder="React, Postgres, CI" data-field="skills" id="team-skills-${member.id}" /></label>
            <label class="field"><span>GitHub username</span><input type="text" value="${html(member.githubLogin || '')}" placeholder="gracehopper" data-field="github_login" id="team-github-login-${member.id}" /></label>
            <button class="button dark small" data-save-member="${member.id}">Save</button>
          </div>
        </details>`
            : ''
        }
      </article>`;
    })
    .join('');

  // Two weeks of working days from today: each person's hours, or their leave.
  const sprintLastDay = lastDay(sprint);
  const days = [];
  for (let day = new Date(`${today}T00:00:00`); days.length < 10; day.setDate(day.getDate() + 1)) {
    if (day.getDay() % 6) days.push(localDay(day));
  }
  const matrix = state.members
    .map((member, index) => {
      const cells = days
        .map((date) => {
          const leave = state.holidays.find(
            (item) =>
              (!item.member_id || item.member_id === member.id) &&
              date >= item.start_date &&
              date <= item.end_date,
          );
          const inSprint = sprint.start && date <= sprintLastDay;
          return `<td class="${inSprint ? 'now' : 'next'}"><span class="hours${leave ? (leave.member_id ? ' pto' : ' holiday') : ''}" title="${html(leave ? leave.reason || 'Leave' : 'Working')}">${leave ? (leave.half_day ? 'Half' : leave.member_id ? 'Leave' : 'Off') : `${member.capacityPerDay ?? 8}h`}</span></td>`;
        })
        .join('');
      const leaveDays = days.filter((date) =>
        state.holidays.some(
          (item) =>
            (!item.member_id || item.member_id === member.id) &&
            date >= item.start_date &&
            date <= item.end_date,
        ),
      ).length;
      return `<tr><th scope="row"><span class="matrix-who">${face(member)}<span><b>${html(member.name)}</b><small class="${leaveDays * 2 > days.length ? 'risk' : ''}">${days.length - leaveDays} of ${days.length} days free</small></span></span></th>${cells}</tr>`;
    })
    .join('');
  const sprintCols = days.filter((date) => sprint.start && date <= sprintLastDay).length;
  const completed = allStories().filter((issue) => issue.status === 'done');
  const skillMap = new Map();
  for (const member of state.members) {
    for (const raw of (member.skills || '').split(/[,;/]/)) {
      const skill = raw.trim();
      if (!skill) continue;
      const key = skill.toLowerCase();
      const evidence = completed.filter(
        (issue) =>
          issue.assignee === member.id &&
          `${issue.title} ${issue.description || ''}`.toLowerCase().includes(key),
      );
      if (!skillMap.has(key)) skillMap.set(key, { skill, owners: [] });
      skillMap.get(key).owners.push({ member, evidence });
    }
  }
  const skillRows = [...skillMap.values()]
    .sort((a, b) => a.skill.localeCompare(b.skill))
    .map(
      ({ skill, owners }) => `<div class="skill-row">
        <p><b>${html(skill)}</b>${owners.length === 1 ? '<span class="tag watch">Single-owner risk</span>' : `<span class="tag mint">${owners.length} people</span>`}</p>
        <div>${owners
          .map(
            ({ member, evidence }) =>
              `<span class="skill-owner">${face(member)}<span><b>${html(member.name)}</b><small>${evidence.length ? `${evidence.length} visible completed ${evidence.length === 1 ? 'story' : 'stories'} with matching evidence` : 'Declared skill · no matching completed story currently visible'}</small></span></span>`,
          )
          .join('')}</div>
      </div>`,
    )
    .join('');
  const missingProfiles = state.members.filter((member) => !(member.skills || '').trim());
  const skillMatrix = `<section class="card skill-matrix">
    <div class="card-head"><div><h2>Team skill matrix</h2><p>Declared capability kept separate from evidence in completed work. Evidence is descriptive, not a performance score.</p></div><span class="tag">${skillMap.size} recorded ${skillMap.size === 1 ? 'skill' : 'skills'}</span></div>
    ${missingProfiles.length ? `<p class="owner-gap"><b>Missing profiles:</b> ${missingProfiles.map((member) => html(member.name)).join(', ')}. Add skills before relying on automated owner matching.</p>` : ''}
    ${skillRows || '<p class="chart-empty">No skills recorded yet. Add each teammate’s skills from their profile below.</p>'}
  </section>`;
  const growthPaths = [...skillMap.values()]
    .filter((entry) => entry.owners.length === 1)
    .map((entry) => {
      const owner = entry.owners[0].member;
      const candidate = state.members
        .filter((member) => member.id !== owner.id)
        .map((member) => {
          const related = completed.filter(
            (issue) =>
              issue.assignee === member.id &&
              `${issue.title} ${issue.description || ''} ${(issue.labels || []).join(' ')}`
                .toLowerCase()
                .includes(entry.skill.toLowerCase()),
          );
          const load = memberStats(member).utilization;
          return { member, related, load };
        })
        .filter((candidate) => candidate.related.length && candidate.load < 100)
        .sort((a, b) => b.related.length - a.related.length || a.load - b.load)[0];
      return { skill: entry.skill, owner, candidate };
    })
    .slice(0, 6);
  const growthPanel = `<section class="card skill-growth">
    <div class="card-head"><div><h2>Skill-growth planning</h2><p>Reduce single-owner risk with evidence-backed pairing</p></div><span class="tag ${growthPaths.length ? 'watch' : 'mint'}">${growthPaths.length} ${growthPaths.length === 1 ? 'skill path' : 'skill paths'}</span></div>
    ${
      growthPaths.length
        ? `<div class="growth-paths">${growthPaths
            .map(
              ({ skill, owner, candidate }) =>
                `<article><header><span class="tag">${html(skill)}</span><small>Single-owner knowledge</small></header><div class="growth-owner"><span>${face(owner)}<b>${html(owner.name)}</b><small>Current recorded owner</small></span><i>→</i>${candidate ? `<span>${face(candidate.member)}<b>${html(candidate.member.name)}</b><small>Pairing candidate · ${candidate.related.length} related completed ${candidate.related.length === 1 ? 'story' : 'stories'} · ${candidate.load}% load</small></span>` : '<span class="growth-unknown"><b>No one to pair yet</b><small>Arc suggests a teammate once they have related finished work and room in their week.</small></span>'}</div><p>${candidate ? `Pair ${html(candidate.member.name)} with ${html(owner.name)} on the next ${html(skill)} story; keep the experienced owner accountable while the second owner gains visible delivery evidence.` : `Record adjacent skills or complete a paired ${html(skill)} story before relying on automated succession.`}</p></article>`,
            )
            .join('')}</div>`
        : '<div class="prediction-clear">' +
          icon('verified', 22) +
          (skillMap.size
            ? '<div><b>No single-owner skill risk detected.</b><p>Every recorded skill currently has more than one owner.</p></div></div>'
            : '<div><b>Nothing to check yet.</b><p>Add skills to teammates’ profiles and single-owner risks show here.</p></div></div>')
    }
    <footer>Growth suggestions use declared skills, visible completed work and current capacity. They are development opportunities—not performance rankings or automatic assignments.</footer>
  </section>`;
  const sustainabilityHistory = state.history?.sustainability || [];
  const sustainabilityRows = state.members.map((member) => {
    const past = sustainabilityHistory.filter((row) => row.member_id === member.id);
    const repeatedOverload = past.filter((row) => row.utilization_percent > 100).length;
    const mine = state.issues.filter(
      (issue) => issue.assignee === member.id && issue.status !== 'done',
    );
    const workstreams = new Set(
      mine.map((issue) => (issue.labels?.[0] || issue.type || 'story').toLowerCase()),
    ).size;
    const maintenance = mine
      .filter((issue) => ['bug', 'task'].includes(issue.type))
      .reduce((sum, issue) => sum + Number(issue.points || 0), 0);
    const points = mine.reduce((sum, issue) => sum + Number(issue.points || 0), 0);
    const maintenanceShare = points ? Math.round((maintenance / points) * 100) : 0;
    const signals = [];
    if (repeatedOverload >= 2) signals.push(`${repeatedOverload} sprints above recorded capacity`);
    if (mine.length >= 5 && workstreams >= 4)
      signals.push(`${workstreams} workstreams across ${mine.length} open stories`);
    if (maintenance >= 5 && maintenanceShare >= 60)
      signals.push(`${maintenanceShare}% of open points are bugs or maintenance`);
    return { member, repeatedOverload, workstreams, maintenanceShare, signals };
  });
  const pressured = sustainabilityRows.filter((row) => row.signals.length);
  const sustainabilityPanel = `<section class="card sustainability">
    <div class="card-head"><div><h2>Workload sustainability</h2><p>Repeated pressure and allocation shape—not an employee score</p></div><span class="tag ${pressured.length ? 'watch' : 'mint'}">${pressured.length ? `${pressured.length} allocation ${pressured.length === 1 ? 'review' : 'reviews'}` : 'No pattern flagged'}</span></div>
    ${
      pressured.length
        ? `<div class="sustainability-list">${pressured
            .map(
              ({ member, signals }) =>
                `<article><div>${face(member)}<span><b>${html(member.name)}</b><small>${signals.map(html).join(' · ')}</small></span></div><p>Consider reducing parallel work, rotating maintenance ownership or rebalancing before adding scope.</p></article>`,
            )
            .join(
              '',
            )}</div><button type="button" class="button ai-outline" data-rebalance>${spark(12)}Preview a healthier allocation</button>`
        : `<div class="prediction-clear">${icon('verified', 22)}<div><b>No repeated sustainability pattern detected.</b><p>Arc will distinguish a single busy sprint from repeated pressure as delivery history grows.</p></div></div>`
    }
    <footer>Uses visible sprint hours, assigned work types and workstream count. It does not infer burnout, mood, effort or individual performance.</footer>
  </section>`;

  const waiting = pendingInvites();
  // Leads only, because only a lead can read or cancel them -- and only when
  // somebody is actually waiting.
  const invited =
    isLead() && waiting.length
      ? `<section class="card">
      <div class="card-head"><div><h2>${waiting.length} pending ${waiting.length === 1 ? 'invitation' : 'invitations'}</h2><p>Nobody counts toward capacity until they accept.</p></div></div>
      <div class="invite-list">${waiting
        .map(
          (invite) => `<div class="invite-row">
        <i class="avatar">${initials(invite.email)}</i>
        <div class="invite-who"><strong>${html(invite.email)}</strong><small>Invitation expires ${html(dayLabel(invite.expires_at))}</small></div>
        <button class="button small" type="button" data-copy-invite="${html(invite.acceptance_path || `/invitations/${invite.id}/accept`)}">${icon('content_copy', 16)}Copy link</button>
        <button class="button small danger" type="button" data-cancel-invite="${invite.id}" data-email="${html(invite.email)}">Cancel</button>
      </div>`,
        )
        .join('')}</div>
    </section>`
      : '';
  return `${head(
    'Members &amp; Capacity Planning',
    'People and capacity',
    'Sprint workload, each person’s hours and skills, and who is away. Hours and skills are what the planner assigns against.',
    `<button class="button" id="book-leave-team">${icon('event_busy', 18)}Book leave</button>${isLead() ? `<button class="button" id="invite-team">${icon('person_add', 18)}Invite member</button>${sprint.closed_at ? '' : `<button class="button dark" type="button" data-rebalance>${icon('auto_awesome', 18)}Auto-balance workload (AI)</button>`}` : ''}`,
    {
      eyebrow: `${state.sprints.length ? `${html(sprint.name)}${sprint.closed_at ? ' (closed)' : ' cadence'} · ` : ''}${state.members.length} ${state.members.length === 1 ? 'person' : 'people'}`,
    },
  )}
    ${peopleInbox()}
    ${isOrgAdmin() && state.project?.access_policy !== 2 ? '<section class="card"><h2>Separate delivery from people management</h2><p>Enable scoped roles, then explicitly assign managers and reporting relationships. Existing leads will no longer have automatic access to private reviews.</p><button class="button dark" id="enable-scoped-access">Enable scoped access</button></section>' : ''}
    <div class="stat-cards">${[
      statCard({
        title: 'Team capacity utilization',
        value: `${utilization}%`,
        chip: sprint.closed_at
          ? `${html(sprint.name)} (closed)`
          : utilization <= 90
            ? 'Healthy band'
            : 'Stretched',
        note: `${Math.round(worked)}h of ${Math.round(available)}h worked`,
        hero: true,
      }),
      statCard({
        title: 'Committed points',
        value: committed,
        unit: 'pts',
        note: `${sprint.commitment || 0} pts committed to ${html(sprint.name || 'the sprint')}`,
        view: 'work',
      }),
      statCard({
        title: 'Active squad size',
        value: state.members.length,
        unit: state.members.length === 1 ? 'person' : 'people',
        note: (() => {
          const onLeave = state.members.filter(
            (member) => away(member) !== 'No leave booked',
          ).length;
          return `<i class="dot mint"></i>${onLeave ? `${onLeave} with leave booked` : 'No leave booked'}`;
        })(),
      }),
      statCard({
        title: 'Burnout risk',
        value: over ? 'High' : 'Low',
        unit: `(${over}/${state.members.length} flagged)`,
        note: `${icon('check_circle', 16)}${over ? 'Someone is over their hours' : 'Nobody over their hours'}`,
      }),
    ].join('')}</div>
    <section class="card">
      <div class="card-head"><div><h2>Sprint allocation density</h2><p>Committed story points per person, against the sprint’s commitment</p></div>${sprint.closed_at ? `<span class="tag">${html(sprint.name)} (closed)</span>` : ''}${sprint.commitment ? `<p class="target">${icon('speed', 18)}Commitment: <b>${sprint.commitment} pts</b></p>` : ''}</div>
      <div class="segments tall">${state.members.map((member, index) => `<i data-width="${(committedBy(member) / ceiling) * 100}%" data-background="${SHADES[index % SHADES.length]}" title="${html(member.name)}: ${committedBy(member)} pts"></i>`).join('')}</div>
      <p class="scale"><span>0 pts</span><span>${Math.round(ceiling / 2)} pts</span><span>${ceiling} pts</span></p>
      <p class="segment-key">${state.members.map((member, index) => `<span><i data-background="${SHADES[index % SHADES.length]}"></i>${html(member.name)} (${committedBy(member)} pts)</span>`).join('')}${sprint.commitment > committed && !sprint.closed_at ? `<span class="quiet"><i></i>Room left (${sprint.commitment - committed} pts)</span>` : ''}</p>
    </section>
    ${sustainabilityPanel}
    ${skillMatrix}
    ${growthPanel}
    <div class="section-head"><h2>Active squad roster</h2><span class="tag mint">${state.members.length} ${state.members.length === 1 ? 'person' : 'people'}</span><p>${html(sprint.name || '')} individual point load</p></div>
    ${rows ? `<div class="team-list">${rows}</div>` : '<div class="chart-empty">Invite teammates to plan against their capacity.</div>'}
    ${invited}
    <section class="card">
      <div class="card-head"><div><h2>Upcoming leave &amp; availability matrix</h2><p>The next two working weeks, with leave taken out</p></div><p class="legend"><span><i class="done"></i>Working</span><span><i class="risk"></i>Leave</span><span><i class="todo"></i>Team day off</span></p></div>
      <div class="table-scroll" tabindex="0" role="region" aria-label="Team availability by day"><table class="matrix">
        <thead><tr><th scope="col">Person</th>${sprintCols ? `<th colspan="${sprintCols}" class="now">${html(sprint.name)} (${sprint.closed_at ? 'closed' : 'current'})</th>` : ''}${days.length - sprintCols ? `<th colspan="${days.length - sprintCols}" class="next">Lookahead</th>` : ''}</tr><tr><th></th>${days.map((date) => `<th class="${sprint.start && date <= sprint.end ? 'now' : 'next'}">${new Date(`${date}T00:00:00`).toLocaleDateString(undefined, { weekday: 'narrow' })}<small>${Number(date.slice(8))}</small></th>`).join('')}</tr></thead>
        <tbody>${matrix}</tbody>
      </table></div>
    </section>`;
};

/** One integration: what it does, whether it is on, and how to turn it on or off. */
const integrationRow = (glyph, name, on, onLabel, about, controls) =>
  `<div class="integration"><div class="integration-head"><i class="tile">${icon(glyph, 20)}</i><div><p class="integration-name"><b>${name}</b>${on ? `<span class="tag mint"><i class="dot"></i>${onLabel}</span>` : '<span class="tag">Not connected</span>'}</p><p class="muted-note">${about}</p></div></div><div class="integration-controls">${controls}</div></div>`;

/**
 * The project's settings and its connections to Slack, GitHub and Sentry, for
 * its leads; and everyone's own account and sign-in.
 */
export const settings = () => {
  const lead = isLead();
  const on = state.integrations || {};
  const live = [
    on.slack_connected && 'Slack',
    on.github_connected && 'GitHub',
    on.sentry_connected && 'Sentry',
    on.slack_command_connected && '/standup',
  ].filter(Boolean);
  const current = state.project?.timezone || 'UTC';
  // The saved zone is always offered. Browsers spell some zones the old way
  // ("Asia/Calcutta"), and a saved "Asia/Kolkata" missing from the list left
  // nothing selected -- so saving any other setting moved the team to UTC.
  const zones = [
    ...new Set([current, 'UTC', ...(Intl.supportedValuesOf?.('timeZone') || [])]),
  ].sort();
  const ai = state.ai;
  const usesModel = usesAI();
  const modelConfigured = Boolean(ai?.configured);
  const cards = `<div class="stat-cards titled all">${[
    statCard({
      title: 'Workspace security',
      value: state.user?.two_factor ? '2FA on' : '2FA off',
      chip: state.user?.two_factor ? `${icon('verified_user', 14)}Two-step sign-in` : '',
      note: state.user?.two_factor ? 'Codes asked at sign-in' : 'Turn it on under Two-step sign-in',
      hero: true,
    }),
    statCard({
      title: 'AI mode',
      value: usesModel ? 'AI' : 'Rules',
      chip: '',
      note: state.aiError
        ? 'Mode could not be verified'
        : usesModel
          ? 'AI features are enabled for this project'
          : 'AI is off; workspace rules are active',
      small: true,
    }),
    statCard({
      title: 'Active integrations',
      value: live.length,
      unit: 'live',
      note: live.length ? live.join(' · ') : 'Slack, GitHub, Sentry',
    }),
    statCard({
      title: 'AI requests',
      value: ai ? ai.limit : 30,
      unit: `/ ${ai?.window_seconds === 60 || !ai ? 'min' : `${ai.window_seconds}s`}`,
      chip: ai ? `${ai.used} used` : '',
      chipTone: 'soft',
      note: 'Per person, each minute',
    }),
  ].join('')}</div>`;

  const defaults = lead
    ? `<section class="card" id="settings-general">
      <div class="card-head"><div class="card-title"><i class="tile soft">${icon('tune', 20)}</i><div><h2>Team &amp; project defaults</h2><p>When “today” is, and when the standup and reminders go out.</p></div></div></div>
      <form id="project-settings" class="settings-form">
        <label>Primary timezone<select id="project-timezone">${zones
          .map((zone) => `<option${zone === current ? ' selected' : ''}>${html(zone)}</option>`)
          .join(
            '',
          )}</select><small>The date in this timezone is “today” for the standup, the burndown and reviews.</small></label>
        <label>Post standup to Slack at<input type="time" id="standup-time" value="${html(state.project?.standup_post_time || '')}" /><small>Weekdays, in the timezone above. Empty turns it off.</small></label>
        <label>Remind about journals at<input type="time" id="reminder-time" value="${html(state.project?.journal_reminder_time || '')}" /><small>To whoever has written nothing that day and is not away.</small></label>
        <div class="settings-save"><button class="button dark" type="submit">Save settings</button></div>
      </form>
    </section>
    <section class="card" id="settings-integrations">
      <div class="card-head"><div class="card-title"><i class="tile soft">${icon('hub', 20)}</i><div><h2>Integrations &amp; webhooks</h2><p>Slack, GitHub and Sentry, into the standup, the board and the backlog.</p></div></div></div>
      <div class="integrations">
        ${integrationRow(
          'forum',
          'Slack standup',
          on.slack_connected,
          'Connected',
          'Posts the standup to a channel each morning.',
          on.slack_connected
            ? '<button class="button" id="slack-post" type="button">Post today’s standup now</button><button class="link-danger" id="slack-disconnect" type="button">Disconnect</button>'
            : on.slack_oauth_available
              ? '<button class="button" id="slack-oauth" type="button">Add to Slack</button>'
              : '<input type="url" id="slack-webhook" aria-label="Slack webhook" placeholder="https://hooks.slack.com/services/…" /><button class="button" id="slack-connect" type="button">Connect Slack</button>',
        )}
        ${integrationRow(
          'call_merge',
          'GitHub repository',
          on.github_connected,
          'Webhook verified',
          `A merged pull request naming a story (${html(state.project?.key || 'ATL')}-12) marks it done; new issues and unlinked merges arrive in triage.`,
          (on.github_connected
            ? '<button class="link-danger" id="github-disconnect" type="button">Disconnect</button>'
            : on.github_oauth_available
              ? state.githubPick
                ? `<select id="github-pick" aria-label="Repository to connect">${state.githubPick.repositories.map((repo) => `<option value="${html(repo.full_name)}">${html(repo.full_name)}${repo.private ? ' (private)' : ''}</option>`).join('')}</select><button class="button dark" id="github-pick-connect" type="button">Connect repository</button><button class="link-quiet" id="github-pick-cancel" type="button">Cancel</button>`
                : '<button class="button" id="github-oauth" type="button">Connect GitHub</button>'
              : '<button class="button" id="github-connect" type="button">Connect GitHub</button>') +
            (state.githubSetup
              ? `<div class="github-setup"><p><b>Add this webhook to your repository</b>, for pull request and issue events. The secret is shown once.</p><code>${html(apiUrl(state.githubSetup.webhook_path))}</code><code>${html(state.githubSetup.secret)}</code><p class="muted-note">A merged pull request naming a story (${html(state.project?.key || 'ATL')}-12, in its title, body or branch) marks that story done. Unlinked merges wait for review in triage.</p><button class="button" id="github-done" type="button">Done</button></div>`
              : ''),
        )}
        ${integrationRow(
          'bug_report',
          'Sentry error triage',
          on.sentry_connected,
          'Client secret verified',
          'New production errors arrive in the backlog’s triage list, drafted as stories.',
          on.sentry_connected
            ? `<code class="webhook-address">${html(apiUrl(`/integrations/sentry/${state.project.id}`))}</code><button class="link-danger" id="sentry-disconnect" type="button">Disconnect</button>`
            : '<input type="password" id="sentry-secret" autocomplete="off" aria-label="Sentry client secret" placeholder="Sentry client secret" /><button class="button" id="sentry-connect" type="button">Connect Sentry</button>',
        )}
        ${integrationRow(
          'terminal',
          'Slack /standup command',
          on.slack_command_connected,
          'On',
          'People answer the standup in Slack and it lands in their journal.',
          on.slack_command_connected
            ? `<code class="webhook-address">${html(location.origin)}/integrations/slack/${html(state.project.id)}/command</code><button class="link-danger" id="slack-command-disconnect" type="button">Disconnect</button>`
            : '<input type="password" id="slack-signing-secret" autocomplete="off" aria-label="Slack signing secret" placeholder="Slack signing secret" /><button class="button" id="slack-command-connect" type="button">Turn on /standup</button>',
        )}
      </div>
    </section>`
    : `<section class="card"><div class="card-head"><div class="card-title"><i class="tile soft">${icon('lock', 20)}</i><div><h2>Project settings</h2><p>The project’s leads set its timezone, standup and integrations.</p></div></div></div></section>`;

  const ownerTools =
    isOwner() && state.members.length > 1
      ? `<div class="danger-row"><label>Hand the project to<select id="transfer-to">${state.members
          .filter((member) => member.id !== state.project.owner_id)
          .map((member) => `<option value="${member.id}">${html(member.name)}</option>`)
          .join(
            '',
          )}</select></label><label>Confirm your password<input type="password" id="transfer-project-password" autocomplete="current-password" /></label><button class="button" id="transfer-project" type="button">Transfer ownership</button></div>`
      : '';

  const self = me();
  const profile = self
    ? `<section class="card profile-card">
      <div class="card-head"><div class="card-title"><i class="tile soft">${icon('badge', 20)}</i><h2>Your profile</h2></div></div>
      <div class="profile-row">${face(self, 'large')}<div><b>${html(self.name)}</b><small>${html(self.title || 'No title yet')}</small></div></div>
      <div class="profile-actions"><label class="button small">${icon('upload_file', 16)}${self.avatar ? 'Change photo' : 'Add a photo'}<input type="file" id="avatar-file" accept="image/png,image/jpeg,image/webp" class="sr-only" ${state.profileRequest ? 'disabled' : ''} /></label>${self.avatar ? `<button class="button small" id="avatar-remove" type="button" ${state.profileRequest ? 'disabled' : ''}>Remove</button>` : ''}</div>
      <small>PNG, JPEG or WebP · up to 5 MB. Cropped to a square.</small>
      <p id="profile-save-status" role="status">${state.profileRequest ? 'Saving profile…' : html(state.profileError)}</p>
      <label class="profile-title-label" for="title-text">Your title</label><form id="title-form" class="memory-ask-form"><input id="title-text" maxlength="60" value="${html(self.title)}" placeholder="Engineering Lead" /><button class="button" type="submit" ${state.profileRequest ? 'disabled' : ''}>Save</button></form>
    </section>`
    : '';
  const choice = (on, title, about, chosen) => {
    const unavailable = on && !modelConfigured;
    return `<button type="button" class="choice${chosen ? ' chosen' : ''}"${lead && !chosen && !unavailable ? ` data-use-model="${on}"` : ''}${lead && !unavailable ? '' : ' disabled'} aria-pressed="${chosen}"><i class="radio"></i><span><b>${title}</b><span>${about}</span></span></button>`;
  };
  const side = `${profile}<section class="card">
      <div class="card-head"><div class="card-title"><i class="tile soft">${icon('smart_toy', 20)}</i><h2>AI mode</h2></div>${usesModel ? '<span class="tag mint">AI on</span>' : '<span class="tag">Rules only</span>'}</div>
      ${choice(true, 'AI mode', 'AI-assisted summaries, reviews, estimates and plans.', usesModel)}
      ${choice(false, 'Rules mode', 'Use workspace facts and deterministic rules.', !usesModel)}
      <p class="muted-note">AI mode can send the selected project context needed for a request to the approved provider. Rules mode sends nothing to an AI provider.</p>
      <div class="inset-row"><i class="tile plain">${icon('cached', 20)}</i><div><b>Narration &amp; review cache</b><small>An unchanged sprint or review is never written twice</small></div><span class="tag mint">On</span></div>
    </section>
    <section class="card" id="settings-security">
      <div class="card-head"><div class="card-title"><i class="tile soft">${icon('shield', 20)}</i><h2>Two-step sign-in</h2></div>${state.user?.two_factor ? '<span class="tag mint">Enforced</span>' : '<span class="tag">Off</span>'}</div>
      <p class="muted-note">${state.user?.two_factor ? 'Signing in asks for a code from your authenticator app. Recovery codes sign you in if the phone is lost.' : 'Turn it on and signing in also asks for a code from an app on your phone.'}</p>
      <div class="inset-row"><div><b>${state.user?.two_factor ? 'Codes and recovery' : 'Set up with an authenticator app'}</b><small>In your account, with email and data settings</small></div><button class="button small" type="button" id="open-account">${state.user?.two_factor ? 'Manage' : 'Turn on'}</button></div>
    </section>
    <section class="card" id="settings-sessions">
      <div class="card-head"><div class="card-title"><i class="tile soft">${icon('devices', 20)}</i><h2>Active sessions</h2></div><button type="button" class="button small" id="sessions-retry"${state.sessionsLoading ? ' disabled' : ''}>${state.sessionsError ? 'Retry sessions' : 'Refresh sessions'}</button></div>
      ${state.sessionsError ? `<p class="muted-note" role="alert">${html(state.sessionsError)}${state.sessions ? ' Showing the last loaded list; it may be out of date.' : ' Your signed-in devices could not be checked.'}</p>` : ''}
      ${state.sessionsLoading ? '<p class="muted-note" role="status">Loading active sessions…</p>' : ''}
      ${
        state.sessions
          ? state.sessions
              .map(
                (session) =>
                  `<div class="inset-row"><i class="tile plain">${icon(/iPhone|Android/.test(session.device) ? 'phone_iphone' : 'laptop_mac', 20)}</i><div><b>${html(session.device)}</b><small>Signed in ${html(new Date(session.created_at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }))}${session.current ? ' · Current session' : ''}</small></div>${session.current ? '<span class="tag mint">Now</span>' : `<button type="button" class="link-danger" data-end-session="${session.id}">Revoke</button>`}</div>`,
              )
              .join('')
          : state.sessionsError
            ? ''
            : '<div class="skeleton line" aria-hidden="true"></div>'
      }
      ${state.sessions?.length === 0 && !state.sessionsError && !state.sessionsLoading ? '<p class="muted-note">No active device records were returned. You can still sign out everywhere from your account menu.</p>' : ''}
      <button class="button wide" type="button" id="end-other-sessions"${state.sessions?.some((session) => !session.current) ? '' : ' disabled'}>${icon('power_settings_new', 18)}Sign out all other devices</button>
    </section>
    <section class="card danger-card">
      <div class="card-head"><div class="card-title"><i class="danger-icon">${icon('warning', 20)}</i><h2>Danger zone</h2></div></div>
      <p class="muted-note">Deleting your account erases your journal, goals, reviews and leave. A project you own with other people in it has to be handed over first.</p>
      ${ownerTools}
      <button class="button danger" type="button" id="open-delete-account">Delete my account</button>
    </section>`;

  return `${head(
    'Settings &amp; Integrations',
    'Settings',
    'The project’s timezone and rituals, its connections to Slack, GitHub and Sentry, and your own sign-in.',
    '',
    { eyebrow: 'Configuration &amp; platform · Project admin' },
  )}
  ${cards}
  <div class="split-grid">
    <div class="stack">
      ${lead ? `<div class="segmented" role="group" aria-label="Sections"><button type="button" class="active" data-scroll="settings-general">General &amp; team</button><button type="button" data-scroll="settings-integrations">Integrations &amp; webhooks</button><button type="button" data-scroll="settings-security">Security &amp; sessions</button></div>` : ''}
      ${defaults}
    </div>
    <div class="stack">${side}</div>
  </div>`;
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
    : [
        { id: 'todo', name: 'To do', status: 'todo', limit: 5 },
        { id: 'in_progress', name: 'In progress', status: 'in_progress', limit: 4 },
        { id: 'review', name: 'In review', status: 'in_progress', limit: 3 },
        { id: 'blocked', name: 'Blocked', status: 'in_progress', limit: null },
        { id: 'done', name: 'Done', status: 'done', limit: null },
      ];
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
    <div class="panel-head"><div><h2>Board columns</h2><p>Each column is one of to do, in progress or done, which is what the standup, the burndown and the planner read. A limit prevents moving more active stories into a full column.</p></div></div>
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
  `<span class="epic-chip" data-hue="${(state.epics.indexOf(epic) * 67) % 360}">${html(epic.name)}</span>`;

const storyClosed = (issue) =>
  Boolean(
    issue.splitInto?.length ||
    state.sprints.find((sprint) => sprint.id === issue.sprintId)?.closed_at,
  );
export const closedSplitSource = (issue) => storyClosed(issue) || issue.status === 'done';

const issueCard = (issue) => {
  const owner = state.members.find((member) => member.id === issue.assignee);
  const waiting = (issue.blockedBy || [])
    .map((id) => state.issues.find((item) => item.id === id))
    .filter((blocker) => blocker && blocker.status !== 'done');
  // The key a pull request names, so the board and GitHub talk about the same
  // story. Stories made before numbering have none, and show their type.
  const key = issue.number ? `${state.project?.key || ''}-${issue.number}` : '';
  const epic = state.epics.find((item) => item.id === issue.epicId);
  const pr = issue.pullRequests?.[0];
  const checks = issue.checklist || [];
  const ticked = checks.filter((item) => item.done).length;
  const done = issue.status === 'done';
  return `<article class="issue-card${waiting.length ? ' blocked' : ''}${issue.risk ? ' at-risk' : ''}${done ? ' done' : ''}" draggable="${!storyClosed(issue)}" data-issue="${issue.id}" tabindex="-1" role="group" aria-label="Story: ${html(issue.title)}" title="Open ${html(issue.title)}">
    <div class="issue-type"><span class="issue-key">${html(key || issue.type || 'story')}</span><span class="issue-points">${done ? icon('check', 14) : ''}${issue.points} pts</span></div>
    <h3><button type="button" class="issue-title-open" aria-label="Open ${html(issue.title)}">${html(issue.title)}</button></h3>
    ${epic || issue.labels?.length ? `<div class="issue-tags">${epic ? epicChip(epic) : ''}${(issue.labels || []).map((label) => `<span class="label-chip">${html(label)}</span>`).join('')}</div>` : ''}
    ${waiting.length ? `<p class="blocked-flag" title="${html(waiting.map((b) => b.title).join(', '))}">${icon('warning', 16)}<span>Waiting on ${html(waiting[0].title)}${waiting.length > 1 ? ` +${waiting.length - 1}` : ''}</span></p>` : ''}
    ${issue.risk ? `<p class="risk-flag" title="${html(issue.risk)}">${icon('schedule', 16)}<span>Running long</span></p>` : ''}
    ${pr ? `<p class="issue-pull ${html(pr.state)}" title="Pull request #${pr.number}, ${html(pr.state)}">${icon('commit', 16)}<span class="pr-title">${html(pr.title || 'Pull request')}</span><b>PR #${pr.number}</b>${issue.pullRequests.length > 1 ? `<small>+${issue.pullRequests.length - 1}</small>` : ''}</p>` : ''}
    ${checks.length ? `<div class="issue-checks${ticked === checks.length ? ' complete' : ''}" title="Checklist"><p>${icon('check_circle', 15)}<span>Tasks (${ticked}/${checks.length})</span><b>${Math.round((ticked / checks.length) * 100)}%</b></p><span class="bar"><i data-width="${Math.round((ticked / checks.length) * 100)}%"></i></span></div>` : ''}
    <div class="issue-foot">
      ${
        owner
          ? `${face(owner)}<small>${html(owner.name.split(' ')[0])}${owner.name.split(' ')[1] ? ` ${html(owner.name.split(' ')[1][0])}.` : ''}</small>`
          : '<i class="avatar none" title="Unassigned">–</i><small class="muted">Unassigned</small>'
      }
      ${issue.type && issue.type !== 'story' ? `<span class="issue-tag ${html(issue.type)}">${html(issue.type)}</span>` : ''}
      ${issue.commentCount ? `<span class="issue-comments" title="${issue.commentCount} ${issue.commentCount === 1 ? 'comment' : 'comments'}">${icon('comment', 14)}${issue.commentCount}</span>` : ''}
      ${storyClosed(issue) ? '' : `<button type="button" class="issue-move" data-move-story="${issue.id}" aria-label="Move ${html(issue.title)} to another column">${icon('sync_alt', 16)}<span>Move</span></button>`}
      <span class="issue-open">${icon('north_east', 16)}</span>
    </div>
  </article>`;
};

const PRIORITY = { high: ['High', 'risk'], medium: ['Medium', 'soft'], low: ['Low', 'quiet'] };
/** A story's priority, as a small tinted chip. */
export const priorityChip = (priority = 'medium') => {
  const [label, tone] = PRIORITY[priority] || PRIORITY.medium;
  return `<span class="tag priority ${tone}">${label}</span>`;
};

const BOARD_DOTS = { todo: 'todo', in_progress: 'moving', done: 'done' };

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
  const sum = (list) => list.reduce((total, issue) => total + Number(issue.points || 0), 0);
  const committed = sum(inSprint);
  const done = sum(inSprint.filter((issue) => issue.status === 'done'));
  const moving = inSprint.filter((issue) => issue.status === 'in_progress');
  const stuck = inSprint.filter(
    (issue) =>
      issue.status !== 'done' &&
      (issue.blockedBy || []).some(
        (id) => state.issues.find((other) => other.id === id)?.status !== 'done',
      ),
  );
  const meaningful = (text) =>
    (
      String(text)
        .toLowerCase()
        .match(/[a-z0-9]{4,}/g) || []
    ).filter(
      (word) =>
        !['story', 'build', 'create', 'update', 'support', 'before', 'after'].includes(word),
    );
  const dependentCounts = new Map();
  for (const issue of inSprint)
    for (const blocker of issue.blockedBy || [])
      dependentCounts.set(blocker, (dependentCounts.get(blocker) || 0) + 1);
  const dependencyProposals = inSprint
    .filter(
      (issue) =>
        issue.status !== 'done' &&
        !(issue.blockedBy || []).length &&
        /\b(requires?|depends? on|waits? (?:for|on)|blocked by|after)\b/i.test(
          `${issue.title} ${issue.description || ''}`,
        ),
    )
    .map((issue) => {
      const text = `${issue.title} ${issue.description || ''}`.toLowerCase();
      const candidates = allStories()
        .filter((candidate) => candidate.id !== issue.id && candidate.status !== 'done')
        .map((candidate) => {
          const terms = meaningful(candidate.title);
          const matched = terms.filter((word) => text.includes(word));
          return { candidate, matched };
        })
        .filter((row) => row.matched.length)
        .sort(
          (a, b) =>
            b.matched.length - a.matched.length ||
            b.matched.join('').length - a.matched.join('').length,
        );
      return candidates[0] ? { issue, ...candidates[0] } : null;
    })
    .filter(Boolean)
    .slice(0, 5);
  const dependencyIntelligence = dependencyProposals.length
    ? `<section class="card dependency-intelligence"><div class="card-head"><div><h2>Dependency intelligence</h2><p>Likely missing links from explicit story language</p></div><span class="tag watch">${dependencyProposals.length} ${dependencyProposals.length === 1 ? 'link' : 'links'} to review</span></div><div class="dependency-proposals">${dependencyProposals
        .map(
          ({ issue, candidate, matched }) =>
            `<article><div><span class="tag">PROPOSED ONLY</span><h3>${html(issue.title)}</h3><p>May depend on <b>${html(candidate.title)}</b></p><small>Evidence: story language matches “${matched.map(html).join(', ')}” · linking it would put ${1 + (dependentCounts.get(candidate.id) || 0)} ${1 + (dependentCounts.get(candidate.id) || 0) === 1 ? 'story' : 'stories'} downstream</small></div><button type="button" class="button small" data-open-issue="${issue.id}">Review dependency</button></article>`,
        )
        .join(
          '',
        )}</div><footer>Arc proposes the strongest text match only. A person must open the story, verify the relationship and save the dependency; the graph is never changed automatically.</footer></section>`
    : '';
  const coverage = sprint.commitment ? Math.round((committed / sprint.commitment) * 100) : 0;
  const today = projectDay();
  const left = sprint.end && sprint.end >= today ? workingDaysBetween(today, sprint.end) : 0;

  const shown = boardColumns();
  const columns = shown
    .map((column, index) => {
      const cards = visible.filter((issue) => columnOf(issue).id === column.id);
      const points = sum(cards);
      // Against everything in it, not what the filters leave showing.
      const held = inSprint.filter((issue) => columnOf(issue).id === column.id).length;
      const over = column.limit && held > column.limit;
      // A column called Blocked is where stuck work goes, so it reads as a warning.
      const stuckColumn = column.id === 'blocked' || /^blocked$/i.test(column.name);
      // Red only while something is actually stuck in it.
      return `<section class="board-column ${stuckColumn ? (cards.length ? 'stuck' : 'stuck-empty') : BOARD_DOTS[column.status] || ''}${over ? ' over-limit' : ''}" data-column="${html(column.id)}">
      <div class="board-column-head"><h2><i class="dot"></i>${html(column.name)}<b class="count">${cards.length}</b>${stuckColumn && cards.length ? '<em class="attention">Attention</em>' : ''}</h2><span${over ? ` title="Over its limit of ${column.limit}"` : ''}>${column.limit && !sprint.closed_at ? `<abbr title="Work-in-progress limit">WIP</abbr> ${column.limit}` : `${points} pts`}</span></div>
      <div class="board-drop" data-drop="${html(column.id)}">
        ${cards.map(issueCard).join('') || (sprint.closed_at ? '<p class="empty-column quiet">Nothing here</p>' : '<p class="empty-column">Drop work here</p>')}
      </div>
      ${index === 0 && state.sprints.length && !sprint.closed_at ? `<button type="button" class="new-story-inline" data-new-story>${icon('add', 18)}New story</button>` : ''}
    </section>`;
    })
    .join('');

  const people = state.members
    .map((member, index) => ({
      member,
      index,
      points: sum(inSprint.filter((issue) => issue.assignee === member.id)),
    }))
    .filter((row) => row.points);
  const total = Math.max(
    1,
    people.reduce((all, row) => all + row.points, 0),
  );
  const SHADES = ['var(--accent)', 'var(--accent-2)', 'var(--mint-2)', 'var(--mint)'];
  const metric = (glyph, tone, label, value, unit) =>
    `<div class="metric"><i class="metric-icon ${tone}">${icon(glyph, 20)}</i><div><span>${label}</span><p><b>${value}</b><small>${unit}</small></p></div></div>`;
  const pick = (id, label, glyph, options, current) =>
    `<label class="filter-pill">${icon(glyph, 18)}<span class="sr-only">${label}</span><select id="${id}" aria-label="${label}">${options
      .map(
        ([value, name]) =>
          `<option value="${html(value)}"${current === value ? ' selected' : ''}>${html(name)}</option>`,
      )
      .join('')}</select></label>`;

  const filters = `${
    state.epics.length
      ? pick(
          'issue-epic',
          'Epic',
          'category',
          [
            ['all', 'Epic: All'],
            ['none', 'No epic'],
            ...state.epics.map((epic) => [epic.id, epic.name]),
          ],
          state.issueEpic,
        )
      : ''
  }${pick(
    'issue-assignee',
    'Assignee',
    'groups',
    [
      ['all', 'Assignee'],
      ['none', 'Unassigned'],
      ...state.members.map((member) => [member.id, member.name]),
    ],
    state.issueAssignee,
  )}`;

  return `${head(
    'Sprint Board',
    'Sprint work',
    !state.sprints.length
      ? 'Create a sprint, then add the work it commits to.'
      : sprint.closed_at
        ? `${html(sprint.name)} • Closed ${html(shortDate(sprint.closed_at.slice(0, 10)))} • No sprint is running. Create the next one to keep planning.`
        : `${html(sprint.name)} • ${sprint.end ? `Ends in ${left} ${left === 1 ? 'day' : 'days'} (${html(shortDate(sprint.end))})` : 'No end date'} • ${committed} total points`,
    `${filters}${sprint.closed_at ? `<button class="button dark" id="new-sprint">${icon('add', 18)}New sprint</button>` : `${state.sprints.length ? `<button class="button ai-outline" id="rebalance" type="button" title="Put owned, unfinished work back in the pot and share it out around current leave">${icon('autorenew', 18)}Auto-rebalance (AI)</button>` : ''}${state.sprints.length && (state.project?.access_policy !== 2 || isLead()) ? `<button class="button" type="button" data-close-sprint="${sprint.id}">${icon('archive', 18)}Close sprint</button>` : ''}<button class="button dark" id="new-issue">${icon('add', 18)}Add story</button>`}`,
    {
      tag: sprint.closed_at ? 'Closed · Read-only' : state.sprints.length ? html(sprint.name) : '',
    },
  )}
    <div class="board-summary">
      <div class="card metrics">
        ${metric('dataset', 'soft', 'Total work', committed, 'pts')}
        ${metric('task_alt', 'deep', 'Completed', done, `pts (${committed ? Math.round((done / committed) * 100) : 0}%)`)}
        ${metric('trending_up', 'mid', 'In flight', sum(moving), `pts (${moving.length} ${moving.length === 1 ? 'story' : 'stories'})`)}
        ${metric('error', stuck.length ? 'risk' : 'soft', 'Blocked', sum(stuck), `pts (${stuck.length} ${stuck.length === 1 ? 'story' : 'stories'})`)}
      </div>
      <div class="card allocation">
        <div class="allocation-head"><p>${icon('speed', 20)}<b>Team capacity allocation</b></p><span class="tag ${coverage > 100 ? 'risk' : 'mint'}">${coverage > 100 ? `Over by ${committed - sprint.commitment} pts` : `${committed} / ${sprint.commitment} pts scoped`}</span></div>
        <div class="segments">${people.map((row, index) => `<i data-width="${(row.points / total) * 100}%" data-background="${SHADES[index % SHADES.length]}" title="${html(row.member.name)}: ${row.points} pts"></i>`).join('')}</div>
        <p class="segment-key">${people.map((row, index) => `<span><i data-background="${SHADES[index % SHADES.length]}"></i>${html(row.member.name.split(' ')[0])} (${row.points} pts)</span>`).join('') || '<span>Nobody has work on their name yet.</span>'}</p>
      </div>
    </div>
    ${dependencyIntelligence}
    <div class="board-tools">
      <div class="board-lens" role="group" aria-label="Work scope"><button type="button" id="board-lens-all" data-board-lens="all" aria-pressed="${state.issueAssignee === 'all'}">Team work</button><button type="button" id="board-lens-me" data-board-lens="me" aria-pressed="${state.issueAssignee === state.user?.id}">${icon('person', 16)}My work</button></div>
      <label class="search-pill">${icon('search', 18)}<input id="issue-search" value="${html(state.issueQuery)}" placeholder="Find work by title or description…" aria-label="Find work" /></label>
      ${
        labels.length
          ? `<label class="filter-pill">${icon('sell', 18)}<span class="sr-only">Label</span><select id="issue-label" aria-label="Label"><option value="all">Label: Any</option>${labels
              .map(
                (label) =>
                  `<option${state.issueLabel === label ? ' selected' : ''}>${html(label)}</option>`,
              )
              .join('')}</select></label>`
          : ''
      }
      ${state.issueQuery || state.issueEpic !== 'all' || state.issueLabel !== 'all' || state.issueAssignee !== 'all' ? '<button class="board-reset" type="button" data-clear-filters>Reset filters</button>' : ''}
      <span class="tools-count" role="status">${visible.length} of ${inSprint.length} ${inSprint.length === 1 ? 'story' : 'stories'}</span>
      ${isLead() && !state.columnsDraft && !sprint.closed_at ? `<button type="button" class="button small" id="edit-columns">${icon('view_kanban', 16)}Edit columns</button>` : ''}
    </div>
    ${columnEditor()}
    <div class="board" data-columns="${shown.length}">${columns}</div>
    ${boardBanner()}
    ${issuePanel()}`;
};

/** The sprint's written read, as a banner under the board, until closed. */
const boardBanner = () => {
  const narrative = state.narrative;
  if (!narrative || state.bannerClosed || activeSprint().closed_at) return '';
  return `<section class="intel-banner"><i class="tile">${icon('psychology', 24)}</i><div><p class="intel-title"><b>Scrum Master brief</b><span class="tag">${html(narrative.headline)}</span></p><p>${html(narrative.narrative)}</p></div><button type="button" class="button" data-view="overview" data-then-scroll=".sprint-commander, .panel.insight">Review recommendations</button><button type="button" class="intel-close" id="banner-close" aria-label="Close">${icon('close', 20)}</button></section>`;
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
// A retrospective looks back, so it opens on the sprint's last day or once closed.
const retroReady = (sprint) =>
  Boolean(sprint.closed_at || (sprint.end && sprint.end <= projectDay()));

const retroPanel = () => {
  const retro = state.retro;
  if (!retro) return '';
  const sprint = state.sprints.find((item) => item.id === retro.sprintId);
  if (retro.error) {
    return `<section class="card panel retro ai"><div class="card-head"><div class="card-title"><i class="dot mint"></i><h2>${html(sprint?.name || '')} retrospective</h2></div><button type="button" class="icon-button" id="retro-close" aria-label="Close">${icon('close', 18)}</button></div><div class="business-notice" role="alert"><p>${html(retro.error)}</p><button type="button" class="button small" data-retro="${html(retro.sprintId)}">Retry retrospective</button></div></section>`;
  }
  if (retro.loading || !retro.data) {
    return `<section class="card panel retro ai"><div class="card-head"><div class="card-title"><i class="dot mint"></i><h2>${html(sprint?.name || '')} retrospective</h2></div></div><div class="ask-turn ai thinking"><span></span><span></span><span></span></div></section>`;
  }
  const { data } = retro;
  const byModel = data.generated_by !== 'rules';
  const group = (name, label, glyph, items, kind) =>
    items.length
      ? `<div class="retro-group ${name}"><h3>${icon(glyph, 18)}${label}</h3><ul>${items
          .map((item, index) => {
            const key = `${name}:${index}`;
            const checked = Array.isArray(retro.selectedItems)
              ? retro.selectedItems.includes(key)
              : true;
            return `<li><label class="check"><input type="checkbox" data-retro-item="${key}" data-kind="${kind}"${checked ? ' checked' : ''} /> ${html(item)}</label></li>`;
          })
          .join('')}</ul></div>`
      : '';
  return `<section class="card panel retro${byModel ? ' ai' : ''}">
    <div class="card-head"><div class="card-title"><i class="dot mint"></i><h2>${html(sprint?.name || '')} retrospective</h2></div>${byModel ? `<span class="tag mint" title="${html(data.generated_by)}">${spark(12)}AI</span>` : ''}<button type="button" class="icon-button" id="retro-close" aria-label="Close">${icon('close', 18)}</button></div>
    <div class="retro-facts-box"><p class="brief-kicker">${byModel ? 'Synthesis' : 'From the sprint’s data'}</p><ul class="retro-facts">${data.facts.map((fact) => `<li>${html(fact)}</li>`).join('')}</ul></div>
    ${retro.saveError ? `<p class="business-notice" role="alert">${html(retro.saveError)} Your selections are still here; retry when ready.</p>` : ''}
    <div class="retro-groups">
      ${group('went_well', 'What went well', 'thumb_up', data.went_well, 'event')}
      ${group('to_improve', 'What to improve', 'priority_high', data.to_improve, 'event')}
      ${group('actions', 'Next time', 'flag', data.actions, 'decision')}
    </div>
    ${
      data.went_well.length + data.to_improve.length + data.actions.length
        ? `<div class="brief-actions"><button class="button dark wide" id="retro-save">${icon('psychology', 18)}${retro.saveError ? 'Retry save to work memory' : 'Save the ticked ones to work memory'}</button></div><p class="muted-note">Next steps are kept as decisions, which the planner reads.</p>`
        : ''
    }
  </section>`;
};

/** Smaller stories proposed to replace a big one, for a person to accept. */
const splitPanel = (issue) => {
  const split = state.split;
  if (!split || split.issueId !== issue.id) return '';
  const body = split.loading
    ? '<div class="ask-turn ai thinking"><span></span><span></span><span></span></div>'
    : split.error
      ? `<div class="business-notice" role="alert"><p>${html(split.error)}</p></div><div class="split-actions"><button type="button" class="button dark" id="split-retry">Retry split proposal</button><button type="button" class="button" id="split-cancel">Close review</button></div>`
      : split.parts.length
        ? `<ol class="split-parts">${split.parts
            .map(
              (part, index) =>
                `<li><label>Story ${index + 1}<input data-split-part="${index}" data-split-field="title" maxlength="200" value="${html(part.title)}" required ${split.request ? 'disabled' : ''} /></label><label>Points<input type="number" min="0" max="100" step="1" data-split-part="${index}" data-split-field="story_points" value="${part.story_points}" ${split.request ? 'disabled' : ''} /></label><label class="split-description">Description<textarea rows="3" maxlength="4000" data-split-part="${index}" data-split-field="description" ${split.request ? 'disabled' : ''}>${html(part.description || '')}</textarea></label>${part.acceptance?.length ? `<small>Acceptance criteria: ${part.acceptance.map(html).join(' · ')}</small>` : ''}</li>`,
            )
            .join('')}</ol>
        <p class="muted-note">New stories start in To do and inherit the owner, priority, epic, labels, blockers and checklist. When replaced, the original keeps its comments, links and time history; stories waiting on it will wait on the replacements.</p>
        <p class="review-device-note" role="status">${split.blocked ? 'Another tab is confirming this split. Close this review and check its saved result before making a different change.' : split.persistent ? 'Review saved on this device. Cleared on sign-out.' : 'Review is held in this tab; device storage is unavailable.'}</p>
        ${split.conflict ? `<section class="story-conflict-note" role="status"><b>The original story changed.</b><p>Your edited split is preserved. Review the latest source before deciding whether these replacement stories still fit.</p>${split.conflictVerified ? `<details><summary>Latest source story</summary><p>${html(issue.title)}</p><p>${html(issue.description || 'No description')}</p><small>${issue.points} points · ${html(issue.status)}</small></details>${!closedSplitSource(issue) ? '<button type="button" class="button small" id="split-use-latest">Keep my split on this version</button>' : '<p>This source is finished or archived. The split cannot be applied here.</p>'}` : '<p>Close and continue this review to reload the current source.</p>'}</section>` : ''}
        ${split.request ? '<p class="story-conflict-note" role="alert">The saved result could not be confirmed. Retry this exact split safely—already saved stories will not be duplicated.</p>' : ''}
        <label class="check"><input type="checkbox" id="split-keep" ${split.keepOriginal ? 'checked' : ''} ${split.request ? 'disabled' : ''} /> Keep the original story as well</label>
        <div class="split-actions"><button class="button dark" id="split-apply" ${split.applying || split.blocked || (split.conflict && !split.request) ? 'disabled' : ''}>${split.applying ? 'Applying…' : split.request ? 'Check saved result / retry' : `Apply ${split.parts.length} stories`}</button><button class="button" id="split-cancel" ${split.applying ? 'disabled' : ''}>Close review</button></div>`
        : `<p class="muted-note">${html(split.note)}</p><div class="split-actions"><button class="button" id="split-cancel">Close</button></div>`;
  return `<section class="split ai"><p class="eyebrow">${spark()}Review replacement stories</p><p class="muted-note">For <b>${html(issue.title)}</b>. ${split.request ? 'Confirm the saved result before making another split.' : 'Nothing changes until you apply.'}</p>${body}</section>`;
};

/** What the team has said on a story, and a place to say more. */
const discussion = (issue) => {
  const thread = state.comments?.issueId === issue.id ? state.comments.items : null;
  const said =
    thread === null
      ? state.comments?.error
        ? ''
        : '<p class="muted-note" role="status">Reading the discussion…</p>'
      : thread.length
        ? `<ol class="comment-list">${thread
            .map(
              (comment) => `<li class="comment">
        ${face(
          state.members.find((member) => member.id === comment.author_id),
          '',
          comment.author_name,
        )}
        <div>
          <p class="comment-meta"><strong>${html(comment.author_name)}</strong><time datetime="${html(comment.created_at)}">${html(moment(comment.created_at))}</time>${
            comment.author_id === state.user?.id
              ? `<button class="link-danger" data-delete-comment="${comment.id}"${state.deletingComments.has(comment.id) ? ' disabled' : ''}>${state.deletingComments.has(comment.id) ? 'Deleting…' : 'Delete'}</button>`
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
      : recap.error
        ? `<div class="thread-summary" role="alert"><p>${html(recap.error)}</p><button type="button" class="button small" id="catch-up">Retry summary</button></div>`
        : `<div class="thread-summary${recap.data.generated_by === 'rules' ? '' : ' ai'}"><p>${html(recap.data.summary)}</p>${
            recap.data.decisions.length
              ? `<p class="field-label">Decided</p><ul>${recap.data.decisions.map((line) => `<li>${html(line)}</li>`).join('')}</ul>`
              : ''
          }</div>`
    : '';
  return `<section class="discussion" aria-label="Discussion">
    <div class="discussion-head"><span class="field-label">Discussion</span><div><button type="button" class="link" id="discussion-retry"${state.comments?.loading ? ' disabled' : ''}>${state.comments?.error ? 'Retry discussion' : 'Refresh'}</button>${
      thread && thread.length >= 3 && !recap
        ? `<button type="button" class="ai-inline" id="catch-up">${spark(12)}Catch me up</button>`
        : ''
    }</div></div>
    ${summary}
    ${state.comments?.error ? `<p class="muted-note" role="status">${html(state.comments.error)} ${thread === null ? 'Your draft is kept.' : 'Showing the last loaded discussion. Your draft is kept.'}</p>` : ''}
    ${said}
    ${state.comments?.hasMore ? `<button type="button" class="link" id="discussion-older"${state.comments.loadingOlder ? ' disabled' : ''}>${state.comments.loadingOlder ? 'Loading more comments…' : 'Load more comments'}</button>` : ''}
    ${state.comments?.olderError ? `<p class="muted-note" role="alert">${html(state.comments.olderError)} <button type="button" class="link" id="discussion-older-retry">Retry</button></p>` : ''}
    <label>Add a comment<textarea id="comment-text" rows="3" maxlength="4000" aria-describedby="comment-device-status" placeholder="Ask, decide, explain… @name tells them" aria-autocomplete="list"${picks.length ? ' aria-controls="mention-list"' : ''}>${html(state.commentDraft)}</textarea></label>
    <p class="comment-device-status" id="comment-device-status" role="status">${state.commentRecovery ? (state.commentRecovery.persistent ? 'Draft saved · syncs while connected · expires after 7 days' : 'Draft held in this tab · device storage unavailable') : 'Mention a teammate to bring them into the conversation.'}</p>
    ${state.commentRecovery?.draft.pending && !state.commentBusy ? `<section class="comment-pending" role="status"><b>The previous send wasn’t confirmed.</b><p>You can refresh the discussion or safely retry the same operation; Arc will not create a duplicate.</p><details><summary>Comment sent for confirmation</summary><pre>${html(state.commentRecovery.draft.pending.text)}</pre></details></section>` : ''}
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
    <div class="comment-actions"><button class="button" id="post-comment"${thread === null || state.commentBusy || state.comments?.loading || state.comments?.error ? ' disabled' : ''}>${state.commentBusy ? 'Sending…' : 'Post comment'}</button><button type="button" class="link" id="comment-discard"${!state.commentRecovery ? ' hidden' : ''}${state.commentBusy ? ' disabled' : ''}>Discard draft</button><small>⌘↵ to post</small></div>
  </section>`;
};

/** What the story needs done, ticked off as it happens. Saved as each box is ticked. */
const checklist = (issue) => {
  const items = issue.checklist || [];
  const ticked = items.filter((item) => item.done).length;
  const mutation = state.checklistMutation?.issueId === issue.id ? state.checklistMutation : null;
  return `<section class="checklist" aria-label="Checklist">
    <p class="field-label">Checklist${items.length ? ` <small>${ticked} of ${items.length} done</small>` : ''}</p>
    ${mutation?.loading ? '<p class="muted-note" role="status">Saving checklist…</p>' : ''}
    ${mutation?.error ? `<div class="business-notice"${mutation.refreshed ? ' role="status"' : ' role="alert"'}><p>${html(mutation.refreshError || mutation.error)}</p>${mutation.conflict && !mutation.refreshed ? '<button type="button" class="button small" id="checklist-refresh">Refresh story</button>' : mutation.refreshed ? '<button type="button" class="button small" id="checklist-dismiss">Dismiss</button>' : '<button type="button" class="button small" id="checklist-retry">Retry checklist save</button><button type="button" class="link" id="checklist-dismiss">Dismiss</button>'}</div>` : ''}
    ${items.length ? `<div class="planning-meter" aria-hidden="true"><i data-width="${Math.round((ticked / items.length) * 100)}%"></i></div>` : ''}
    <ul class="checklist-items">${items
      .map(
        (item) => `<li${item.done ? ' class="done"' : ''}>
        <label class="check"><input type="checkbox" data-check-item="${item.id}"${item.done ? ' checked' : ''}${mutation ? ' disabled' : ''} /> <span>${html(item.text)}</span></label>
        <button type="button" class="link-danger" data-check-remove="${item.id}" aria-label="Remove ${html(item.text)}"${mutation ? ' disabled' : ''}>✕</button>
      </li>`,
      )
      .join('')}</ul>
    ${items.length < 30 ? `<input class="checklist-new" data-check-new placeholder="Add an item, then Enter" maxlength="200" aria-label="New checklist item"${mutation ? ' disabled' : ''} />` : ''}
  </section>`;
};

export const issuePanel = () => {
  const all = allStories();
  const issue = all.find((item) => item.id === state.openIssue);
  if (!issue) return '';
  const closed = storyClosed(issue);
  const reviewingSplit = state.split?.issueId === issue.id;
  const blockerMutation =
    state.blockerMutation?.issueId === issue.id ? state.blockerMutation : null;
  const blockerNotice = blockerMutation
    ? blockerMutation.loading
      ? '<p class="muted-note" role="status">Saving dependency changes…</p>'
      : `<div class="business-notice" role="alert"><p>${html(blockerMutation.error)}</p>${blockerMutation.conflict ? '<button type="button" class="button small" id="refresh-blocker-story">Refresh story</button>' : '<button type="button" class="button small" id="retry-blocker-change">Retry dependency change</button>'}</div>`
    : '';
  const blocking = (issue.blockedBy || [])
    .map((id) => {
      const other = all.find((item) => item.id === id);
      return other
        ? `<li class="blocker${other.status === 'done' ? ' done' : ''}">
             <span>${html(other.title)}</span>
             <button class="link-danger" data-unblock="${id}"${blockerMutation ? ' disabled' : ''}>Remove</button>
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
  const storyWords = new Set(
    `${issue.title} ${issue.description || ''}`
      .toLowerCase()
      .match(/[a-z0-9]{4,}/g)
      ?.filter(
        (word) => !['this', 'that', 'with', 'from', 'have', 'will', 'should'].includes(word),
      ) || [],
  );
  const relevantDecisions = state.memories
    .filter(
      (memory) =>
        memory.kind === 'decision' &&
        (memory.summary.toLowerCase().match(/[a-z0-9]{4,}/g) || []).some((word) =>
          storyWords.has(word),
        ),
    )
    .slice(0, 3);
  const decisionContext = relevantDecisions.length
    ? `<section class="decision-context"><header>${icon('psychology', 16)}<b>Relevant team decisions</b><span>${relevantDecisions.length}</span></header><ul>${relevantDecisions.map((memory) => `<li>${html(memory.summary)}</li>`).join('')}</ul><button type="button" class="link" data-view="memory">Open decision memory</button></section>`
    : '';
  const acceptance = state.acceptanceReview?.issueId === issue.id ? state.acceptanceReview : null;
  const weakCriteria = (issue.checklist || []).filter((item) =>
    /\b(works?|correct|properly|as expected|good|handle)\b/i.test(item.text || ''),
  );
  const acceptanceQuality = `<section class="acceptance-quality"><header><div><span>${spark(12)}ACCEPTANCE QUALITY</span><b>${!issue.checklist?.length ? 'No acceptance criteria recorded' : weakCriteria.length ? `${weakCriteria.length} ambiguous ${weakCriteria.length === 1 ? 'criterion' : 'criteria'} to review` : `${issue.checklist.length} criteria recorded`}</b></div>${!closed ? `<button type="button" class="button small" id="acceptance-review"${acceptance?.loading ? ' disabled' : ''}>${acceptance?.loading ? 'Reviewing…' : acceptance?.saveConflict ? 'Review again' : acceptance?.error ? 'Retry review' : 'Review quality'}</button>` : ''}</header>${acceptance && !acceptance.loading ? (acceptance.error ? `<div class="acceptance-proposal"><p role="alert">${html(acceptance.error)}</p></div>` : `<div class="acceptance-proposal">${acceptance.saveError ? `<p role="alert">${html(acceptance.saveConflict ? 'This story changed while you were reviewing it. Review the latest story before adding criteria.' : acceptance.saveError)}</p>` : ''}<p><b>Proposed testable criteria</b><span>Selected items will be added only when you confirm.</span></p>${acceptance.note ? `<small>${html(acceptance.note)}</small>` : ''}${acceptance.criteria.length ? `<ul>${acceptance.criteria.map((criterion, index) => `<li><label class="check"><input type="checkbox" data-acceptance-proposal="${index}"${(acceptance.selectedCriteria ?? acceptance.criteria.map((_, i) => i)).includes(index) ? ' checked' : ''} />${html(criterion)}</label></li>`).join('')}</ul><div><button type="button" class="button" id="acceptance-cancel">Cancel</button>${acceptance.saveConflict ? '' : `<button type="button" class="button dark" id="acceptance-add">${acceptance.saveError ? 'Retry adding selected criteria' : 'Add selected criteria'}</button>`}</div>` : '<p class="muted-note">No grounded criteria were proposed. Add them manually with the product owner.</p>'}</div>`) : ''}<footer>Arc reviews testability and likely edge cases. It does not silently rewrite scope or define product intent.</footer></section>`;
  return `<aside class="drawer" id="issue-drawer" role="dialog" aria-modal="true" tabindex="-1" aria-label="${html(issue.title)}">
    <div class="drawer-head">
      <div class="drawer-context"><span class="pill">${html(issue.type || 'story')}</span><span class="drawer-save-state" role="status">${reviewingSplit ? (state.split.applying ? 'Applying…' : state.split.request ? 'Needs verification' : 'Review · not applied') : 'Saved'}</span></div>
      <button class="drawer-close" id="close-issue" aria-label="Close">✕</button>
    </div>
    ${issue.splitInto?.length ? `<section class="closed-story-note" role="status"><p>This story was replaced by a split. Its details and history are preserved.</p><div class="split-actions">${issue.splitInto.map((id, index) => `<button class="button" data-open-story="${id}">Open story ${index + 1}</button>`).join('')}</div></section>` : closed ? '<p class="closed-story-note" role="status">This story belongs to a closed sprint. Its details are read-only; you can still read and add comments.</p>' : ''}
    ${issue.splitFrom ? `<button class="link" data-open-story="${issue.splitFrom}">View original story and history</button>` : ''}
    ${decisionContext}
    ${state.issueEdit?.id === issue.id && state.issueEdit.conflict ? `<section class="story-conflict-note" role="status"><b>Your draft is safe.</b><p>A teammate changed this story. Review their saved version, then choose which edits to keep.</p><details><summary>Latest saved version</summary><dl><dt>Title</dt><dd>${html(issue.title)}</dd><dt>Description</dt><dd>${html(issue.description || 'No description')}</dd><dt>Points</dt><dd>${issue.points}</dd><dt>Owner</dt><dd>${html(state.members.find((member) => member.id === issue.assignee)?.name || 'Unassigned')}</dd><dt>Priority</dt><dd>${html(issue.priority || 'medium')}</dd></dl></details>${closed ? '' : '<div><button type="button" class="button" id="issue-use-latest">Use latest version</button><button type="button" class="button dark" id="issue-keep-draft">Keep my edits</button></div>'}</section>` : ''}
    ${state.issueEdit?.id === issue.id && state.issueEdit.error && !state.issueEdit.conflict ? `<section class="story-conflict-note" role="alert"><b>Your edits are still here.</b><p>${html(state.issueEdit.error)} Try saving again when ready.</p></section>` : ''}
    ${closed && !state.split?.request ? '' : splitPanel(issue)}
    <fieldset class="story-fields"${closed || reviewingSplit ? ' disabled' : ''}><legend class="sr-only">Story details</legend>
    ${issue.risk ? `<p class="risk-note">${icon('standup', 14)}<span><b>Running long.</b> ${html(issue.risk)}</span></p>` : ''}
    <label class="drawer-title">Title<input id="issue-title" value="${html(issue.title)}" /></label>
    ${
      // Read as written until someone chooses to edit it.
      issue.description && state.editingDescription !== issue.id
        ? `<div class="description-view"><div class="field-label">Description ${closed ? '' : '<button type="button" class="link" id="edit-description">Edit</button>'}</div><div class="md">${markdown(issue.description)}</div></div>`
        : `<label>Description<textarea id="issue-description" rows="6" placeholder="What needs to happen, and anything that makes it tricky.">${html(issue.description || '')}</textarea></label><small class="md-hint">Markdown works, and a pasted image is attached.</small>`
    }
    ${checklist(issue)}
    ${acceptanceQuality}
    ${
      issue.pullRequests?.length
        ? `<section class="pull-requests" aria-label="Pull requests"><p class="field-label">Pull requests</p><ul>${issue.pullRequests
            .map((pr) => {
              const url = safeExternalUrl(pr.url);
              const title = `#${pr.number} ${html(pr.title)}`;
              return `<li><span class="pr-state ${html(pr.state)}">${html(pr.state)}</span>${url ? `<a href="${html(url)}" target="_blank" rel="noopener noreferrer">${title}</a>` : `<span>${title}</span>`}${pr.author ? `<small>@${html(pr.author)}</small>` : ''}</li>`;
            })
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
    <div class="drawer-grid">
      <label>Assignee<select id="issue-owner"><option value="">Unassigned</option>${options}</select></label>
      <label>Priority<select id="issue-priority">${Object.entries(PRIORITY)
        .map(
          ([value, [label]]) =>
            `<option value="${value}"${(issue.priority || 'medium') === value ? ' selected' : ''}>${label}</option>`,
        )
        .join('')}</select></label>
    </div>
    <div class="drawer-grid">
      <label>Epic<select id="issue-epic-pick"><option value="">No epic</option>${state.epics
        .map(
          (epic) =>
            `<option value="${epic.id}"${epic.id === issue.epicId ? ' selected' : ''}>${html(epic.name)}</option>`,
        )
        .join('')}</select></label>
      <label>Labels<input id="issue-labels" value="${html((issue.labels || []).join(', '))}" placeholder="ios, payments" /></label>
    </div>
    <label>Delivery risk reason<select id="issue-delivery-risk"><option value="">No structured risk recorded</option>${[
      ['underestimated', 'Underestimated'],
      ['blocked', 'Blocked by another story'],
      ['scope_changed', 'Scope changed'],
      ['owner_unavailable', 'Owner unavailable'],
      ['external_dependency', 'External dependency'],
      ['review_testing_delay', 'Review or testing delay'],
    ]
      .map(
        ([value, label]) =>
          `<option value="${value}"${issue.deliveryRiskReason === value ? ' selected' : ''}>${label}</option>`,
      )
      .join(
        '',
      )}</select><small class="muted-note">Used to improve planning patterns; it does not score the assignee.</small></label>
    <div class="blockers">
      <span class="field-label">Waiting on</span>
      ${blockerNotice}
      ${blocking ? `<ul class="blocker-list">${blocking}</ul>` : '<p class="muted-note">Nothing. This can start whenever.</p>'}
      ${candidates ? `<select id="add-blocker" aria-label="Add a story it waits on"${blockerMutation ? ' disabled' : ''}><option value="">Add a story it waits on…</option>${candidates}</select>` : ''}
    </div>
    </fieldset>
    ${discussion(issue)}
    <div class="drawer-actions story-drawer-actions">
      ${closed || reviewingSplit ? '' : `<button class="button dark" id="save-issue" data-issue="${issue.id}">Save changes</button>`}
      <button class="button" id="cancel-issue">${closed || reviewingSplit ? 'Close' : 'Cancel'}</button>
      ${
        // Time can only be logged against a sprint, so backlog stories have no timer.
        !closed && !reviewingSplit && issue.sprintId && issue.status !== 'done'
          ? state.timer?.issue_id === issue.id
            ? '<span class="timing">Being timed</span><button class="button" id="drawer-timer-stop" type="button">Stop timer</button>'
            : `<button class="button" id="time-issue" data-issue="${issue.id}">▶ Start timer</button>`
          : ''
      }
      ${
        // Two or more points can be separated into independently useful outcomes.
        // This also lets a capacity-constrained plan open its split review directly.
        !closed && !reviewingSplit && issue.status !== 'done' && Number(issue.points) >= 2
          ? `<button class="button ai-outline" id="split-issue">${spark(13)}Split</button>`
          : ''
      }
    </div>
  </aside>`;
};

export const viewTemplate = () =>
  (
    ({
      overview,
      work,
      standup,
      backlog,
      plan,
      memory,
      analytics,
      sprints,
      calendar,
      team,
      settings,
      organization: organizationDashboard,
      operations: businessDashboard,
      company: companyDashboard,
      actions: actionDashboard,
      impact: impactDashboard,
      personal: personalDashboard,
    })[state.view] || overview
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
    return (
      closedEarly(activeSprint(), series) ||
      '<p class="chart-empty">A burndown appears once the sprint has working days and a commitment.</p>'
    );
  }
  const width = 560;
  const height = 168;
  const pad = { top: 14, right: 14, bottom: 26, left: 34 };
  const ceiling = Math.max(...series.map((point) => point.ideal_remaining));
  if (!ceiling) {
    return '<p class="chart-empty">No stories were on the board, so there is nothing to burn down.</p>';
  }
  // Whole points only, no label twice and none skipped: up to six points
  // every point is labelled (3, 2, 1, 0); above that, quarters.
  const ticks = [
    ...new Set(
      (ceiling <= 6
        ? Array.from({ length: Math.floor(ceiling) + 1 }, (_, index) => ceiling - index)
        : [1, 0.75, 0.5, 0.25, 0].map((share) => ceiling * share)
      ).map((value) => Math.max(0, Math.round(value))),
    ),
  ];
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

  const area =
    path((point) => point.actual_remaining) &&
    `${path((point) => point.actual_remaining)} L${x(elapsed.length - 1)} ${y(0)} L${x(0)} ${y(0)} Z`;
  // A line across at every label, so a reader can place a point without tracing to the axis.
  const grid = ticks.map(y);

  // The spread of the Monte Carlo replays: from today's figure down to nothing
  // by the day half of them finish (P50) and by the day 85 in 100 do (P85).
  // Past the chart's end, a line stops at the last day, as far down as it got.
  const chance = state.summary?.finish_chance;
  const days = series.map((point) => point.day);
  const from = elapsed.length - 1;
  const workingIndex = (day) => {
    const known = days.indexOf(day);
    if (known >= 0) return known;
    // Past the chart: counted on in working days from its last one.
    let index = series.length - 1;
    const date = new Date(`${days[days.length - 1]}T12:00:00`);
    while (localDay(date) < day && index < 400) {
      date.setDate(date.getDate() + 1);
      if (date.getDay() % 6) index += 1;
    }
    return index;
  };
  const reach = (day) => {
    const index = workingIndex(day);
    if (index <= series.length - 1) return [x(index), y(0), false];
    const share = (series.length - 1 - from) / Math.max(1, index - from);
    return [x(series.length - 1), y(last.actual_remaining * (1 - share)), true];
  };
  const cone =
    last && last.actual_remaining > 0 && chance?.likely_by && chance?.safe_by && from >= 0
      ? (() => {
          const [midX, midY, midCut] = reach(chance.likely_by);
          const [farX, farY] = reach(chance.safe_by);
          const start = `${x(from)} ${y(last.actual_remaining)}`;
          return `<path class="cone" d="M${start} L${midX} ${midY}${midCut ? '' : ` L${x(series.length - 1)} ${y(0)}`} L${farX} ${farY} Z" /><path class="cone-line" d="M${start} L${midX} ${midY}" />`;
        })()
      : '';
  const flag = last
    ? `<span class="today-flag${x(from) / width < 0.15 ? ' start' : x(from) / width > 0.85 ? ' end' : ''}${y(last.actual_remaining) / height < 0.3 ? ' below' : ''}" data-left="${(x(from) / width) * 100}%" data-top="${(y(last.actual_remaining) / height) * 100}%">${last.actual_remaining} pts ${activeSprint().closed_at ? 'unfinished' : 'left'}</span>`
    : '';
  // A closed sprint has no today on its chart.
  const today = activeSprint().closed_at ? '' : projectDay();
  const dayNames = `<p class="burndown-days">${series
    .map((point, index) => {
      const date = new Date(`${point.day}T00:00:00`).toLocaleDateString(undefined, {
        month: 'short',
        day: 'numeric',
      });
      const edge = index === 0 || index === series.length - 1;
      return `<span${point.day === today ? ' class="today"' : ''}>D${index + 1}${point.day === today ? ' (Today)' : edge ? ` (${html(date)})` : ''}</span>`;
    })
    .join('')}</p>`;

  return `<div class="burndown-wrap">${flag}<svg class="burndown" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" role="img" aria-label="Sprint burndown: ${
    last ? `${last.actual_remaining} points remaining` : 'not started'
  }">
    <defs>
      <linearGradient id="burndown-fill" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="var(--accent)" stop-opacity="0.18" />
        <stop offset="100%" stop-color="var(--accent)" stop-opacity="0" />
      </linearGradient>
    </defs>
    ${grid.map((line) => `<line class="grid" x1="${pad.left}" y1="${line}" x2="${width - pad.right}" y2="${line}" />`).join('')}
    ${ticks.map((value) => `<text class="tick" x="${pad.left - 8}" y="${y(value) + 4}">${value}</text>`).join('')}
    <path class="ideal" d="${path((point) => point.ideal_remaining)}" />
    ${area ? `<path class="area" d="${area}" fill="url(#burndown-fill)" />` : ''}
    ${cone}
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
  </svg></div>${dayNames}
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
  const top = (tag) =>
    `<div class="card-head"><div class="card-title"><i class="tile mint">${icon('psychology', 18)}</i><div><h2>Daily Scrum Master brief</h2><p>Risks, blockers and the next useful intervention</p></div></div>${tag}</div>`;
  const update = state.sprints.length
    ? `<button type="button" class="pill-button" id="write-update">${spark(12)}Stakeholder update</button>`
    : '';
  if (!state.sprints.length && state.hydrated) {
    return `<section class="card panel insight">${top('')}<div class="insight-box"><b class="insight-headline">Your workspace is ready.</b><p>Create your first sprint to begin turning capacity into a shared plan.</p></div></section>`;
  }
  if (!narrative) {
    if (state.narrativeError)
      return `<section class="card panel insight ai">${top(update || '<span class="tag">Unavailable</span>')}<div class="insight-box"><p role="alert">${html(state.narrativeError)}</p><button type="button" class="button small" id="refresh-narrative">Retry brief</button></div></section>`;
    if (state.narrativeLoaded)
      return `<section class="card panel insight">${top(update || '')}<div class="insight-box"><p role="status">No sprint brief is available yet. Refresh to check again.</p><button type="button" class="button small" id="refresh-narrative">Refresh brief</button></div></section>`;
    return `<section class="card panel insight ai">${top(update || '<span class="tag">Reading…</span>')}<div class="insight-box"><div class="skeleton line"></div><div class="skeleton line"></div><div class="skeleton line short"></div></div></section>`;
  }
  const SIGNAL_ICON = { risk: 'warning', watch: 'error', good: 'check_circle', info: 'info' };
  const signalRows = (list) =>
    list
      .map(
        (signal) =>
          `<li class="signal ${signal.level}">${icon(SIGNAL_ICON[signal.level] || 'info', 20)}<span class="sr-only">${signal.level}: </span><span>${html(signal.message)}${
            // The one signal with a fix the product can propose in a click.
            signal.code === 'over_assigned'
              ? ' <button type="button" data-rebalance>Rebalance the sprint</button>'
              : ''
          }</span></li>`,
      )
      .join('');
  // Three in view, and the rest a click away.
  const all = currentSignals();
  const signals =
    signalRows(all.slice(0, 3)) +
    (all.length > 3
      ? `</ul><details class="signals-more"><summary>${all.length - 3} more ${all.length === 4 ? 'signal' : 'signals'}</summary><ul class="signals">${signalRows(all.slice(3))}`
      : '');
  const byModel = narrative.generated_by !== 'rules';
  const vague = state.backlog.filter(
    (story) => !story.description?.trim() && !(story.checklist || []).length,
  ).length;
  const oversized = state.backlog.filter((story) => Number(story.points) >= 13).length;
  const unestimated = state.backlog.filter((story) => !Number(story.points)).length;
  const missingSkills = state.members.filter((member) => !(member.skills || '').trim()).length;
  const actionItems = [
    vague
      ? `<button type="button" data-view="backlog">${icon('edit_note', 18)}Clarify ${vague} vague ${vague === 1 ? 'story' : 'stories'}</button>`
      : '',
    oversized
      ? `<button type="button" data-view="backlog">${icon('edit_note', 18)}Review ${oversized} oversized ${oversized === 1 ? 'story' : 'stories'}</button>`
      : '',
    unestimated
      ? `<button type="button" data-view="backlog">${icon('speed', 18)}Estimate ${unestimated} ${unestimated === 1 ? 'story' : 'stories'}</button>`
      : '',
    missingSkills
      ? `<button type="button" data-view="team">${icon('groups', 18)}Complete ${missingSkills} skill ${missingSkills === 1 ? 'profile' : 'profiles'}</button>`
      : '',
    all.some((signal) => signal.code === 'over_assigned')
      ? `<button type="button" data-rebalance>${icon('balance', 18)}Preview a rebalance</button>`
      : '',
  ]
    .filter(Boolean)
    .join('');
  return `<section class="card panel insight${byModel ? ' ai' : ''}">${top(update || '<span class="tag">Realtime</span>')}<div class="insight-box"><p class="insight-by">${spark(14)}${byModel ? `${html(narrative.generated_by)} synthesis` : 'From your data'}</p><b class="insight-headline">${html(narrative.headline)}</b><p>${html(narrative.narrative)}</p></div>${
    signals ? `<ul class="signals">${signals}</ul>${all.length > 3 ? '</details>' : ''}` : ''
  }${actionItems ? `<div class="scrum-actions"><p><b>Recommended actions</b><span>Nothing changes until you review and confirm.</span></p><div>${actionItems}</div></div>` : ''}${state.narrativeError ? `<p class="business-notice" role="alert">${html(state.narrativeError)} Showing the last saved brief.</p>` : ''}<p class="refresh">${
    narrative.generated_by === 'rules'
      ? 'Written from your data'
      : `Written by ${html(narrative.generated_by)}`
  } · <button type="button" id="refresh-narrative"${state.narrativeLoading ? ' disabled' : ''}>${state.narrativeLoading ? 'Refreshing…' : 'Refresh'}</button></p></section>`;
};

/**
 * Review a proposed sprint plan before any of it is written.
 *
 * Every estimate and owner is editable here: the plan is a proposal, and what
 * the lead accepts is what gets saved. The workload bars are the honest part --
 * they show the capacity each person actually has once their leave is removed.
 */
export const plan = () => {
  if (state.project?.access_policy === 2 && !isLead())
    return `${head('Plan Sprint', 'Sprint planning', 'Your team lead manages sprint planning and assignments.')}<section class="card"><h2>Focus on your work</h2><button class="button" data-view="work">Open the sprint board</button></section>`;
  const sprint = planningSprint();
  const proposal = state.plan?.sprint_id === sprint.id ? reviewPlan(state.plan) : null;
  if (proposal && !proposal.revision)
    proposal.staleReason ||= 'Refresh this saved draft before assigning work.';
  if (!state.sprints.length)
    return `${head('Plan Sprint', 'Plan sprint', 'There is no sprint to plan yet. Create one with its dates and commitment, then plan the backlog into it.', `<button class="button dark" id="new-sprint">${icon('add', 18)}Create a sprint</button>`)}<p class="chart-empty">Planning places backlog stories into a sprint against who is available.</p>`;
  if (sprint.closed_at)
    return `${head('Plan Sprint', 'Plan sprint', 'Arc proposes owners around everyone’s hours and leave; you approve.')}${emptyState(
      'date_range',
      'No sprint to plan',
      `${html(sprint.name)} is closed and kept as a read-only record. Create the next sprint, add its stories, and plan it here.`,
      isLead()
        ? `<button class="button dark" id="new-sprint">${icon('add', 18)}New sprint</button>`
        : '',
    )}`;
  const action =
    state.planning || state.applyingPlan
      ? `<button class="button dark" disabled>${icon('autorenew', 18)}${state.applyingPlan ? 'Assigning…' : 'Planning…'}</button>`
      : `<div class="page-actions">${
          proposal
            ? `<button class="button" id="discard-plan">${icon('close', 18)}Discard draft</button><button class="button" id="make-plan">${icon('refresh', 18)}Re-plan</button>`
            : `<button class="button" id="rebalance" title="Put owned, unfinished work back in the pot and share it out around current leave">${icon('balance', 18)}Rebalance</button><button class="button dark" id="make-plan">${icon('rocket_launch', 18)}Plan this sprint</button>`
        }</div>`;
  const step = !proposal ? 1 : proposal.assignments.length ? 3 : 2;
  const steps = `<ol class="plan-steps">${[
    'Capacity &amp; leave assessment',
    'Backlog ranking &amp; stories',
    'Workload balance &amp; skills',
    'Review &amp; accept',
  ]
    .map(
      (label, index) =>
        `<li class="${index + 1 < step ? 'done' : index + 1 === step ? 'active' : ''}"><i>${index + 1 < step ? icon('check', 16) : index + 1}</i><span><small>${index + 1 === step ? 'Active phase' : `Step ${index + 1}`}</small>${label}</span></li>`,
    )
    .join('')}</ol>`;
  const picker = `<label class="plan-sprint-picker"><span class="sr-only">Sprint to plan</span><select id="planning-sprint" aria-label="Sprint to plan" ${state.applyingPlan ? 'disabled' : ''}>${state.sprints
    .filter((item) => !item.closed_at)
    .map(
      (item) =>
        `<option value="${item.id}"${item.id === sprint.id ? ' selected' : ''}>${html(item.name)} · ${html(item.status || 'Open')}</option>`,
    )
    .join(
      '',
    )}</select></label><label class="plan-sprint-picker"><span class="sr-only">Planning scenario</span><select id="planning-scenario" aria-label="Planning scenario" ${state.applyingPlan || state.planning ? 'disabled' : ''}><option value="safe"${state.planningScenario === 'safe' ? ' selected' : ''}>Safe · 25% reserve</option><option value="balanced"${state.planningScenario === 'balanced' ? ' selected' : ''}>Balanced · 15% reserve</option><option value="aggressive"${state.planningScenario === 'aggressive' ? ' selected' : ''}>Aggressive · no reserve</option></select></label><label class="planning-backlog"><input type="checkbox" id="planning-backlog" ${state.planningIncludeBacklog ? 'checked' : ''} ${state.applyingPlan || state.planning ? 'disabled' : ''} /> Include backlog</label>`;
  const intro = head(
    state.sprints.length ? `Plan ${html(sprint.name)}` : 'Plan sprint',
    'Assign the work',
    'Arc proposes estimates and owners from each teammate’s real availability, with leave taken out. Nothing is saved until you accept.',
    `${picker}${action}`,
    { eyebrow: 'Planning engine · Candidate sprint scoping' },
  );
  if (!state.sprints.length) {
    return `${intro}<div class="chart-empty">Create a sprint first, then add the stories you want planned.</div>`;
  }
  const visibleWork = allStories().filter(
    (story) =>
      story.status !== 'done' &&
      !story.splitInto?.length &&
      (story.sprintId === sprint.id || (state.planningIncludeBacklog && !story.sprintId)),
  );
  const visibleIds = new Set(visibleWork.map((story) => story.id));
  const waitingInBacklog = state.planningIncludeBacklog
    ? 0
    : allStories().filter(
        (story) => story.status !== 'done' && !story.splitInto?.length && !story.sprintId,
      ).length;
  const unclearWork = visibleWork.filter(
    (story) => !story.description?.trim() && !(story.checklist || []).length,
  ).length;
  const unestimatedWork = visibleWork.filter((story) => !Number(story.points)).length;
  const blockedWork = visibleWork.filter((story) =>
    (story.blockedBy || []).some((blocker) => visibleIds.has(blocker)),
  ).length;
  const missingSkillProfiles = state.members.filter(
    (member) => !(member.skills || '').trim(),
  ).length;
  const hasGoal = (sprint.goal || '').trim().length >= 12;
  const readinessProblems =
    Number(!visibleWork.length) +
    Number(!hasGoal) +
    unclearWork +
    unestimatedWork +
    blockedWork +
    missingSkillProfiles;
  const readinessItem = (ok, label, detail, action = '') =>
    `<li class="${ok ? 'ready' : 'review'}">${icon(ok ? 'check_circle' : 'warning', 19)}<p><b>${label}</b><span>${detail}</span></p>${action}</li>`;
  const readiness = `<section class="card sprint-readiness">
    <div class="card-head"><div><h2>Sprint readiness</h2><p>Inputs the planner can trust before it proposes owners and estimates.</p></div><span class="tag ${readinessProblems ? 'watch' : 'mint'}">${readinessProblems ? 'Needs review' : 'Ready'}</span></div>
    <ul>
      ${readinessItem(Boolean(visibleWork.length), 'Candidate work', visibleWork.length ? `${visibleWork.length} unfinished ${visibleWork.length === 1 ? 'story' : 'stories'} in scope` : waitingInBacklog ? `${waitingInBacklog} backlog ${waitingInBacklog === 1 ? 'story is' : 'stories are'} left out. Tick Include backlog to plan ${waitingInBacklog === 1 ? 'it' : 'them'}.` : 'No unfinished stories are in planning scope', visibleWork.length || waitingInBacklog ? '' : '<button type="button" data-view="backlog">Open backlog</button>')}
      ${readinessItem(hasGoal, 'Sprint goal', hasGoal ? html(sprint.goal) : 'Add a concrete outcome so the plan can be checked for alignment')}
      ${readinessItem(!unclearWork, 'Story clarity', unclearWork ? `${unclearWork} ${unclearWork === 1 ? 'story has' : 'stories have'} no description or checklist` : visibleWork.length ? 'Every story has implementation context' : 'No stories to check yet', unclearWork ? '<button type="button" data-view="backlog">Review stories</button>' : '')}
      ${readinessItem(!unestimatedWork, 'Team estimates', unestimatedWork ? `${unestimatedWork} ${unestimatedWork === 1 ? 'story needs' : 'stories need'} an agreed estimate` : visibleWork.length ? 'Every story has an estimate' : 'No stories to check yet', unestimatedWork ? '<button type="button" data-view="backlog">Estimate work</button>' : '')}
      ${readinessItem(!blockedWork, 'Dependencies', blockedWork ? `${blockedWork} ${blockedWork === 1 ? 'story has' : 'stories have'} an unfinished in-scope blocker` : 'No unfinished linked dependency blocks this scope', blockedWork ? '<button type="button" data-view="work">Open board</button>' : '')}
      ${readinessItem(!missingSkillProfiles, 'Skill evidence', missingSkillProfiles ? `${missingSkillProfiles} ${missingSkillProfiles === 1 ? 'teammate has' : 'teammates have'} no declared skills` : 'Every teammate has declared skills', missingSkillProfiles ? '<button type="button" data-view="team">Review team</button>' : '')}
    </ul>
    <p class="muted-note">You can plan with warnings showing. A story that matches nobody's recorded skills or finished work stays unassigned for you to place by hand.</p>
  </section>`;
  const available = proposal
    ? proposal.workload.reduce((sum, row) => sum + Number(row.available_hours || 0), 0)
    : sprint.id === activeSprint().id
      ? state.members.reduce((sum, member) => sum + memberStats(member).available, 0)
      : null;
  const leaveDays = proposal
    ? proposal.workload.reduce((sum, row) => sum + (row.holiday_days || 0), 0)
    : 0;
  const cards = `<div class="stat-cards" id="plan-metrics">${[
    statCard({
      title: 'Target commitment',
      value: sprint.commitment || 0,
      unit: 'pts',
      note: proposal
        ? `${icon('trending_up', 16)}~${proposal.hours_per_point}h a point for this team`
        : 'Set when the sprint was made',
      hero: true,
    }),
    statCard({
      title: 'Sprint window',
      value: sprint.start
        ? `${html(shortDate(sprint.start))} – ${html(shortDate(sprint.end))}`
        : '—',
      note: `<i class="dot mint"></i>${sprint.start ? workingDaysBetween(sprint.start, sprint.end) : 0} working days · ${state.members.length} people`,
      small: true,
    }),
    statCard({
      title: 'Net squad bandwidth',
      value: available === null ? '—' : Math.round(available),
      unit: 'hrs',
      note:
        available === null
          ? 'Calculated when you preview this sprint'
          : `${icon('event_busy', 16)}${leaveDays ? `After ${leaveDays} days of leave` : 'With booked leave taken out'}`,
    }),
    statCard({
      title: 'Reserve target',
      value: proposal ? `${proposal.headroom_percent}%` : '—',
      unit: proposal ? 'buffer' : '',
      note: proposal
        ? `${icon('shield', 16)}${proposal.headroomKept ? 'Buffer remains intact' : 'This draft uses reserved time'}`
        : 'Room for the unexpected',
    }),
  ].join('')}</div>`;
  const plannerReviews = state.memories
    .filter((memory) => memory.plan_feedback)
    .map((memory) => memory.plan_feedback);
  const reviewTotals = plannerReviews.reduce(
    (totals, review) => ({
      accepted: totals.accepted + Number(review.accepted_unchanged || 0),
      owners: totals.owners + Number(review.owner_changes || 0),
      estimates: totals.estimates + Number(review.estimate_changes || 0),
      rejected: totals.rejected + Number(review.rejected || 0),
    }),
    { accepted: 0, owners: 0, estimates: 0, rejected: 0 },
  );
  const plannerOutcomes = state.memories
    .filter((memory) => memory.plan_outcome)
    .map((memory) => memory.plan_outcome);
  const outcomeTotals = plannerOutcomes.reduce(
    (totals, outcome) => ({
      reviewed: totals.reviewed + Number(outcome.reviewed_suggestions || 0),
      completed: totals.completed + Number(outcome.completed || 0),
      carried: totals.carried + Number(outcome.carried_over || 0),
      reassigned: totals.reassigned + Number(outcome.reassigned_after_review || 0),
      resized: totals.resized + Number(outcome.estimate_changed_after_review || 0),
    }),
    { reviewed: 0, completed: 0, carried: 0, reassigned: 0, resized: 0 },
  );
  const enoughOutcomes = outcomeTotals.reviewed >= 3;
  const outcomeRate = (value) => (outcomeTotals.reviewed ? value / outcomeTotals.reviewed : 0);
  const recommendedScenario = !enoughOutcomes
    ? null
    : outcomeRate(outcomeTotals.carried) >= 0.2 || outcomeRate(outcomeTotals.resized) >= 0.3
      ? 'safe'
      : outcomeTotals.reviewed >= 10 &&
          outcomeRate(outcomeTotals.completed) >= 0.9 &&
          outcomeRate(outcomeTotals.reassigned) <= 0.1 &&
          outcomeRate(outcomeTotals.resized) <= 0.1
        ? 'aggressive'
        : 'balanced';
  const calibrationReasons = enoughOutcomes
    ? [
        outcomeRate(outcomeTotals.carried) >= 0.2
          ? `${Math.round(outcomeRate(outcomeTotals.carried) * 100)}% carry-over suggests more reserve`
          : '',
        outcomeRate(outcomeTotals.resized) >= 0.3
          ? `${Math.round(outcomeRate(outcomeTotals.resized) * 100)}% were resized after planning`
          : '',
        outcomeRate(outcomeTotals.reassigned) >= 0.2
          ? `${Math.round(outcomeRate(outcomeTotals.reassigned) * 100)}% changed owner after planning`
          : '',
      ].filter(Boolean)
    : [];
  const reviewedItems = plannerReviews.flatMap((review) => review.items || []);
  const minimumConfidenceSample = 20;
  const confidenceBands = ['high', 'medium', 'low']
    .map((confidence) => {
      const items = reviewedItems.filter(
        (item) => (item.confidence || 'low').toLowerCase() === confidence,
      );
      const unchanged = items.filter(
        (item) =>
          item.applied_owner_id === item.suggested_owner_id &&
          Number(item.applied_points) === Number(item.suggested_points),
      ).length;
      const stability = items.length ? Math.round((unchanged / items.length) * 100) : null;
      return { confidence, count: items.length, unchanged, stability };
    })
    .filter((band) => band.count);
  const confidenceCalibration = confidenceBands.length
    ? `<div class="confidence-calibration"><div><h3>Confidence calibration</h3><p>Does the planner's confidence match what leads keep after review?</p></div><div class="confidence-bands">${confidenceBands
        .map(
          (band) =>
            `<p><span class="plan-confidence ${band.confidence}">${band.confidence}</span>${band.count >= minimumConfidenceSample ? `<b>${band.stability}% review stability</b><small>${band.unchanged} of ${band.count} kept unchanged · descriptive review history, not an accuracy estimate</small>` : `<b>Collecting evidence</b><small>${band.count} of ${minimumConfidenceSample} reviewed suggestions in this band · no calibration estimate yet</small>`}</p>`,
        )
        .join('')}</div></div>`
    : `<div class="confidence-calibration"><div><h3>Confidence calibration</h3><p>New plan reviews will build the evidence base. A band needs ${minimumConfidenceSample} reviewed suggestions before a stability percentage appears.</p></div></div>`;
  const planningScorecard = plannerReviews.length
    ? `<section class="card planning-scorecard">
        <div class="card-head"><div><h2>Planner review history</h2><p>How leads edited AI proposals before assigning them.</p></div><span class="tag">${plannerReviews.length} ${plannerReviews.length === 1 ? 'review' : 'reviews'}</span></div>
        <div class="scorecard-counts">
          <p><b>${reviewTotals.accepted}</b><span>accepted unchanged</span></p>
          <p><b>${reviewTotals.owners}</b><span>owner changes</span></p>
          <p><b>${reviewTotals.estimates}</b><span>estimate changes</span></p>
          <p><b>${reviewTotals.rejected}</b><span>rejected</span></p>
        </div>
        ${
          plannerOutcomes.length
            ? `<div class="planning-outcomes"><h3>Closed-sprint outcomes</h3><p><b>${outcomeTotals.completed} of ${outcomeTotals.reviewed}</b> reviewed suggestions completed · <b>${outcomeTotals.carried}</b> carried over · <b>${outcomeTotals.reassigned}</b> reassigned later · <b>${outcomeTotals.resized}</b> resized later</p></div>`
            : '<p class="planning-outcomes">Outcome comparison appears after a sprint with reviewed suggestions closes.</p>'
        }
        ${confidenceCalibration}
        <div class="planning-calibration">
          <div><h3>Scenario calibration</h3><p>${
            recommendedScenario
              ? `${calibrationReasons.length ? calibrationReasons.map(html).join(' · ') : 'Recent reviewed work has been comparatively stable'}. Recommended: <b>${recommendedScenario}</b>.`
              : `Collecting evidence: ${outcomeTotals.reviewed} of 3 reviewed outcomes available.`
          }</p></div>
          ${recommendedScenario && recommendedScenario !== state.planningScenario ? `<button type="button" class="button" data-use-scenario="${recommendedScenario}">Use ${recommendedScenario}</button>` : ''}
        </div>
        <p class="muted-note">These are system-calibration signals, not an AI accuracy score or employee score. Review agreement does not prove a suggestion was right; closed-sprint outcomes provide the second check.</p>
      </section>`
    : '';
  if (!proposal) {
    return `${intro}${steps}${readiness}${cards}${planningScorecard}<div class="chart-empty">${icon('rocket_launch', 28)}<span>Add stories to the board, then plan the sprint. Owners are proposed around everyone’s hours and leave, and nothing is saved until you accept.</span></div>`;
  }

  const options = (selected) =>
    state.members
      .map(
        (member) =>
          `<option value="${member.id}"${member.id === selected ? ' selected' : ''}>${html(member.name)}</option>`,
      )
      .join('');

  if (!proposal.assignments.length && !proposal.unplanned.length) {
    return `${intro}${steps}${cards}<div class="chart-empty">${
      proposal.rebalance
        ? 'Nothing on this board is unfinished, so there is no work to move.'
        : 'Every story on this board already has an owner. Rebalance to share them out again around current leave.'
    }</div>`;
  }

  const all = allStories();
  const changed = [...proposal.assignments, ...proposal.unplanned].some((row) => {
    const story = all.find((item) => item.id === row.issue_id);
    return story && row.expected_version != null && story.version !== row.expected_version;
  });
  if (changed) proposal.staleReason ||= 'A story changed since this preview was made.';
  const snapshot = proposal.sprintSnapshot;
  if (
    snapshot &&
    (snapshot.start !== sprint.start ||
      snapshot.end !== sprint.end ||
      snapshot.commitment !== sprint.commitment)
  ) {
    proposal.staleReason ||= 'This sprint changed since the preview was made.';
  }
  const rows = proposal.assignments
    .map((row) => {
      const story = all.find((item) => item.id === row.issue_id);
      const epic = story && state.epics.find((item) => item.id === story.epicId);
      return `<div class="plan-row" data-issue="${row.issue_id}">
        <span class="plan-grip">${icon('drag_indicator', 18)}</span>
        <div class="plan-story">
          <p class="plan-meta">${story?.number ? `<b>${html(state.project?.key || '')}-${story.number}</b>` : ''}${epic ? epicChip(epic) : ''}${story ? priorityChip(story.priority) : ''}</p>
          <p class="title">${html(row.title)}</p>
          <p class="why"><span class="plan-confidence ${html(row.confidence || 'low')}">${html(row.confidence || 'low')} confidence</span>${html(row.reason)}</p>
          ${(row.match_evidence || []).length ? `<ul class="plan-evidence">${row.match_evidence.map((item) => `<li>${html(item)}</li>`).join('')}</ul>` : ''}
          ${(row.alternatives || []).length ? `<details class="plan-alternatives"><summary>${row.alternatives.length} backup ${row.alternatives.length === 1 ? 'owner' : 'owners'} with evidence</summary><ul>${row.alternatives.map((alternative) => `<li><div><b>${html(alternative.assignee_name)}</b><span><i class="plan-confidence ${html(alternative.confidence || 'low')}">${html(alternative.confidence || 'low')}</i>${html(alternative.reason)}</span>${(alternative.match_evidence || []).length ? `<small>${alternative.match_evidence.map(html).join(' · ')}</small>` : ''}</div><button type="button" data-plan-alternative="${alternative.assignee_id}" data-plan-issue="${row.issue_id}" ${state.applyingPlan ? 'disabled' : ''}>Choose</button></li>`).join('')}</ul></details>` : ''}
        </div>
        <label class="plan-owner">${icon('person', 18)}<select id="plan-owner-${row.issue_id}" data-field="assignee" aria-label="Assignee for ${html(row.title)}" ${state.applyingPlan ? 'disabled' : ''}>${options(row.assignee_id)}</select></label>
        <label class="plan-points"><input id="plan-points-${row.issue_id}" type="number" min="0" step="1" value="${row.story_points ?? ''}" data-field="points" aria-label="Story points for ${html(row.title)}" ${state.applyingPlan ? 'disabled' : ''} /><small>pts</small></label>
      </div>`;
    })
    .join('');
  const planned = proposal.workload.length
    ? proposal.workload.reduce((sum, row) => sum + Number(row.assigned_points || 0), 0)
    : proposal.assignments.reduce((sum, row) => sum + Number(row.story_points || 0), 0);
  const fill = sprint.commitment ? Math.round((planned / sprint.commitment) * 100) : 0;

  const unplanned = proposal.unplanned.length
    ? `<div class="plan-unplanned"><p>${icon('warning', 18)}${proposal.unplanned.length} ${
        proposal.unplanned.length === 1 ? 'story needs' : 'stories need'
      } review before planning</p><ul>${proposal.unplanned
        .map(
          (row) =>
            `<li><span><button type="button" class="text-button" data-open-story="${row.issue_id}">${html(row.title)}</button> — ${html(row.reason)}</span><button type="button" class="button small ai-outline" data-plan-split="${row.issue_id}" ${state.applyingPlan ? 'disabled' : ''}>${spark(12)}Split with AI</button></li>`,
        )
        .join('')}</ul>${
        proposal.rebalance
          ? '<p class="plan-note">Accepting takes these off their current owners because no suitable placement was proposed. They stay on the board, unassigned. Review each reason before accepting.</p>'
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
      const member = state.members.find((item) => item.id === row.member_id);
      return `<div class="plan-load-row">
        <div class="plan-load-head">${face(member, '', row.member_name)}<span class="name"><b>${html(row.member_name)}</b>${row.holiday_days ? `<em>${row.holiday_days}d leave</em>` : ''}${row.over_capacity ? `<em class="over">${Math.round(row.assigned_hours - row.available_hours)}h over</em>` : ''}<small>${row.assigned_hours}h of ${row.available_hours}h</small></span><span class="figure"><b>${row.assigned_points} pts</b><em class="${row.over_capacity ? 'over' : ''}">${Math.round(row.utilization_percent)}%</em></span></div>
        <span class="load-bar${row.over_capacity ? ' over' : ''}"><i data-width="${width}%"></i><b data-width="${existing}%"></b></span>
      </div>`;
    })
    .join('');
  const skillOwners = new Map();
  for (const member of state.members) {
    for (const raw of (member.skills || '').split(/[,;/]/)) {
      const skill = raw.trim();
      if (!skill) continue;
      const key = skill.toLowerCase();
      if (!skillOwners.has(key)) skillOwners.set(key, { skill, owners: [] });
      skillOwners.get(key).owners.push(member.name);
    }
  }
  const busFactorWarnings = [...skillOwners.values()]
    .filter((entry) => entry.owners.length === 1)
    .slice(0, 5)
    .map(
      (entry) =>
        `<li>${icon('groups', 20)}<p><b>${html(entry.skill)}</b> is recorded for ${html(entry.owners[0])} only. Pair this work when practical to spread knowledge.</p></li>`,
    )
    .join('');
  const dependencyStories = allStories().filter((story) => story.status !== 'done');
  const dependencyById = new Map(dependencyStories.map((story) => [story.id, story]));
  const dependentCounts = new Map();
  for (const story of dependencyStories)
    for (const blocker of story.blockedBy || [])
      if (dependencyById.has(blocker))
        dependentCounts.set(blocker, (dependentCounts.get(blocker) || 0) + 1);
  const criticalBlocker = [...dependentCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([id, count]) => ({ story: dependencyById.get(id), count }))[0];
  const parallelReady = dependencyStories.filter(
    (story) => !(story.blockedBy || []).some((blocker) => dependencyById.has(blocker)),
  ).length;
  const overloadedIds = new Set(
    proposal.workload.filter((row) => row.over_capacity).map((row) => row.member_id),
  );
  const overloadedBlockers = [...dependentCounts.keys()].filter((id) =>
    overloadedIds.has(dependencyById.get(id)?.assignee),
  );
  const dependencySignals = `${
    criticalBlocker
      ? `<li>${icon('account_tree', 20)}<p><b>${html(criticalBlocker.story.title)}</b> is on the critical path for ${criticalBlocker.count} ${criticalBlocker.count === 1 ? 'story' : 'stories'}. Prioritize its review and unblock it first.</p></li>`
      : ''
  }<li>${icon('account_tree', 20)}<p>${parallelReady} unfinished ${parallelReady === 1 ? 'story is' : 'stories are'} ready to proceed in parallel without an unfinished dependency.</p></li>${
    overloadedBlockers.length
      ? `<li>${icon('warning', 20)}<p>${overloadedBlockers.length} blocking ${overloadedBlockers.length === 1 ? 'story is' : 'stories are'} owned by someone over capacity. Reassign or reduce their load before downstream work stalls.</p></li>`
      : ''
  }`;
  const simulation = state.sprintSimulation || {};
  const simulatedMember = state.members.find((member) => member.id === simulation.memberId);
  const unavailableHours = simulatedMember
    ? Number(simulation.unavailableDays || 0) * Number(simulatedMember.capacityPerDay || 8)
    : 0;
  const changePoints = Number(simulation.urgentPoints || 0) + Number(simulation.growthPoints || 0);
  const delayedPoints = Number(simulation.blockedPoints || 0);
  const extraHours = changePoints * proposal.hours_per_point + unavailableHours;
  const spareHours = proposal.workload.reduce(
    (sum, row) => sum + Math.max(0, row.available_hours - row.assigned_hours),
    0,
  );
  const projectedShortfall = Math.max(0, extraHours - spareHours);
  const simulationTone = projectedShortfall || delayedPoints ? 'watch' : 'mint';
  const simulationResult = projectedShortfall
    ? `${Math.round(projectedShortfall)}h beyond current spare capacity`
    : delayedPoints
      ? `${delayedPoints} points remain exposed to an unresolved blocker`
      : `${Math.round(Math.max(0, spareHours - extraHours))}h spare after this scenario`;
  const simulator = `<section class="card sprint-simulator">
    <div class="card-head"><div><h2>What-if sprint simulator</h2><p>Explore disruption without changing the real plan.</p></div><span class="tag ${simulationTone}">${projectedShortfall || delayedPoints ? 'At risk' : 'Within capacity'}</span></div>
    <div class="simulator-fields">
      <label>Unavailable teammate<select data-simulation="memberId"><option value="">Nobody</option>${state.members.map((member) => `<option value="${member.id}"${member.id === simulation.memberId ? ' selected' : ''}>${html(member.name)}</option>`).join('')}</select></label>
      <label>Unavailable days<input data-simulation="unavailableDays" type="number" min="0" max="20" step="0.5" value="${Number(simulation.unavailableDays || 0)}" /></label>
      <label>Urgent incoming points<input data-simulation="urgentPoints" type="number" min="0" max="100" value="${Number(simulation.urgentPoints || 0)}" /></label>
      <label>Estimate growth<input data-simulation="growthPoints" type="number" min="0" max="100" value="${Number(simulation.growthPoints || 0)}" /></label>
      <label>Blocked points<input data-simulation="blockedPoints" type="number" min="0" max="100" value="${Number(simulation.blockedPoints || 0)}" /></label>
    </div>
    <div class="simulation-result"><b>${html(simulationResult)}</b><span>${Math.round(extraHours)}h added or unavailable · ${Math.round(spareHours)}h current spare${delayedPoints ? ` · ${delayedPoints} blocked pts` : ''}</span></div>
    <p class="muted-note">This is a capacity sensitivity check, not a promise or a saved plan. Re-plan to produce validated assignments.</p>
  </section>`;
  const assignedStories = proposal.assignments
    .map((row) => ({ row, story: allStories().find((story) => story.id === row.issue_id) }))
    .filter((item) => item.story);
  const maintenanceByOwner = new Map();
  for (const { row, story } of assignedStories)
    if (['bug', 'task'].includes(story.type))
      maintenanceByOwner.set(
        row.assignee_id,
        (maintenanceByOwner.get(row.assignee_id) || 0) + Number(row.story_points || 0),
      );
  const maintenanceTotal = [...maintenanceByOwner.values()].reduce(
    (sum, points) => sum + points,
    0,
  );
  const maintenanceLeader = [...maintenanceByOwner.entries()].sort((a, b) => b[1] - a[1])[0];
  const fairnessWarning =
    maintenanceLeader && maintenanceTotal >= 5 && maintenanceLeader[1] / maintenanceTotal > 0.6
      ? `${state.members.find((member) => member.id === maintenanceLeader[0])?.name || 'One teammate'} holds ${Math.round((maintenanceLeader[1] / maintenanceTotal) * 100)}% of planned bug and maintenance points. Review the distribution and learning opportunities.`
      : '';
  const goalWords = new Set(
    (sprint.goal || '')
      .toLowerCase()
      .match(/[a-z0-9]{3,}/g)
      ?.filter((word) => !['the', 'and', 'for', 'with', 'from', 'this', 'that'].includes(word)) ||
      [],
  );
  const goalPoints = assignedStories
    .filter(({ story }) =>
      [...goalWords].some((word) =>
        `${story.title} ${story.description || ''}`.toLowerCase().includes(word),
      ),
    )
    .reduce((sum, { row }) => sum + Number(row.story_points || 0), 0);
  const assignedPoints = proposal.assignments.reduce(
    (sum, row) => sum + Number(row.story_points || 0),
    0,
  );
  const goalCoverage =
    goalWords.size && assignedPoints ? Math.round((goalPoints / assignedPoints) * 100) : null;
  const goalSignal = !goalWords.size
    ? 'Add a concrete sprint goal to measure alignment.'
    : goalCoverage === null
      ? 'No story is placed yet, so there is nothing to compare with the goal.'
      : `${goalCoverage}% of proposed points have text matching the sprint goal. Review the rest for necessary support work or distraction.`;
  const storyAlignment = assignedStories.map(({ row, story }) => {
    const text = `${story.title} ${story.description || ''}`.toLowerCase();
    return { row, story, matches: [...goalWords].filter((word) => text.includes(word)) };
  });
  const decisionConstraints = state.memories.filter(
    (memory) =>
      memory.kind === 'decision' &&
      /\b(no|never|must not|do not|only|requires?)\b/i.test(memory.summary),
  );
  const decisionReviews = assignedStories.flatMap(({ story }) => {
    const words = new Set(
      `${story.title} ${story.description || ''}`.toLowerCase().match(/[a-z0-9]{4,}/g) || [],
    );
    return decisionConstraints
      .filter((memory) =>
        (memory.summary.toLowerCase().match(/[a-z0-9]{4,}/g) || []).some((word) => words.has(word)),
      )
      .map((memory) => ({ story, memory }));
  });
  const alignmentPanel = `<section class="card goal-intelligence">
    <div class="card-head"><div class="card-title"><i class="tile soft">${icon('flag', 20)}</i><div><h2>Goal &amp; decision alignment</h2><p>Why this work belongs in the sprint—and what needs review</p></div></div><span class="tag ${goalCoverage === null ? '' : goalCoverage >= 70 ? 'mint' : 'watch'}">${!goalWords.size ? 'Goal needed' : goalCoverage === null ? 'Nothing placed' : `${goalCoverage}% aligned points`}</span></div>
    ${
      goalWords.size
        ? `<div class="goal-statement"><span>Sprint goal</span><b>${html(sprint.goal)}</b></div><div class="alignment-stories">${storyAlignment
            .map(
              ({ row, story, matches }) =>
                `<button type="button" data-open-issue="${story.id}" class="alignment-story ${matches.length ? 'aligned' : 'review'}"><span>${matches.length ? icon('check_circle', 17) : icon('info', 17)}<b>${html(story.title)}</b></span><em>${Number(row.story_points || 0)} pts</em><small>${matches.length ? `Matches goal context: ${matches.map(html).join(', ')}` : 'No direct goal-language match · confirm support work or remove distraction'}</small></button>`,
            )
            .join('')}</div>`
        : '<p class="muted-note">Add a specific sprint goal to compare proposed work before commitment.</p>'
    }
    ${
      decisionReviews.length
        ? `<div class="decision-review"><h3>${icon('warning', 17)}Review against approved decisions</h3><p>These are possible policy constraints, not automatic conflict judgments.</p><ul>${decisionReviews
            .slice(0, 5)
            .map(
              ({ story, memory }) =>
                `<li><button type="button" data-open-issue="${story.id}"><b>${html(story.title)}</b><span>${html(memory.summary)}</span></button></li>`,
            )
            .join('')}</ul></div>`
        : '<p class="alignment-clear">No approved decision constraint shares context with this proposed work.</p>'
    }
    <footer>Text matching is evidence for review, not a strategic verdict. The scrum master decides what supports the goal.</footer>
  </section>`;

  return `${intro}${steps}${readiness}${cards}${planningScorecard}
    ${alignmentPanel}
    ${simulator}
    <div class="split-grid">
      <div class="stack">
        <section class="card">
          <div class="card-head"><div><h2>Candidate stories</h2><p>Owners and estimates proposed from real availability. Change any before accepting.</p></div><span class="tag">${proposal.assignments.length} ${proposal.assignments.length === 1 ? 'story' : 'stories'} placed</span></div>
          <div class="plan-summary">
            <span>${spark(13)}Generated with <strong>${proposal.generated_by === 'rules' ? 'local skill and history rules' : html(proposal.generated_by)}</strong></span>
            <span>This team averages <strong>${proposal.hours_per_point}h</strong> a point</span>
            <span><strong>Owner review</strong>: suggestions require a recorded skill or completed-work keyword match. Evidence is drawn from those records. Review every owner; a keyword match does not prove expertise.</span>
            <span><strong>${proposal.headroom_percent}%</strong> buffer target · ${proposal.headroomKept ? 'kept' : 'reduced by this draft'}</span>
            ${proposal.rebalance ? '<span><strong>Rebalanced</strong>: owned work may change hands</span>' : ''}
          </div>
          ${proposal.assignments.length ? `<div class="plan-table">${rows}</div>` : ''}
          <div class="plan-fill"><i class="tile soft">${icon('fact_check', 20)}</i><p><b>${proposal.assignments.length} ${proposal.assignments.length === 1 ? 'story' : 'stories'} staged</b><small>${planned} / ${sprint.commitment} story points planned (${fill}% loaded)</small></p><div><p><span>Commitment fill</span><b>${fill}%</b></p><span class="bar"><i data-width="${Math.min(100, fill)}%"></i></span></div></div>
        </section>
      </div>
      <div class="stack">
        <section class="card">
          <div class="card-head"><h2>Squad load &amp; capability</h2><span class="tag">${proposal.workload.length} people</span></div>
          <div class="plan-load">${load}</div>
          <p class="plan-legend"><b class="key-planned"></b> total load <b class="key-existing"></b> already theirs before this plan</p>
        </section>
        <section class="card" id="plan-guard">
          <div class="card-head"><div class="card-title"><i class="dot mint"></i><h2>Review before assigning</h2></div><span class="tag ${proposal.unplanned.length || proposal.workload.some((row) => row.over_capacity) ? 'watch' : 'mint'}">${proposal.unplanned.length || proposal.workload.some((row) => row.over_capacity) ? 'Check' : 'Pass'}</span></div>
          <ul class="guard-list">
            <li>${icon(proposal.workload.some((row) => row.over_capacity) ? 'warning' : 'check_circle', 20)}<p>${
              proposal.workload.some((row) => row.over_capacity)
                ? `${proposal.workload
                    .filter((row) => row.over_capacity)
                    .map((row) => html(row.member_name))
                    .join(', ')} would be over their hours.`
                : proposal.headroomKept
                  ? 'Everyone stays within their hours, buffer kept.'
                  : 'Within available hours, but the buffer has been reduced.'
            }</p></li>
            ${proposal.workload
              .filter((row) => row.holiday_days)
              .map(
                (row) =>
                  `<li>${icon('shield', 20)}<p>${html(row.member_name)} is away ${row.holiday_days} ${row.holiday_days === 1 ? 'day' : 'days'}; their share is capped to the hours left.</p></li>`,
              )
              .join('')}
            ${busFactorWarnings}
            ${dependencySignals}
            <li>${icon('flag', 20)}<p><b>Sprint-goal confidence:</b> ${html(goalSignal)}</p></li>
            ${fairnessWarning ? `<li>${icon('balance', 20)}<p><b>Planning fairness:</b> ${html(fairnessWarning)}</p></li>` : '<li>' + icon('balance', 20) + '<p><b>Planning fairness:</b> no teammate holds a disproportionate share of visible bug and maintenance points.</p></li>'}
          </ul>
          ${unplanned}
          ${proposal.retryPending ? '<p class="plan-stale" role="alert">The saved result could not be confirmed. Retry the same approval safely; already saved assignments will not be duplicated.</p>' : proposal.staleReason ? `<p class="plan-stale" role="alert">${html(proposal.staleReason)} Re-plan to review current work and availability.</p>` : ''}
          ${proposal.invalid ? '<p class="plan-stale" role="alert">Choose an owner and a whole-number estimate for every story.</p>' : ''}
          ${proposal.needsOverride ? `<label class="plan-override"><input type="checkbox" id="plan-overload-override" ${proposal.allowOverCapacity ? 'checked' : ''} /> <span>Accept work beyond available hours<small>This intentionally overloads a teammate. Reduce estimates or change owners to avoid it.</small></span></label>` : ''}
          <div class="plan-actions">
            ${
              // Accepting has to write something: an owner, or -- on a rebalance --
              // a story taken off someone it no longer fits. A plan that placed
              // nothing offered "Accept" anyway, and reported "0 stories assigned".
              proposal.assignments.length || (proposal.rebalance && proposal.unplanned.length)
                ? `<button class="button dark wide" id="apply-plan" ${state.planning || state.applyingPlan || (!proposal.retryPending && (proposal.staleReason || proposal.invalid || (proposal.needsOverride && !proposal.allowOverCapacity))) ? 'disabled' : ''}>${icon('rocket_launch', 18)}${state.applyingPlan ? 'Assigning…' : proposal.retryPending ? 'Check saved result / retry' : 'Accept and assign'}</button><span class="spacer">Stories and availability are checked again when you accept.</span>`
                : '<span class="spacer">Nothing here to accept. Review skills, owners, dependencies and capacity, then plan again.</span>'
            }
          </div>
        </section>
      </div>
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
    tidy.review
      ? `${tidy.review.checked} stories looked at`
      : tidy.reviewError
        ? 'Backlog check unavailable'
        : 'Looking over the backlog…'
  }</h2>${
    // Backlog edits after the check make it stale: say when it ran, and offer it again.
    tidy.review && tidy.checkedAt
      ? `<p class="muted-note">Checked at ${html(new Date(tidy.checkedAt).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }))} · <button type="button" class="link" id="tidy-retry">Check again</button></p>`
      : ''
  }</div><button type="button" class="drawer-close" id="tidy-close" aria-label="Close">✕</button></div>`;
  if (!tidy.review) {
    const stateContent = tidy.reviewError
      ? `<div class="business-notice" role="alert"><p>${html(tidy.reviewError)}</p><button type="button" class="button small" id="tidy-retry"${tidy.reviewLoading ? ' disabled' : ''}>Retry backlog check</button></div>`
      : `<div role="status">${thinking}</div>`;
    return `<section class="panel tidy ai">${head}${stateContent}</section>`;
  }
  const {
    duplicates,
    unclear,
    unestimated,
    missing_acceptance: missingAcceptance = [],
    oversized = [],
    dependency_gaps: dependencyGaps = [],
    skill_gaps: skillGaps = [],
  } = tidy.review;
  const story = (ref) =>
    `<button type="button" class="ask-source" data-open-story="${ref.issue_id}">${html(ref.label)}</button>`;
  const some = (refs) =>
    refs.slice(0, 8).map(story).join('') +
    (refs.length > 8 ? `<span class="muted-note">and ${refs.length - 8} more</span>` : '');
  const estimateApplyError = tidy.applyError
    ? `<p class="business-notice" role="alert">${html(tidy.applyError)}</p>`
    : '';
  const estimates = tidy.estimating
    ? thinking
    : tidy.estimates
      ? tidy.estimates.estimates.length
        ? `<ul class="estimate-list">${tidy.estimates.estimates
            .map(
              (item) => `<li>
          <label class="check"><input type="checkbox" data-estimate="${item.issue_id}"${item.selected === false ? '' : ' checked'}${item.conflict ? ' disabled' : ''} /> ${html(item.label)}</label>
          <input type="number" min="1" max="100" step="1" value="${item.story_points}" data-estimate-points="${item.issue_id}" aria-label="Points for ${html(item.label)}"${item.invalid ? ' aria-invalid="true"' : ''}${item.conflict ? ' disabled' : ''} />
          ${item.conflict ? '<small role="status">This story changed since the estimate was prepared. Refresh the backlog check and request a new suggestion.</small>' : ''}
          ${item.why ? `<small>${html(item.why)}</small>` : ''}
        </li>`,
            )
            .join('')}</ul>
          <div class="plan-actions"><button type="button" class="button dark" id="estimates-apply"${tidy.applyingEstimates || tidy.estimates.estimates.every((item) => item.conflict) ? ' disabled' : ''}>${tidy.applyingEstimates ? 'Saving estimates…' : tidy.applyError ? 'Retry selected estimates' : 'Apply the ticked estimates'}</button><span class="spacer">Written by ${html(tidy.estimates.generated_by)}</span></div>`
        : `<p class="muted-note">${html(tidy.estimates.note)}</p>`
      : tidy.estimateError
        ? `<div class="business-notice" role="alert"><p>${html(tidy.estimateError)}</p><button type="button" class="button small" id="estimate-backlog">Retry estimates</button></div>`
        : unestimated.length
          ? `<button type="button" class="button ai-outline" id="estimate-backlog">${spark(13)}Propose estimates</button>`
          : '';
  const section = (title, why, body) =>
    `<div class="tidy-group"><h3>${title}</h3><p class="muted-note">${why}</p>${body}</div>`;
  const clean =
    !duplicates.length &&
    !unclear.length &&
    !unestimated.length &&
    !missingAcceptance.length &&
    !oversized.length &&
    !dependencyGaps.length &&
    !skillGaps.length;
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
            `<div class="ask-sources">${some(unestimated)}</div>${estimateApplyError}${estimates}`,
          )
        : ''
    }
    ${missingAcceptance.length ? section(`${missingAcceptance.length} without acceptance criteria`, 'They describe work but do not say how the team will know it is done.', `<div class="ask-sources">${some(missingAcceptance)}</div>`) : ''}
    ${oversized.length ? section(`${oversized.length} oversized ${oversized.length === 1 ? 'story' : 'stories'}`, 'Thirteen-point work is a refinement prompt: confirm it fits, or use the reviewed split workflow.', `<div class="ask-sources">${some(oversized)}</div>`) : ''}
    ${dependencyGaps.length ? section(`${dependencyGaps.length} possible dependency ${dependencyGaps.length === 1 ? 'gap' : 'gaps'}`, 'Their text says they wait on or require something, but no blocker is linked.', `<div class="ask-sources">${some(dependencyGaps)}</div>`) : ''}
    ${skillGaps.length ? section(`${skillGaps.length} without recorded skill coverage`, 'Their labels do not match any teammate’s recorded skills. Confirm the labels or add capability before planning.', `<div class="ask-sources">${some(skillGaps)}</div>`) : ''}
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
  const today = projectDay();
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
    `<i class="${kind}" data-left="${at(from).toFixed(2)}%" data-width="${Math.max(0.8, at(to) - at(from)).toFixed(2)}%"></i>`;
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
          <b class="today" data-left="${at(today).toFixed(2)}%"></b>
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

/**
 * What came in from GitHub or Sentry, drafted as stories, waiting for a person;
 * and the backlog check, a click away.
 */
const triagePanel = () => {
  const waiting = state.triage || [];
  const SOURCE = { github: 'GitHub report', sentry: 'Sentry alert' };
  const TYPE = { bug: 'risk', story: 'mint', task: '' };
  const incidentLearning = (item) => {
    if (item.source !== 'sentry') return '';
    const words = new Set(
      `${item.title || ''} ${item.draft?.title || ''} ${item.draft?.description || ''}`
        .toLowerCase()
        .match(/[a-z0-9]{4,}/g)
        ?.filter((word) => !['error', 'failed', 'support', 'with', 'from'].includes(word)) || [],
    );
    const sharesContext = (text) =>
      (
        String(text)
          .toLowerCase()
          .match(/[a-z0-9]{4,}/g) || []
      ).some((word) => words.has(word));
    const relatedStories = allStories().filter((story) =>
      sharesContext(`${story.title} ${story.description || ''} ${(story.labels || []).join(' ')}`),
    );
    const relatedDecisions = state.memories.filter(
      (memory) => memory.kind === 'decision' && sharesContext(memory.summary),
    );
    return `<section class="incident-learning"><header><span>${spark(12)}INCIDENT LEARNING REVIEW</span><b>Blameless evidence pack</b></header><div class="incident-links"><p><small>RELATED WORK</small>${
      relatedStories.length
        ? relatedStories
            .slice(0, 3)
            .map(
              (story) =>
                `<button type="button" data-open-issue="${story.id}">${html(story.title)}</button>`,
            )
            .join('')
        : '<span>No related story found from shared terms.</span>'
    }</p><p><small>PRIOR DECISIONS</small>${
      relatedDecisions.length
        ? relatedDecisions
            .slice(0, 3)
            .map((memory) => `<span>${html(memory.summary)}</span>`)
            .join('')
        : '<span>No matching approved decision found.</span>'
    }</p></div><div class="learning-questions"><b>Review together</b><ul><li>What conditions made the incident possible?</li><li>Which detection or recovery evidence was missing?</li><li>What smallest follow-up would reduce recurrence?</li></ul></div><footer>Arc links context; it does not assign blame or add follow-up work automatically.</footer></section>`;
  };
  return `<section class="card triage-card${waiting.length ? ' triage' : ''}">
    <div class="card-head"><div class="card-title"><i class="tile mint">${icon('bolt', 20)}</i><div><h2>AI triage signals</h2>${waiting.length ? `<p>${waiting.length} ${waiting.length === 1 ? 'report' : 'reports'} from outside the team</p>` : ''}</div></div>${waiting.length ? `<span class="tag mint">${waiting.length} pending</span>` : ''}</div>
    ${
      waiting.length
        ? `<ul class="triage-list">${waiting
            .map((item) => {
              const url = safeExternalUrl(item.url);
              return `<li>
        <p class="triage-top"><span class="triage-source ${html(item.source)}"><i class="dot"></i>${SOURCE[item.source] || html(item.source)}</span>${item.draft?.story_points ? `<span class="triage-points">${icon('psychology', 14)}AI: ${item.draft.story_points} pts</span>` : ''}</p>
        ${
          item.draft
            ? `<b>${html(item.draft.title)}</b><p class="triage-body">${html(plainText(item.draft.description).slice(0, 160))}</p>`
            : `<b>${html(item.title)}</b><p class="muted-note">Drafting a story from it…</p>`
        }
        <div class="triage-actions">${item.draft ? `<span class="tag ${TYPE[item.draft.issue_type] ?? ''}">${html(item.draft.issue_type)}</span>` : ''}${url ? `<a href="${html(url)}" target="_blank" rel="noopener noreferrer">The original</a>` : ''}<button type="button" class="triage-dismiss" data-triage-dismiss="${item.id}">Dismiss</button><button type="button" class="button dark small" data-triage-accept="${item.id}">Review</button></div>
        ${incidentLearning(item)}
      </li>`;
            })
            .join('')}</ul>`
        : '<p class="triage-empty">Nothing waiting. New GitHub issues, unlinked merged pull requests and Sentry errors arrive here once connected in Settings.</p>'
    }
    ${state.backlog.length && !state.tidy ? `<button type="button" class="button wide ai-outline" id="tidy-backlog">${spark(14)}Find duplicates and gaps</button>` : ''}
    <p class="triage-foot">Reports are drafted as they arrive; nothing enters the backlog until accepted.</p>
  </section>`;
};

/** Stories a meeting's notes asked for, ticked to be added to the backlog. */
const notesPanel = () => {
  const drafts = state.fromNotes?.data;
  if (!drafts) return '';
  return `<section class="panel from-notes ai">
    <div class="panel-head"><div><p class="eyebrow">${spark()}Meeting intelligence</p><h2>Decisions, follow-ups and proposed work</h2><p>${drafts.private ? 'Private 1-on-1 review · not shared with the project' : 'Team meeting review'} · nothing applied automatically</p></div><button type="button" class="drawer-close" id="notes-close" aria-label="Close">✕</button></div>
    ${drafts.note ? `<p class="muted-note">${html(drafts.note)}</p>` : ''}
    ${(drafts.decisions || []).length ? `<section class="meeting-findings"><h3>${icon('verified', 18)}Decisions detected</h3><ul>${drafts.decisions.map((decision, index) => `<li>${drafts.private ? '' : `<label class="check"><input type="checkbox" data-meeting-decision="${index}" checked />`}${html(decision)}${drafts.private ? '' : '</label>'}</li>`).join('')}</ul></section>` : ''}
    ${(drafts.follow_ups || []).length ? `<section class="meeting-findings"><h3>${icon('arrow_forward', 18)}Follow-ups detected</h3><ul>${drafts.follow_ups.map((followUp, index) => `<li>${drafts.private ? '' : `<label class="check"><input type="checkbox" data-meeting-follow-up="${index}" checked />`}${html(followUp)}${drafts.private ? '' : '</label>'}</li>`).join('')}</ul></section>` : ''}
    ${!drafts.private && ((drafts.decisions || []).length || (drafts.follow_ups || []).length) ? `<div class="meeting-memory-actions">${drafts.memorySaved ? `<b>${icon('verified', 16)}Selected outcomes saved to decision memory</b>` : '<button type="button" class="button" id="notes-remember">Save selected outcomes to decision memory</button>'}<span>Shared project memory · reviewed items only</span></div>` : ''}
    ${
      drafts.stories.length
        ? `<div class="meeting-story-head"><h3>${icon('fact_check', 18)}Draft stories</h3><span>Tick only the work that belongs in the backlog</span></div><ul class="draft-list">${drafts.stories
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
    <p class="meeting-privacy">${icon('shield', 16)}${drafts.private ? 'Private notes and detected personal discussion are never copied into team stories automatically.' : 'Only explicit work is proposed. Discussion and unsupported inferences are left out.'}</p>
  </section>`;
};

/** Epics, with how far each has got. Picking one narrows the board and the backlog to it. */
const epicsPanel = () => {
  const tiles = state.epics
    .map((epic, index) => {
      const share = epic.points ? Math.round((epic.done_points / epic.points) * 100) : 0;
      const active = state.issueEpic === epic.id;
      const open = epic.stories - epic.done_stories;
      return `<li class="epic-tile${active ? ' active' : ''}">
        <button class="epic-pick" data-filter-epic="${epic.id}" aria-pressed="${active}">
          <span class="epic-tile-top"><span class="tag plain">EPIC-${index + 1}</span><b class="${share ? '' : 'none'}">${share}%</b></span>
          ${epicChip(epic)}
          <small>${open} ${open === 1 ? 'story' : 'stories'} remaining</small>
          <span class="bar" role="img" aria-label="${share}% of its points done"><i data-width="${share}%"></i></span>
          <span class="epic-tile-foot"><span>${epic.done_points} / ${epic.points} pts delivered</span>${epic.finish_if_typical ? `<span class="tag${index ? '' : ' mint'}">${html(shortDate(epic.finish_if_typical))}</span>` : ''}</span>
        </button>
        <button class="epic-delete" data-delete-epic="${epic.id}" aria-label="Delete ${html(epic.name)}">${icon('close', 16)}</button>
      </li>`;
    })
    .join('');
  const timeline = epicTimeline();
  return `<section class="card epics">
    <div class="card-head"><div class="card-title"><i class="tile">${icon('flag', 20)}</i><div><h2>Active epics roadmap &amp; timelines</h2><p>${tiles ? 'Pick one to see only its stories' : 'Group stories into larger pieces of work, and see how far each has got'}</p></div></div>${state.issueEpic !== 'all' ? '<button type="button" class="pill-button" data-clear-filters>Show every epic</button>' : ''}</div>
    ${tiles ? `<ul class="epic-tiles">${tiles}</ul>` : ''}
    ${timeline ? `<details class="timeline-more"><summary>${icon('date_range', 16)}Timeline</summary>${timeline}</details>` : ''}
    <form class="epic-form" id="epic-form"><input name="name" maxlength="80" placeholder="New epic, e.g. Payments" aria-label="New epic name" required /><button class="button small" type="submit">${icon('add', 16)}Add epic</button></form>
  </section>`;
};

export const backlog = () => {
  const sprint = activeSprint();
  const points = state.backlog.reduce((sum, issue) => sum + Number(issue.points || 0), 0);
  const query = state.issueQuery.toLowerCase();
  const narrowed = state.issueEpic !== 'all' || state.issueLabel !== 'all' || Boolean(query);
  const matching = state.backlog.filter(
    (issue) =>
      filtered(issue) &&
      (!query ||
        issue.title.toLowerCase().includes(query) ||
        (issue.description || '').toLowerCase().includes(query)),
  );
  const total = Math.max(state.backlogTotal || 0, state.backlog.length);
  const backlogStatus = state.backlogError
    ? `<section class="card business-notice" role="alert"><p>${html(state.backlogError)}${state.backlogLoaded ? ' Showing the last loaded backlog.' : ''}</p><button type="button" class="button small" data-backlog-retry>Retry backlog</button></section>`
    : state.backlogLoading
      ? `<p class="muted-note" role="status">${state.backlogLoaded ? 'Refreshing backlog… Showing the last loaded stories.' : 'Loading backlog stories…'}</p>`
      : !state.backlogLoaded
        ? '<p class="muted-note" role="status">Backlog has not loaded yet.</p>'
        : '';
  const shown = state.backlog.length;
  const estimated = state.backlog.filter((issue) => Number(issue.points) > 0).length;
  const coverage = shown ? Math.round((estimated / shown) * 100) : 0;
  const forecast = state.forecast;
  const triage = state.triage || [];
  const labels = [
    ...new Set([
      ...state.backlog.flatMap((issue) => issue.labels || []),
      ...(state.issueLabel === 'all' ? [] : [state.issueLabel]),
    ]),
  ].sort();
  // A page of the ranked list at a time, as the design lays it out.
  const pages = Math.max(1, Math.ceil(matching.length / BACKLOG_ROWS));
  const page = Math.min(Math.max(0, state.backlogPage || 0), pages - 1);
  const rows = matching
    .slice(page * BACKLOG_ROWS, (page + 1) * BACKLOG_ROWS)
    .map((issue) => {
      const owner = state.members.find((member) => member.id === issue.assignee);
      const epic = state.epics.find((item) => item.id === issue.epicId);
      const key = issue.number ? `${state.project?.key || ''}-${issue.number}` : '—';
      return `<div class="backlog-row" data-issue="${issue.id}" draggable="true">
      <span class="rank">${icon('drag_indicator', 18)}<b>#${state.backlog.indexOf(issue) + 1}</b></span>
      <span class="key">${html(key)}</span>
      <button class="backlog-title" id="open-${issue.id}" data-open-issue="${issue.id}" aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown" title="Drag, or Alt+↑ / Alt+↓, to rank"><strong>${html(issue.title)}</strong></button>
      <span class="backlog-epic">${epic ? epicChip(epic) : ''}</span>
      <span class="estimate${issue.points ? '' : ' none'}"${issue.points ? '' : ' title="Not estimated"'}>${issue.points || '—'}</span>
      <span class="backlog-type">${priorityChip(issue.priority)}</span>
      <span class="backlog-owner">${owner ? `${face(owner)}${html(owner.name.split(' ')[0])} ${html((owner.name.split(' ')[1] || '').slice(0, 1))}${owner.name.split(' ')[1] ? '.' : ''}` : `${icon('person', 18)}<em>Unassigned</em>`}</span>
      <span class="backlog-actions"><button class="icon-button" data-to-sprint="${issue.id}"${state.sprints.length && !sprint.closed_at ? '' : ' disabled'} title="${sprint.closed_at || !state.sprints.length ? 'No open sprint to move it into' : `Move to ${html(sprint.name)}`}" aria-label="Move ${html(issue.title)} to the sprint">${icon('playlist_add', 18)}</button><button class="icon-button danger" data-drop-issue="${issue.id}" title="Delete story" aria-label="Delete ${html(issue.title)}">${icon('delete', 18)}</button></span>
    </div>`;
    })
    .join('');

  const preview = state.importPreview
    ? `<section class="panel import-preview">
      <div class="panel-head"><div><h2>${state.importPreview.rows.length} ${state.importPreview.rows.length === 1 ? 'story' : 'stories'} ready to import</h2><p>Nothing is written until you accept. Open work enters the backlog; safely dated finished work returns to its sprint history.</p></div></div>
      ${state.importPreview.warnings.length ? `<ul class="review-record">${state.importPreview.warnings.map((warning) => `<li>${html(warning)}</li>`).join('')}</ul>` : ''}
      <ul class="review-record">${state.importPreview.rows
        .slice(0, 12)
        .map(
          (row) =>
            `<li>${html(row.title)} <small>${row.story_points} pts · ${html(row.issue_type)}${row.completed_on ? ` · done ${html(row.completed_on)} in ${html(row.sprint_name)}` : ''}${row.assignee_name ? ` · ${html(row.assignee_name)}` : ''}${row.labels?.length ? ` · ${row.labels.map((label) => `#${html(label)}`).join(' ')}` : ''}</small></li>`,
        )
        .join(
          '',
        )}${state.importPreview.rows.length > 12 ? `<li class="muted-note">and ${state.importPreview.rows.length - 12} more</li>` : ''}</ul>
      <div class="plan-actions">${state.importPreview.rows.length ? '<button class="button dark" id="import-accept">Import them</button>' : ''}<button class="button" id="import-cancel">Cancel</button></div>
    </section>`
    : '';
  // Pages of what is loaded; past the last one, the next page of the server's.
  const nearby = Array.from({ length: pages }, (_, n) => n).filter(
    (n) => Math.abs(n - page) <= 2 || n === 0 || n === pages - 1,
  );
  // One page of stories needs no pager, and none needs one even less.
  const more =
    pages <= 1 && shown >= total
      ? ''
      : `<nav class="pager" aria-label="Backlog pages"><button class="pager-button" data-backlog-page="${page - 1}"${page ? '' : ' disabled'} aria-label="Previous page">${icon('chevron_left', 18)}</button>${nearby
          .map(
            (n, index) =>
              `${index && n - nearby[index - 1] > 1 ? '<span class="pager-gap">…</span>' : ''}<button class="pager-button${n === page ? ' active' : ''}" data-backlog-page="${n}"${n === page ? ' aria-current="page"' : ''}>${n + 1}</button>`,
          )
          .join('')}${
          page === pages - 1 && shown < total
            ? `<button class="pager-button" id="backlog-more" aria-label="Load the next ${Math.min(BACKLOG_PAGE, total - shown)} stories">${icon('chevron_right', 18)}</button>`
            : `<button class="pager-button" data-backlog-page="${page + 1}"${page < pages - 1 ? '' : ' disabled'} aria-label="Next page">${icon('chevron_right', 18)}</button>`
        }</nav>`;
  const stats = `<div class="stat-cards titled">${[
    statCard({
      title: 'Total backlog work',
      value: total,
      unit: total === 1 ? 'story' : 'stories',
      sub:
        shown < total
          ? `${total} stories. Showing the first ${shown}.`
          : `${total} ${total === 1 ? 'story' : 'stories'}, ${points} points collected.`,
      hero: true,
    }),
    statCard({
      title: 'Estimated stories',
      value: shown ? `${coverage}%` : '—',
      unit: shown ? 'coverage' : '',
      sub: !shown
        ? 'No stories in the backlog yet'
        : shown - estimated
          ? `Only ${shown - estimated} unestimated ${shown - estimated === 1 ? 'story' : 'stories'} left`
          : 'Every story has an estimate',
      extra: `<p class="card-meter"><span class="bar"><i data-width="${coverage}%"></i></span><b>${estimated}/${shown}</b></p>`,
    }),
    statCard({
      title: 'Forecasted completion',
      value: forecast?.sprints_if_typical ?? '—',
      unit: forecast?.sprints_if_typical
        ? forecast.sprints_if_typical === 1
          ? 'sprint'
          : 'sprints'
        : '',
      sub: forecast?.finish_if_typical
        ? `Around ${html(shortDate(forecast.finish_if_typical))}, at the usual pace`
        : // Say why there is no date: the forecast's own reason, not a generic one.
          forecast?.caveats?.length
          ? html(forecast.caveats[forecast.caveats.length - 1])
          : 'Needs a finished sprint to say',
      chip: forecast?.average_velocity
        ? `${icon('speed', 14)}Velocity: ${forecast.average_velocity} pts / sprint`
        : '',
      chipTone: 'soft',
      view: 'analytics',
    }),
    statCard({
      title: 'AI triage queue',
      value: triage.length,
      unit: 'incoming',
      sub: 'From GitHub and Sentry',
      chip: triage.length ? '<i class="dot"></i>Action required' : '',
      view: 'settings',
    }),
  ].join('')}</div>`;
  return `${head(
    'Backlog &amp; Epics',
    'Work waiting to be scheduled',
    'Ranked story pool, drafted stories, and when each epic is likely delivered.',
    `${isLead() ? `<button class="button" type="button" id="import-csv">${icon('upload_file', 18)}Import Jira/Trello CSV</button>` : ''}<button class="button ai-outline" type="button" id="stories-from-notes">${icon('auto_awesome', 18)}Draft from notes (AI)</button><button class="button dark" id="new-backlog-issue">${icon('add', 18)}Add story</button>`,
  )}
    ${backlogStatus}
    ${stats}
    ${preview}
    ${notesPanel()}
    ${tidyPanel()}
    <section class="card backlog-table">
      <div class="board-tools">
        <label class="search-pill">${icon('search', 18)}<input id="issue-search" value="${html(state.issueQuery)}" placeholder="Filter stories…" aria-label="Filter stories by keyword" /></label>
        ${
          state.epics.length
            ? `<label class="filter-pill"><span class="sr-only">Epic</span><select id="issue-epic" aria-label="Epic"><option value="all">Epic: All epics</option><option value="none"${state.issueEpic === 'none' ? ' selected' : ''}>No epic</option>${state.epics
                .map(
                  (epic) =>
                    `<option value="${epic.id}"${state.issueEpic === epic.id ? ' selected' : ''}>${html(epic.name)}</option>`,
                )
                .join('')}</select></label>`
            : ''
        }
        ${
          labels.length
            ? `<label class="filter-pill"><span class="sr-only">Label</span><select id="issue-label" aria-label="Label"><option value="all">Label: Any</option>${labels
                .map(
                  (label) =>
                    `<option${state.issueLabel === label ? ' selected' : ''}>${html(label)}</option>`,
                )
                .join('')}</select></label>`
            : ''
        }
        <span class="filter-pill static">${icon('swap_vert', 18)}Rank / priority</span>
        <span class="tools-count">${state.sprints.length && !sprint.closed_at ? `<span class="tag">${html(sprint.name)}: ${sprint.commitment} pts committed</span>` : '<span class="tag">No open sprint</span>'}</span>
        ${state.sprints.length && !sprint.closed_at ? `<button class="button ai-outline" id="plan-from-backlog">${icon('playlist_add', 18)}Commit to sprint</button>` : isLead() ? `<button class="button ai-outline" id="new-sprint">${icon('add', 18)}New sprint</button>` : ''}
      </div>
      ${
        rows
          ? `<div class="backlog-list"><div class="backlog-head" aria-hidden="true"><span>Rank</span><span>Key</span><span>Story title</span><span>Epic</span><span>Estimate</span><span>Priority</span><span>Assignee</span><span>Actions</span></div>${rows}</div>`
          : state.backlogError || !state.backlogLoaded
            ? '<div class="chart-empty" role="status">Backlog stories are unavailable until the list loads.</div>'
            : narrowed && state.backlog.length
              ? '<div class="chart-empty">No backlog stories match these filters.</div>'
              : '<div class="chart-empty">Nothing waiting. Stories you add without a sprint collect here, and unfinished work returns here when a sprint closes.</div>'
      }
      <div class="backlog-foot"><p>Showing ${Math.min(BACKLOG_ROWS, matching.length - page * BACKLOG_ROWS)} of ${narrowed ? matching.length : total} ${total === 1 ? 'story' : 'stories'}${narrowed ? ` <button class="link" id="clear-filters">Show everything</button>` : ''}${state.sprints.length && !sprint.closed_at ? ` <span class="sep">•</span> <b>${html(sprint.name)} has ${sprint.commitment} pts committed</b>` : ''}</p>${more}</div>
    </section>
    <div class="split-grid backlog-top">${epicsPanel()}${triagePanel()}</div>
    ${issuePanel()}`;
};

export const BACKLOG_ROWS = 5;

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

/** Capsules of how much was written each of the last seven days. */
const journalRhythm = (today) => {
  const [year, month, day] = today.split('-').map(Number);
  const days = Array.from({ length: 7 }, (_, back) =>
    localDay(new Date(year, month - 1, day - 6 + back)),
  );
  const count = (iso) => state.journal.filter((entry) => entry.day === iso).length;
  const peak = Math.max(1, ...days.map(count));
  const best = days.reduce((top, iso) => (count(iso) > count(top) ? iso : top), days[0]);
  return `<div class="day-bars journal-bars" role="img" aria-label="Entries written each of the last seven days">${days
    .map((iso) => {
      const n = count(iso);
      const weekday = new Date(`${iso}T00:00:00`).getDay();
      const future = iso > today;
      const quiet = !n && (weekday === 0 || weekday === 6);
      return `<div class="day${iso === today ? ' today' : ''}${!n && !quiet ? ' ahead' : ''}${quiet ? ' quiet' : ''}${n && iso === best && !future ? ' peak' : ''}" title="${html(iso)}: ${n} ${n === 1 ? 'entry' : 'entries'}">${n && iso === best ? `<span class="day-value">${n} ${n === 1 ? 'entry' : 'entries'}</span>` : ''}<span class="capsule"><i data-height="${n ? Math.max(12, Math.round((n / peak) * 100)) : 30}%"></i></span><small>${new Date(`${iso}T00:00:00`).toLocaleDateString(undefined, { weekday: 'narrow' })}</small></div>`;
    })
    .join('')}</div>`;
};

/** Working days in a row, back from today, with something written. */
const journalStreak = (today) => {
  const written = new Set(state.journal.map((entry) => entry.day));
  const [year, month, day] = today.split('-').map(Number);
  let streak = 0;
  for (let back = written.has(today) ? 0 : 1; back < 90; back += 1) {
    const date = new Date(year, month - 1, day - back);
    if (date.getDay() === 0 || date.getDay() === 6) continue;
    if (!written.has(localDay(date))) break;
    streak += 1;
  }
  return streak;
};

const journal = (tabs) => {
  const today = projectDay();
  const missing = unwrittenDays();
  const suggestions = journalSuggestions();
  const days = [];
  for (const entry of state.journal) {
    const last = days.at(-1);
    if (last?.day === entry.day) last.entries.push(entry);
    else days.push({ day: entry.day, entries: [entry] });
  }
  const written = new Set(state.journal.map((entry) => entry.day));
  const [year, month, day] = today.split('-').map(Number);
  const working = [];
  for (let back = 0; working.length < 21 && back < 40; back += 1) {
    const date = new Date(year, month - 1, day - back);
    if (date.getDay() % 6) working.push(localDay(date));
  }
  const coveredDays = working.filter((iso) => written.has(iso)).length;
  const mine = recentWork().filter(
    (issue) => issue.assignee === state.user?.id && issue.status === 'done',
  );
  const minePoints = mine.reduce((sum, issue) => sum + Number(issue.points || 0), 0);
  const shared = state.journal.filter((entry) => entry.shared !== false).length;
  const sprintMine = state.issues.filter((issue) => issue.assignee === state.user?.id);
  const pts = (status) =>
    sprintMine
      .filter((issue) => issue.status === status)
      .reduce((sum, issue) => sum + Number(issue.points || 0), 0);
  const [done, moving, todo] = [pts('done'), pts('in_progress'), pts('todo')];
  const total = done + moving + todo;
  const share = total ? Math.round((done / total) * 100) : 0;
  const r = 100;
  const length = Math.PI * r;
  const path = `M 20 120 A ${r} ${r} 0 0 1 220 120`;
  const arc = (from, part, kind) =>
    part
      ? `<path class="${kind}" d="${path}" pathLength="${length}" stroke-dasharray="${Math.max(0, (part / total) * length - 4)} ${length}" stroke-dashoffset="${-(from / total) * length}" />`
      : '';
  const talking = state.journal.slice(0, 3);
  const meeting = nextMeeting(state.user?.id);
  const stamp = (entry) =>
    entry.created_at
      ? new Date(entry.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      : '';
  return `${head(
    'Work Journal',
    'What you got done',
    'Log what you did each day. Your 1-on-1 reviews are written from it; lines you share also appear in the team’s standup.',
    `<button class="button dark" type="button" id="journal-focus">${icon('add', 18)}Add work entry</button><button class="button" type="button" id="journal-copy">${icon('content_copy', 18)}Copy for 1-on-1</button>`,
  )}
  ${tabs}
  <div class="stat-cards titled all">${[
    statCard({
      title: 'Journal streak',
      value: journalStreak(today),
      unit: journalStreak(today) === 1 ? 'day' : 'days',
      chip: `${icon('arrow_upward', 14)}${coveredDays} / ${working.length} working days (${Math.round((coveredDays / Math.max(1, working.length)) * 100)}%)`,
      hero: true,
    }),
    statCard({
      title: 'Stories delivered',
      value: mine.length,
      note: `${icon('arrow_upward', 14)}${minePoints} story points finished`,
      view: 'work',
    }),
    statCard({
      title: 'Next 1-on-1 review',
      value: meeting
        ? html(meetingTime(meeting.at).replace(/^(Today|Tomorrow), /, ''))
        : 'Not booked',
      small: true,
      note: meeting
        ? `<i class="dot mint"></i>${html(meetingTime(meeting.at).split(',')[0])} with ${html(state.members.find((person) => person.id === meeting.booked_by)?.name || 'your lead')}${meeting.where ? ` · ${html(meeting.where)}` : ''}`
        : 'Your lead books it from 1-on-1 Reviews',
    }),
    statCard({
      title: 'Shared to standup',
      value: `${state.journal.length ? Math.round((shared / state.journal.length) * 100) : 0}%`,
      note: `${icon('auto_awesome', 14)}${shared} of ${state.journal.length} lines, last 30 days`,
      view: 'standup',
    }),
  ].join('')}</div>
  ${
    missing.length
      ? `<div class="journal-nudge"><p>${icon('edit_note', 20)}Nothing written for ${html(
          missing.map(shortDay).join(missing.length === 2 ? ' or ' : ', '),
        )} yet.</p>${missing
          .map(
            (iso) =>
              `<button type="button" class="button small" data-journal-day="${iso}">Write up ${html(shortDay(iso))}</button>`,
          )
          .join('')}</div>`
      : ''
  }
  <div class="split-grid">
    <div class="stack">
      <section class="card"><div class="card-head"><div><h2>Journal rhythm</h2><p>Entries written each of the last seven days</p></div><span class="tag">This week</span></div>${journalRhythm(today)}<p class="legend chart-legend"><span><i class="done"></i>Written</span><span><i class="ahead"></i>Nothing written</span><span><i class="today"></i>Today</span><span><i class="weekend"></i>Weekend</span></p></section>
      <section class="card journal-panel">
        <div class="card-head"><div class="card-title"><i class="tile soft">${icon('edit_note', 20)}</i><h2>Quick work entry</h2></div><span class="tag">Markdown supported</span></div>
        <form id="journal-form" class="journal-form">
          <textarea id="journal-text" rows="4" maxlength="12000" aria-label="What you got done, one thing per line" placeholder="One thing per line&#10;Fixed the flaky checkout test&#10;Reviewed Grace's billing PR">${html(state.journalDraft)}</textarea>
          <div class="journal-row">
            <label class="journal-share"><input type="checkbox" id="journal-shared"${state.journalShared ? ' checked' : ''} /> Share to team standup <small>(untick for 1-on-1 only)</small></label>
            <label class="journal-day-field"><span class="sr-only">Day</span><input type="date" id="journal-day" value="${state.journalDay || today}" max="${today}" required /></label>
            <button class="button dark small" type="submit" ${state.journalSaving ? 'disabled' : ''}>${icon('send', 16)}${state.journalSaving ? 'Saving…' : 'Post entry'}</button>
          </div>
          <!-- Below the actions, so a draft notice appearing mid-typing never
               moves Post or puts Discard where Post was. -->
          <div id="journal-draft-status">${journalDraftNotice()}</div>
        </form>
      </section>
      ${
        suggestions.length
          ? `<section class="card journal-suggestions"><div class="card-head"><div class="card-title"><i class="live-dot on"></i><h2>Finished on the board, not in your journal</h2></div><span class="tag mint">${suggestions.length} pending review</span></div><ul class="suggestion-tiles">${suggestions
              .map(
                (issue) =>
                  `<li><p class="suggestion-top"><b>${issue.number ? `${html(state.project?.key || '')}-${issue.number}` : 'Story'}${issue.pullRequests?.[0] ? ` • Merged PR #${issue.pullRequests[0].number}` : ' • Done'}</b><span class="tag">${issue.points} pts</span></p><strong>${html(issue.title)}</strong><p class="suggestion-foot"><small>Finished ${html(shortDay(issue.completedOn))}</small><button type="button" class="link-danger" data-suggest-dismiss="${issue.id}">Dismiss</button><button type="button" class="button dark small" data-suggest-add="${issue.id}">+ Add to journal</button></p></li>`,
              )
              .join('')}</ul></section>`
          : ''
      }
      <section class="card journal-stream">
        <div class="card-head"><div class="card-title"><h2>Recent journal stream</h2><span class="tag">Last 30 days</span></div><p>Today • ${html(dayLabel(today))}</p></div>
        ${
          days.length
            ? `<div class="journal-days">${days
                .map(
                  (
                    { day: iso, entries },
                    index,
                  ) => `${index === 5 ? `<details class="older-days"><summary>${days.length - 5} earlier ${days.length - 5 === 1 ? 'day' : 'days'}</summary>` : ''}<section class="journal-day">
              <h3>${html(dayLabel(iso))}<small>${entries.length} ${entries.length === 1 ? 'thing' : 'things'}</small></h3>
              <ul>${entries
                .map(
                  (entry) =>
                    `<li>${icon('check', 18)}<div class="journal-line"><span>${html(entry.text)}</span></div><em class="tag${entry.shared === false ? ' watch' : ' mint'}">${entry.shared === false ? 'Kept private' : 'Standup shared'}</em><small class="entry-time">${stamp(entry)}</small><button class="icon-button danger" data-unlog="${entry.id}" aria-label="Remove: ${html(entry.text)}">${icon('delete', 18)}</button></li>`,
                )
                .join('')}</ul>
            </section>`,
                )
                .join('')}${days.length > 5 ? '</details>' : ''}</div>`
            : '<div class="chart-empty">Nothing in the last 30 days. At review time it is the difference between remembering five things and remembering all of them.</div>'
        }
      </section>
    </div>
    <div class="stack">
      <section class="card brief-card">
        <div class="card-head"><div><h2>1-on-1 review brief</h2><p>From your journal and your stories this sprint</p></div><button type="button" class="icon-button" data-view="memory" data-memory-tab="reviews" aria-label="Open reviews">${icon('refresh', 20)}</button></div>
        <div class="gauge"><svg viewBox="0 0 240 132" role="img" aria-label="${share}% of your sprint points done"><path class="track" d="${path}" />${total ? arc(0, done, 'done') + arc(done, moving, 'moving') + arc(done + moving, todo, 'todo') : ''}</svg><p><strong>${share}%</strong><span>Sprint alignment</span></p></div>
        <p class="gauge-key"><span class="strong"><i class="done"></i>Delivered (${done} pts)</span><span><i class="moving"></i>In progress (${moving} pts)</span><span class="quiet"><i class="todo"></i>To do (${todo} pts)</span></p>
        <p class="brief-label">Key talking points</p>
        ${talking.length ? `<ul class="talking-points">${talking.map((entry) => `<li>${icon('verified', 18)}<p><b>${html(shortDay(entry.day))}:</b> ${html(entry.text)}</p></li>`).join('')}</ul>` : '<p class="muted-note">Your latest journal lines appear here, ready for the conversation.</p>'}
        <div class="brief-actions"><button type="button" class="button dark" data-view="memory" data-memory-tab="reviews">Write my review</button><button type="button" class="button" id="journal-copy-brief">Copy markdown</button></div>
      </section>
      <section class="timer-card standup-sync">
        <div class="timer-head"><p>Daily standup sync</p>${state.integrations?.slack_connected ? '<span class="timer-key">Slack</span>' : ''}</div>
        <p class="timer-kicker">Next auto-broadcast</p>
        <p class="sync-time${state.project?.standup_post_time ? '' : ' unset'}">${state.project?.standup_post_time ? html(state.project.standup_post_time) : 'Not scheduled'}</p>
        <p class="timer-kicker">${state.project?.standup_post_time ? 'Your shared lines go out with the team’s standup.' : 'Set a time in Settings to post the standup to Slack.'}</p>
        <button type="button" class="timer-log wide" data-view="standup">${icon('forum', 18)}Preview the standup</button>
      </section>
    </div>
  </div>`;
};

/** A small half-circle gauge, shared by the review and journal cards. */
const halfGauge = (share, label, parts = null) => {
  const r = 100;
  const length = Math.PI * r;
  const path = `M 20 120 A ${r} ${r} 0 0 1 220 120`;
  const arcs = (parts || [[share, 'done']]).reduce(
    (out, [part, kind]) => ({
      from: out.from + part,
      html:
        out.html +
        (part
          ? `<path class="${kind}" d="${path}" pathLength="${length}" stroke-dasharray="${Math.max(0, (part / 100) * length - 4)} ${length}" stroke-dashoffset="${-(out.from / 100) * length}" />`
          : ''),
    }),
    { from: 0, html: '' },
  ).html;
  return `<div class="gauge"><svg viewBox="0 0 240 132" role="img" aria-label="${share}% ${html(label)}"><path class="track" d="${path}" />${arcs}</svg><p><strong>${share}%</strong><span>${label}</span></p></div>`;
};

/** When a meeting is, the way people say it: "Today, 3:30 PM" or "Thu 2 Oct, 11:00 AM". */
const meetingTime = (iso) => {
  const at = new Date(iso);
  const day = localDay(at);
  const today = projectDay();
  const tomorrow = localDay(new Date(Date.now() + 86400000));
  const time = at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return `${day === today ? 'Today' : day === tomorrow ? 'Tomorrow' : at.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })}, ${time}`;
};

/** Someone's next booked one-to-one, if there is one. */
export const nextMeeting = (memberId) =>
  state.oneOnOnes.find((meeting) => meeting.member_id === memberId);

/** The session clock's reading, as hours:minutes:seconds. */
export const sessionTime = () => {
  const { startedAt, elapsed } = state.sessionClock;
  const seconds = Math.floor((elapsed + (startedAt ? Date.now() - startedAt : 0)) / 1000);
  return [Math.floor(seconds / 3600), Math.floor((seconds % 3600) / 60), seconds % 60]
    .map((part) => String(part).padStart(2, '0'))
    .join(':');
};

/** The whole team's period: totals, sprints, remarks, and everyone's counts. */
const teamReview = (review) => {
  const delivered = review.sprints.reduce((sum, sprint) => sum + sprint.delivered, 0);
  const committed = review.sprints.reduce((sum, sprint) => sum + sprint.committed, 0);
  const written = review.generated_by !== 'rules';
  const days = review.people.reduce((sum, person) => sum + person.days_logged, 0);
  const possible = review.people.reduce((sum, person) => sum + person.working_days, 0);
  const continuity = possible ? Math.round((days / possible) * 100) : 0;
  const roster = review.people
    .map((person) => {
      const member = state.members.find((item) => item.id === person.member_id);
      const share = person.working_days
        ? Math.round((person.days_logged / person.working_days) * 100)
        : 0;
      return `<article class="card roster-card">
        <div class="standup-who">${face(member, 'large', person.member_name)}<div><p><strong>${html(person.member_name)}</strong>${member?.role ? `<span class="tag">${html(member.role)}</span>` : ''}</p><small class="${nextMeeting(person.member_id) ? 'scheduled' : ''}">${nextMeeting(person.member_id) ? `${icon('alarm', 16)}Scheduled: ${html(meetingTime(nextMeeting(person.member_id).at))}${nextMeeting(person.member_id).where ? ` · ${html(nextMeeting(person.member_id).where)}` : ''}` : `${person.leave_days} ${person.leave_days === 1 ? 'day' : 'days'} of leave · ${person.hours_logged}h logged`}</small></div>${member ? `<button type="button" class="button dark small" data-review-person="${member.id}">${icon('fact_check', 16)}Prep brief</button>` : ''}</div>
        <div class="roster-stats"><div><span>Stories delivered</span><b>${person.stories_completed} <small>(${person.points_completed} pts)</small></b></div><div><span>Journal consistency</span><p><span class="bar"><i data-width="${share}%"></i></span><b>${share}%</b></p></div><div><span>Journal entries</span><b>${person.entries_logged}</b></div></div>
      </article>`;
    })
    .join('');
  return `<div class="stat-cards">${[
    statCard({
      title: 'Stories finished',
      value: review.stories_completed,
      unit: 'stories',
      chip: `${review.points_completed} points`,
      hero: true,
    }),
    statCard({
      title: review.sprints.length === 1 ? 'Sprint ended' : 'Sprints ended',
      value: review.sprints.length,
      note: committed ? `${delivered} of ${committed} points delivered` : 'none in this period',
    }),
    statCard({
      title: 'Journal continuity',
      value: `${continuity}%`,
      chip: `${icon('verified', 14)}${days} / ${possible} days`,
      note: 'Days written',
    }),
    statCard({
      title: 'Hours logged',
      value: review.hours_logged,
      unit: 'h',
      note: `${review.people.length} people, counted never ranked`,
    }),
  ].join('')}</div>
  <div class="split-grid">
    <div class="stack">
      <div class="section-head"><h2>Team roster reviews</h2><p>Individual records for ${html(review.period)}, ${html(review.start)} to ${html(review.end)}</p></div>
      ${roster}
    </div>
    <div class="stack">
      <section class="card panel review-panel">
        <div class="card-head"><div class="card-title"><i class="tile soft">${icon('hub', 20)}</i><div><h2>Team delivery &amp; growth synthesis</h2><p>${written ? `Written by ${html(review.generated_by)}` : 'Counted from the record'}</p></div></div></div>
        <p class="review-summary">${html(review.summary)}</p>
        ${written ? `<div class="synthesis"><div><h3>${icon('rocket_launch', 18)}Delivery</h3><p>${html(review.delivery)}</p></div><div><h3>${icon('handshake', 18)}Working together</h3><p>${html(review.collaboration)}</p></div></div>${review.highlights.length ? `<h3>Highlights</h3><ul class="review-highlights">${review.highlights.map((item) => `<li>${html(item)}</li>`).join('')}</ul>` : ''}` : ''}
        ${review.sprints.length ? `<ul class="review-record">${review.sprints.map((sprint) => `<li>${html(sprint.name)}: ${sprint.delivered} of ${sprint.committed} points</li>`).join('')}</ul>` : ''}
        <p class="rule-note">${icon('info', 18)}${written ? 'Check it against the record before relying on it.' : 'Written remarks need a model to be configured. Everything counted is here.'} People are counted, never ranked against each other.</p>
      </section>
    </div>
  </div>`;
};

/**
 * Quarter, half and year reviews, written from the journal and the board.
 *
 * A lead can open anyone's; everyone else only their own.
 */
const reviews = (tabs) => {
  const lead = isManager();
  const scoped = state.project?.access_policy === 2;
  const groups = periodOptions();
  // The quarter so far, not the next one listed above it.
  const period = state.reviewPeriod || groups[0][1][1][0];
  // The server's rule: with manager-only access the team review covers your
  // direct reports, so a manager with none has no team review to open.
  const teamReview =
    lead &&
    (!scoped ||
      state.members.some(
        (person) =>
          person.id !== state.user?.id &&
          state.project.reporting_lines?.[person.id] === state.user?.id,
      ));
  const selected = state.reviewMember || state.user?.id;
  const member =
    (selected === 'team' && teamReview) || (selected !== 'team' && canReview(selected))
      ? selected
      : state.user?.id;
  const review = state.review;
  if (
    review &&
    (review.member_id
      ? !canReview(review.member_id)
      : !lead || review.people?.some((person) => !canReview(person.member_id)))
  )
    return `${tabs}<section class="card"><h2>This review is no longer available</h2><p>Your role or reporting relationship changed. Choose your own review or an assigned direct report.</p></section>`;
  const controls = `${
    teamReview
      ? `<div class="segmented small" role="group" aria-label="Whose review"><button type="button" data-review-mode="team" class="${member === 'team' ? 'active' : ''}">${scoped ? 'My direct reports' : 'Team review (lead view)'}</button><button type="button" data-review-mode="person" class="${member === 'team' ? '' : 'active'}">Individual 1-on-1</button></div>`
      : ''
  }${
    lead
      ? `<label class="filter-pill">${icon('person_search', 18)}<span class="sr-only">Person</span><select id="review-member" aria-label="Person">${teamReview ? `<option value="team"${member === 'team' ? ' selected' : ''}>Whole team</option>` : ''}${state.members
          .filter((person) => canReview(person.id))
          .map(
            (person) =>
              `<option value="${person.id}"${person.id === member ? ' selected' : ''}>${html(person.name)}</option>`,
          )
          .join('')}</select></label>`
      : ''
  }<label class="filter-pill">${icon('calendar_today', 18)}<span class="sr-only">Period</span><select id="review-period" aria-label="Period">${groups
    .map(
      ([label, options]) =>
        `<optgroup label="${label}">${options
          .map(
            ([value, name]) =>
              `<option value="${value}"${value === period ? ' selected' : ''}>${name}</option>`,
          )
          .join('')}</optgroup>`,
    )
    .join(
      '',
    )}</select></label>${review ? `<button class="button" type="button" id="copy-review">${icon('content_copy', 18)}Export plain text</button>` : ''}<button class="button ai-outline" id="write-review"${state.reviewing ? ' disabled' : ''}>${icon('auto_awesome', 18)}${state.reviewing ? 'Reading the record…' : 'Write review'}</button><button class="button dark" type="button" id="schedule-one">${icon('add', 18)}Schedule 1-on-1</button>`;

  const intro = head(
    '1-on-1 Reviews',
    'Reviews',
    lead
      ? 'A quarter, half or year of anyone’s work, for a one-to-one: written from their journal, the stories they finished, their hours and their leave.'
      : 'A quarter, half or year of your work, for your one-to-one. Only you and your assigned manager can open it.',
    controls,
    { eyebrow: 'Engineering leadership · Work journal synthesis', className: 'reviews-head' },
  );
  const person = member !== 'team';
  const me = member === state.user?.id;
  const periodName = (value) =>
    groups.flatMap(([, options]) => options).find(([key]) => key === value)?.[1] || value;
  const goals = state.goals.filter((goal) => goal.period === period);
  const goalsPanel = person
    ? `<section class="card goals-panel">
      <div class="card-head"><div class="card-title"><i class="tile soft">${icon('flag', 20)}</i><div><h2>Goals for ${html(periodName(period).replace(/ \((so far|next)\)$/, ''))}</h2><p>${me ? 'What you mean to do this period.' : 'What they mean to do this period.'} Reviews report against each one.</p></div></div></div>
      ${goals.length ? `<ul class="goal-list">${goals.map((goal) => `<li>${icon('star', 18)}<span>${html(goal.text)}</span><button class="icon-button danger" data-drop-goal="${goal.id}" aria-label="Remove goal: ${html(goal.text)}">${icon('close', 16)}</button></li>`).join('')}</ul>` : '<p class="muted-note">No goals set for this period.</p>'}
      <form id="goal-form" class="memory-ask-form"><input id="goal-text" maxlength="280" autocomplete="off" aria-label="New goal" placeholder="Own the billing service end to end" /><button class="button" type="submit">${icon('add', 16)}Add goal</button></form>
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
  const who = person ? state.members.find((item) => item.id === member) || state.user : null;
  if (!review) {
    return `${intro}${tabs}
    <div class="stat-cards">${[
      statCard({
        title: 'Saved reviews',
        value: state.savedReviews.length,
        unit: person ? `for ${html((who?.name || '').split(' ')[0])}` : '',
        note: 'Kept for the one-to-one',
        hero: true,
      }),
      statCard({ title: 'Goals this period', value: goals.length, note: html(periodName(period)) }),
      statCard({
        title: 'Journal continuity',
        value: `${Math.min(100, Math.round((new Set(state.journal.map((entry) => entry.day)).size / 21) * 100))}%`,
        note: 'Your last 30 days',
      }),
      statCard({
        title: 'AI mode',
        value: usesAI() ? 'AI' : 'Rules',
        note: 'Writes the remarks',
        view: 'settings',
      }),
    ].join('')}</div>
    <div class="split-grid"><div class="stack">${past}<div class="chart-empty">${icon('history_edu', 28)}<span>Pick a period and write the review. Nothing is judged from the numbers alone.</span>${state.reviewing ? '' : `<button class="button dark" type="button" data-write-review>Write review</button>`}</div></div><div class="stack">${goalsPanel}</div></div>`;
  }
  if (review.people) return `${intro}${tabs}${teamReview(review)}`;
  const saved = state.savedReviews.find((item) => item.period === review.period);
  const leadWrites = isManager() && canReview(review.member_id) && !me;
  const notes = saved
    ? `<section class="card review-notes">
      <div class="card-head"><div class="card-title"><i class="tile soft">${icon('lock', 20)}</i><div><h2>Manager feedback &amp; self-review</h2><p>Saved ${html(new Date(saved.saved_at).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }))} for the one-to-one</p></div></div></div>
      <div class="note-fields">
        <div><h3>Self-review</h3>${
          me
            ? `<textarea id="self-review" rows="4" maxlength="4000" placeholder="How the period went for you, in your words.">${html(saved.self_review)}</textarea>`
            : `<p>${html(saved.self_review) || '<span class="muted-note">Not written yet.</span>'}</p>`
        }</div>
        <div><h3>${scoped && leadWrites ? 'Private manager draft' : 'Manager feedback'}</h3>${
          leadWrites
            ? `<textarea id="lead-comment" rows="4" maxlength="4000" placeholder="${scoped ? 'Only you can see this draft until you publish it.' : 'What you want to say about this period.'}">${html(scoped ? saved.manager_draft || '' : saved.lead_comment)}</textarea>${scoped && saved.lead_comment ? `<p>Published feedback: ${html(saved.lead_comment)}</p>` : ''}`
            : `<p>${html(saved.lead_comment) || '<span class="muted-note">Not written yet.</span>'}</p>`
        }</div>
      </div>
      ${me || leadWrites ? `<div class="brief-actions"><button class="button dark" id="save-review-notes">${icon('save', 16)}${scoped && leadWrites ? 'Save private draft' : 'Save notes'}</button>${scoped && leadWrites && saved.manager_draft ? '<button class="button" id="publish-feedback">Publish to member</button>' : ''}</div>` : ''}
    </section>`
    : '';

  const months = [];
  for (const entry of review.entries) {
    const month = entry.day.slice(0, 7);
    const last = months.at(-1);
    if (last?.month === month) last.entries.push(entry);
    else months.push({ month, entries: [entry] });
  }
  const written = review.generated_by !== 'rules';
  const consistency = review.working_days
    ? Math.round((review.days_logged / review.working_days) * 100)
    : 0;
  const points = [
    ...review.highlights,
    ...review.completed_titles.map((title) => `Finished: ${title}`),
  ].slice(0, 3);

  return `${intro}${tabs}${past}
  <div class="stat-cards">${[
    statCard({
      title: 'Journal entries',
      value: review.entries_logged,
      chip: `${icon('check_circle', 14)}${consistency}% of days`,
      note: `on ${review.days_logged} of ${review.working_days} working days`,
      hero: true,
    }),
    statCard({
      title: 'Stories finished',
      value: review.stories_completed,
      note: `${review.points_completed} points`,
    }),
    statCard({
      title: 'Hours logged',
      value: review.hours_logged,
      unit: 'h',
      note: 'against sprints',
    }),
    statCard({ title: 'Days of leave', value: review.leave_days, note: 'not counted as gaps' }),
  ].join('')}</div>
  <div class="split-grid">
    <div class="stack">
      <section class="card panel review-panel">
        <div class="standup-who">${face(who, 'large', review.member_name)}<div><p><strong>${html(review.member_name)}</strong><span class="tag">${html(review.period)}</span></p><small>${html(review.start)} to ${html(review.end)}</small></div><span class="tag ${saved ? 'mint' : ''}">${saved ? `${icon('check', 14)}Review saved` : 'Draft'}</span></div>
        <div class="roster-stats"><div><span>Stories delivered</span><b>${review.stories_completed} <small>(${review.points_completed} pts)</small></b></div><div><span>Journal consistency</span><p><span class="bar"><i data-width="${consistency}%"></i></span><b>${consistency}%</b></p></div><div><span>Synthesis status</span><b class="status">${icon(written ? 'verified' : 'fact_check', 18)}${written ? 'Written' : 'Counted'}</b></div></div>
        <h3>Summary</h3>
        <p class="review-summary">${html(review.summary)}</p>
        ${
          written
            ? `<div class="synthesis"><div><h3>${icon('code_blocks', 18)}As a developer</h3><p>${html(review.developer)}</p></div><div><h3>${icon('handshake', 18)}As a team player</h3><p>${html(review.team_player)}</p></div></div>
          ${review.highlights.length ? `<h3>Highlights</h3><ul class="review-highlights">${review.highlights.map((item) => `<li>${html(item)}</li>`).join('')}</ul>` : ''}`
            : ''
        }
        ${
          review.goals?.length
            ? `<h3>Against the goals</h3><ul class="review-highlights">${review.goals.map((goal) => `<li>${html(goal.text)}</li>`).join('')}</ul>${review.against_goals ? `<p>${html(review.against_goals)}</p>` : ''}`
            : ''
        }
        <div class="brief-actions">
          <button class="button dark" id="save-review">${icon('save', 16)}${saved ? 'Update the saved review' : 'Save for the one-to-one'}</button>
        </div>
        <p class="rule-note">${icon('info', 18)}${
          written
            ? `Written by ${html(review.generated_by)} from the record below. Check it against the record before relying on it.`
            : 'Written remarks need a model to be configured. Everything counted and recorded is below.'
        }</p>
      </section>
      ${
        review.completed_titles.length
          ? `<section class="card"><div class="card-head"><h2>Stories finished</h2><span class="tag mint">${review.completed_titles.length}</span></div><ul class="review-record">${review.completed_titles.map((title) => `<li>${icon('task_alt', 16)}${html(title)}</li>`).join('')}</ul></section>`
          : ''
      }
      <section class="card"><div class="card-head"><h2>The journal</h2><span class="tag">${review.entries.length} ${review.entries.length === 1 ? 'entry' : 'entries'}</span></div>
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
      }</section>
    </div>
    <div class="stack">
      <section class="card brief-card">
        <div class="standup-who">${face(who, 'large', review.member_name)}<div><p class="brief-kicker">Live prep brief</p><p><strong>${html(review.member_name)}</strong></p></div>${nextMeeting(review.member_id) ? `<span class="tag mint">${html(meetingTime(nextMeeting(review.member_id).at))}</span>` : `<span class="tag">${html(periodName(review.period).replace(/ \((so far|next)\)$/, ''))}</span>`}</div>
        <div class="gauge-box"><p>Journal consistency</p>${halfGauge(consistency, 'Days written', [[consistency, 'done']])}<p class="gauge-key"><span class="strong"><i class="done"></i>Written (${review.days_logged} days)</span><span class="quiet"><i class="todo"></i>Working days (${review.working_days})</span></p></div>
        <p class="brief-label">${icon('psychology', 16)}Talking points</p>
        ${points.length ? `<ul class="talking-points">${points.map((point) => `<li>${icon('check_circle', 18)}<p>${html(point)}</p></li>`).join('')}</ul>` : '<p class="muted-note">Highlights and finished stories appear here.</p>'}
      </section>
      ${sessionCard(review.member_id)}
      ${notes}
      ${goalsPanel}
    </div>
  </div>`;
};

/**
 * The meeting itself: a stopwatch, and what was agreed -- each agreement a
 * story on the backlog in their name, so it is planned like any other work.
 */
const sessionCard = (memberId) => {
  const running = Boolean(state.sessionClock.startedAt);
  const agreed = allStories().filter(
    (issue) => issue.assignee === memberId && (issue.labels || []).includes('1-on-1'),
  );
  const meeting = nextMeeting(memberId);
  return `<section class="timer-card session-card">
    <div class="timer-head"><p>${icon('timer', 18)}Session clock</p>${meeting ? `<span class="timer-key">${html(meetingTime(meeting.at))}</span>` : ''}</div>
    <div class="session-row"><div><p class="session-time" id="session-clock">${sessionTime()}</p><small>${meeting?.where ? html(meeting.where) : 'Counted in this browser'}</small></div><button type="button" class="timer-button${running ? ' stop' : ''}" id="session-toggle" aria-label="${running ? 'Pause the clock' : 'Start the clock'}">${icon(running ? 'pause' : 'play_arrow', 22)}</button><button type="button" class="timer-button stop" id="session-reset" aria-label="Reset the clock">${icon('refresh', 20)}</button></div>
    <p class="agreed-head"><b>Agreed commitments</b><small>Added to the backlog in their name</small></p>
    <form class="agreed-form" id="agreed-form"><input id="agreed-text" maxlength="200" placeholder="Record a new agreed deliverable…" aria-label="Agreed deliverable" /><button type="submit" class="timer-button" aria-label="Add it to the backlog">${icon('check', 20)}</button></form>
    ${agreed.length ? `<ul class="agreed-list">${agreed.map((issue) => `<li><span>${html(issue.title)}</span>${icon(issue.status === 'done' ? 'task_alt' : 'check', 16)}</li>`).join('')}</ul>` : ''}
  </section>`;
};

// The journal, the reviews and the team's memory are one view whose tabs are
// the sidebar's three entries for it.
export const memory = () => (({ journal, reviews, knowledge })[state.memoryTab] || journal)('');

/**
 * The team's work memory: ask it, feed it notes, see what it holds.
 *
 * Answers show the memories they came from, so a reader can check them rather
 * than trust prose. Extracted notes are a proposal, like a sprint plan: nothing
 * is kept until someone ticks it.
 */
const KIND_ICON = { fact: 'fact_check', decision: 'gavel', preference: 'tune', event: 'flag' };

const knowledge = (tabs) => {
  const nameOf = (id) => state.members.find((member) => member.id === id)?.name;
  const sources = (items) =>
    items.length
      ? `<p class="memory-sources"><span>Cited memory sources:</span>${items
          .map(
            (item) =>
              `<span class="source-chip">${icon('bookmark', 14)}<em class="kind">${html(item.kind)}</em> ${html(item.summary)}</span>`,
          )
          .join('')}</p>`
      : '';
  const thread = state.memoryThread
    .map(
      (turn) => `<div class="memory-turn">
        <p class="memory-q">${icon('search', 18)}${html(turn.question)}</p>
        <div class="memory-a">
          <p class="memory-by"><span class="tag mint">${turn.generated_by === 'rules' ? 'Matched from memory' : html(turn.generated_by)}</span>${turn.sources.length ? `<small>${turn.sources.length} ${turn.sources.length === 1 ? 'source' : 'sources'}</small>` : ''}</p>
          <p>${html(turn.answer)}</p>
          ${sources(turn.sources)}
        </div>
      </div>`,
    )
    .join('');
  const pending = state.memoryPending
    ? `<div class="memory-turn"><p class="memory-q">${icon('search', 18)}${html(state.memoryPending)}</p><div class="memory-a"><div class="skeleton line"></div><div class="skeleton line short"></div></div></div>`
    : '';

  const ask = `<section class="card memory-ask">
    <div class="card-head"><div class="card-title"><i class="tile mint">${icon('smart_toy', 22)}</i><div><h2>Ask work memory</h2><p>Answers come only from what the team has recorded.</p></div></div><span class="tag mint"><i class="dot"></i>Live</span></div>
    <form class="memory-ask-form ask-bar" id="memory-ask-form">
      ${icon('search', 20)}
      <input id="memory-question" maxlength="500" autocomplete="off" aria-label="Ask the team memory" placeholder="Why did we choose… who knows the billing service… what did we agree?" />
      <button class="button dark small" type="submit"${state.memoryPending ? ' disabled' : ''}>Ask${icon('arrow_forward', 16)}</button>
    </form>
    ${
      thread || pending
        ? `<div class="memory-thread">${thread}${pending}</div>`
        : '<p class="memory-try">Try: “why did checkout slip?” · “who knows the billing service?”</p>'
    }
  </section>`;

  const proposals = state.memoryProposals;
  const notes = `<section class="card memory-notes">
    <div class="card-head"><div class="card-title"><i class="tile">${icon('chat', 20)}</i><div><h2>Extract from notes</h2><p>Nothing is kept until you tick it</p></div></div></div>
    ${
      proposals
        ? proposals.length
          ? `<ul class="memory-proposals">${proposals
              .map(
                (item, index) => `<li><label>
                  <input type="checkbox" data-proposal="${index}" checked />
                  <span class="tag">${html(item.kind)}</span>
                  <span>${html(item.summary)}${item.member_id && nameOf(item.member_id) ? `<small>about ${html(nameOf(item.member_id))}</small>` : ''}</span>
                </label></li>`,
              )
              .join('')}</ul>
            <div class="brief-actions"><button class="button dark" id="keep-proposals">Remember ticked</button><button class="button" id="discard-proposals">Discard</button></div>`
          : `<p class="muted-note">Nothing in those notes looked worth keeping.</p><div class="brief-actions"><button class="button" id="discard-proposals">Try other notes</button></div>`
        : `<textarea id="memory-notes-text" rows="5" maxlength="8000" aria-label="Notes to pull memory from" placeholder="Paste meeting minutes, Slack threads or retro notes…"></textarea>
          <button class="button dark wide" id="extract-memory"${state.memoryExtracting ? ' disabled' : ''}>${spark(14)}${state.memoryExtracting ? 'Reading…' : 'Propose memories'}</button>
          <p class="notes-foot"><span>Markdown, meeting transcripts, Slack</span><b><i class="dot mint"></i>Kept to this project</b></p>
          <p class="muted-note memory-sharing-note">Saved memory is visible to everyone in this project. Its category and “about” label are not privacy controls. When AI mode is on, relevant project memory can be sent to the configured AI provider. Keep private HR or personal notes out of team memory.</p>`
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
      (item) => `<article class="card memory-row">
      <div class="memory-row-top"><span class="kind-chip ${html(item.kind)}">${icon(KIND_ICON[item.kind] || 'bookmark', 14)}${html(item.kind)}</span><small>${[
        item.member_id && nameOf(item.member_id) ? `About ${html(nameOf(item.member_id))}` : '',
        item.author_id
          ? `recorded by ${html(nameOf(item.author_id) || 'a former member')}`
          : 'recorded automatically',
        html(shortDate(item.created_at.slice(0, 10))),
      ]
        .filter(Boolean)
        .join(
          ' · ',
        )}</small><button class="icon-button danger" data-forget="${item.id}" aria-label="Forget: ${html(item.summary)}">${icon('delete', 18)}</button></div>
      <strong>${html(item.summary)}</strong>
    </article>`,
    )
    .join('');
  const count = (kind) => state.memories.filter((item) => item.kind === kind).length;
  // What is recorded about a person is what the planner reads when it places work.
  const about = state.memories.filter((item) => item.member_id);
  const rules = about.slice(0, 4);

  return `${head(
    'Work Memory Engine',
    'What the team knows',
    'Decisions, facts, preferences and retro takeaways the team has recorded, which the planner and the assistant read.',
    `<button class="button" id="remember">${icon('add_circle', 18)}Remember something</button><button class="button dark" type="button" id="memory-notes-focus">${icon('auto_awesome', 18)}Extract memories from notes</button>`,
  )}
  ${tabs}
  <section class="card memory-bar">
    <label class="search-pill">${icon('psychology', 20)}<input id="memory-search" type="search" value="${html(state.memoryQuery)}" placeholder="Filter team memory…" aria-label="Search memory" /></label>
    <div class="memory-kinds" role="group" aria-label="Filter by kind">${['all', ...MEMORY_KINDS]
      .map(
        (kind) =>
          `<button type="button" class="chip${state.memoryKind === kind ? ' active' : ''}" data-memory-kind="${kind}" aria-pressed="${state.memoryKind === kind}">${kind === 'all' ? 'All memories' : `${kind}s`}</button>`,
      )
      .join('')}</div>
  </section>
  <div class="stat-cards">${[
    statCard({
      title: 'Indexed memories',
      value: state.memories.length,
      chip: `${icon('arrow_upward', 14)}${state.memories.filter((item) => item.created_at >= localDay(new Date(Date.now() - 14 * 86400000))).length} in two weeks`,
      hero: true,
    }),
    statCard({
      title: 'Decisions captured',
      value: count('decision'),
      note: '<i class="dot mint"></i>What the team agreed',
    }),
    statCard({
      title: 'Planner constraints',
      value: about.length,
      note: '<i class="dot mint"></i>About people, read when planning',
    }),
    statCard({
      title: 'Facts & events',
      value: count('fact') + count('event'),
      note: `${icon('verified', 16)}Recorded or kept from retros`,
    }),
  ].join('')}</div>
  <div class="split-grid">
    <div class="stack">
      ${ask}
      <div class="section-head"><h2>Memory stream</h2><span class="tag">${shown.length} ${shown.length === 1 ? 'record' : 'records'}</span></div>
      ${
        rows
          ? `<div class="memory-list">${rows}</div>`
          : `<div class="chart-empty">${
              state.memories.length
                ? 'Nothing recorded matches that.'
                : 'Nothing recorded yet. Closing a sprint and moving work between people record themselves; add what only people know with Remember.'
            }</div>`
      }
    </div>
    <div class="stack">
      ${notes}
      <section class="card">
        <div class="card-head"><div class="card-title"><i class="tile soft">${icon('rule', 20)}</i><div><h2>Active planner rules</h2><p>What the planner reads about people</p></div></div><span class="tag">${about.length}</span></div>
        ${rules.length ? `<ul class="rule-list">${rules.map((item) => `<li><i class="tile mint">${icon(KIND_ICON[item.kind], 16)}</i><div><b>${html(item.summary)}</b><small>About ${html(nameOf(item.member_id) || 'a teammate')} · ${html(item.kind)}</small></div>${icon('check_circle', 18)}</li>`).join('')}</ul>` : '<p class="muted-note">What is recorded about a person shows here, and shapes who the planner gives work to.</p>'}
      </section>
      <section class="timer-card memory-glance">
        <div class="timer-head"><p>${icon('database', 18)}Memory at a glance</p><span class="timer-key">${state.aiError ? 'Unavailable' : state.ai ? 'Ready' : 'Reading…'}</span></div>
        <div class="glance-row"><p><span>Searchable</span><b>${state.memories.length} ${state.memories.length === 1 ? 'record' : 'records'}</b></p><span class="glance-bar"><i data-width="100%"></i></span></div>
        <div class="glance-row"><p><span>Questions to Arc this minute</span><b>${state.ai?.used ?? 0} / ${state.ai?.limit ?? 30}</b></p><span class="glance-bar"><i data-width="${state.ai ? Math.round((state.ai.used / state.ai.limit) * 100) : 0}%"></i></span></div>
        <div class="glance-boxes"><p><small>By kind</small><b>${MEMORY_KINDS.map((kind) => {
          const count = state.memories.filter((item) => item.kind === kind).length;
          return `${count} ${kind}${count === 1 ? '' : 's'}`;
        }).join(
          ' · ',
        )}</b></p><p><small>Answer mode</small><b>${usesAI() ? 'AI' : 'Rules'}</b></p></div>
        <p class="glance-foot"><span>Shared with this project only</span></p>
      </section>
    </div>
  </div>`;
};

/**
 * The daily standup.
 *
 * Read off the board rather than typed by anyone: what each person finished
 * since the last working day, what they have running, and what is in their way.
 * Nothing here is generated prose -- the value is that every line is a fact
 * somebody can check.
 */
/**
 * Slack's formatting, as Slack shows it: *bold*, _italic_, a line each. Escaped
 * first, so nothing in a story's title becomes markup.
 */
const slackText = (text) =>
  text
    .split('\n')
    .map(
      (line) =>
        `<p class="preview-line${line.startsWith('*') ? ' preview-title' : ''}">${html(line)
          .replace(/\*([^*]+)\*/g, '<b>$1</b>')
          .replace(/(^|\s)_([^_]+)_/g, '$1<i>$2</i>')}</p>`,
    )
    .join('');

/** The working morning `step` days from `day` within the sprint, up to today. */
export const standupStep = (day, step, sprint) => {
  const today = projectDay();
  const date = new Date(`${day}T12:00:00`);
  for (let tries = 0; tries < 14; tries += 1) {
    date.setDate(date.getDate() + step);
    const iso = localDay(date);
    if (iso > today || (sprint.start && iso < sprint.start)) return null;
    if (date.getDay() % 6) return iso;
  }
  return null;
};

/** A date or name that must not break across lines, as in "Wed 9 Dec". */
const keep = (text) => html(text).replaceAll(' ', '\u00a0');

export const standup = () => {
  const report = state.standup;
  const sprint = activeSprint();
  const todayName = new Date().toLocaleDateString(undefined, {
    timeZone: state.project?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone,
    weekday: 'long',
    day: 'numeric',
    month: 'short',
  });
  const intro = (copy, action = '') =>
    head('Daily Standup', 'Where everyone is', copy, action, {
      eyebrow: `Standup synthesis${state.sprints.length ? ` · ${html(sprint.name)}` : ''}`,
    });
  if (!state.sprints.length) {
    return `${intro('A sprint has to be running first.')}<div class="chart-empty">Start a sprint and the standup writes itself.</div>`;
  }
  if (!report) {
    return `${intro('Reading the board…')}<div class="skeleton chart-skeleton"></div>`;
  }
  const slack = state.integrations?.slack_connected;
  const slackAction = (label, id = '') =>
    !isLead()
      ? ''
      : slack
        ? `<button type="button" class="button dark" ${id ? `id="${id}"` : 'data-slack-post'}>${icon('send', 16)}${label}</button>`
        : `<button type="button" class="button dark" data-view="settings">${icon('forum', 16)}Connect Slack</button>`;
  // Whether there is an earlier working morning in the sprint to step back to.
  const shown = state.standupDay || projectDay();
  const earlier = standupStep(shown, -1, sprint);
  const people = report.people;
  const active = people.filter((row) => !row.quiet).length;
  const count = (key) => people.reduce((sum, row) => sum + row[key].length, 0);
  const blocked = count('blocked');
  const list = (items, className = '') =>
    items.map((item) => `<li class="${className}">${html(item)}</li>`).join('');

  const person = (row) => {
    const member = state.members.find((item) => item.name === row.member_name);
    const [label, tone] = row.blocked.length
      ? ['Needs unblocking', 'watch']
      : row.quiet
        ? ['Quiet', '']
        : ['On track', 'mint'];
    return `<article class="card standup-person${row.quiet ? ' quiet' : ''}">
    <div class="standup-who">
      ${face(member, 'large', row.member_name)}
      <div>
        <p><strong>${html(row.member_name)}</strong>${member?.title || member?.role ? `<span class="tag">${html(member.title || member.role)}</span>` : ''}</p>
        <small>${row.hours_logged ? `${row.hours_logged}h logged` : 'No hours logged'} · ${row.finished.length} finished · ${row.in_flight.length} in flight</small>
      </div>
      <span class="tag ${tone}"><i class="dot"></i>${label}</span>
    </div>
    <div class="standup-cols">
      <div>
        <span class="standup-label done">${icon('check_circle', 16)}Done since last standup</span>
        ${row.finished.length ? `<ul>${list(row.finished)}</ul>` : row.noted?.length ? '' : '<p class="muted-note">Nothing yet.</p>'}
        ${row.noted?.length ? `<span class="standup-label">${icon('edit_note', 16)}From their journal</span><ul class="standup-noted">${list(row.noted)}</ul>` : ''}
      </div>
      <div>
        <span class="standup-label done">${icon('adjust', 16)}${state.standupDay ? 'In flight now' : 'Today’s focus'}</span>
        ${row.in_flight.length ? `<ul>${list(row.in_flight)}</ul>` : '<p class="muted-note">Nothing running.</p>'}
      </div>
      <div>
        <span class="standup-label${row.blocked.length ? ' risk' : ''}">${icon(row.blocked.length ? 'warning' : 'flag', 16)}Blockers</span>
        ${
          row.blocked.length
            ? `<ul class="blocked-box">${row.blocked
                .map(
                  (item) =>
                    `<li class="blocked-item">${html(item.title)}<small>waiting on ${html(item.waiting_on.join(', '))}</small></li>`,
                )
                .join('')}</ul>`
            : `<p class="none-reported">${icon('sentiment_satisfied', 18)}None reported</p>`
        }
      </div>
    </div>
  </article>`;
  };

  const pace = report.days_left
    ? Math.round(report.points_left / Math.max(1, report.days_left))
    : report.points_left;

  return `${intro(
    `Facts read off the board, pull requests and work journals, since ${keep(dayLabel(report.since))}. ${sprint.closed_at ? `${keep(sprint.name)} closed on ${keep(dayLabel(sprint.closed_at))}.` : `${report.days_left} working ${report.days_left === 1 ? 'day' : 'days'} and ${report.points_left} points left in ${html(sprint.name)}.`}`,
    `<span class="day-nav">${icon('calendar_today', 18)}<b>${state.standupDay ? html(shortDay(state.standupDay)) : `Today: ${html(todayName)}`}</b><button type="button" class="icon-button" id="standup-prev" aria-label="The morning before"${earlier ? '' : ' disabled'}>${icon('chevron_left', 18)}</button><button type="button" class="icon-button" id="standup-next" aria-label="The morning after"${state.standupDay ? '' : ' disabled'}>${icon('chevron_right', 18)}</button></span><button type="button" class="button" data-scroll="slack-preview">${icon('visibility', 18)}Preview Slack</button>${slack ? slackAction('Broadcast to Slack', 'slack-post') : ''}`,
  )}
  <div class="stat-cards">${[
    statCard({
      title: 'Standup participation',
      value: `${active}/${people.length}`,
      unit: `${people.length ? Math.round((active / people.length) * 100) : 0}% active`,
      chip: active === people.length ? `${icon('check', 14)}Full turnout` : '',
      note: `Since ${html(dayLabel(report.since))}`,
      hero: true,
    }),
    statCard({
      title: 'Done since last standup',
      value: count('finished'),
      unit: 'stories',
      note: `${count('noted')} more from journals`,
    }),
    statCard({
      title: 'Work in flight',
      value: count('in_flight'),
      unit: 'active tracks',
      chip: `${Math.round((count('in_flight') / Math.max(1, active)) * 10) / 10} per person`,
      chipTone: 'soft',
      view: 'work',
    }),
    statCard({
      title: 'Blockers identified',
      value: blocked,
      unit: blocked === 1 ? 'attention signal' : 'attention signals',
      chip: blocked ? 'Waiting on others' : '',
      chipTone: 'risk',
      note: blocked ? '' : 'Nothing in anyone’s way',
      view: 'work',
    }),
  ].join('')}</div>
  <div class="split-grid">
    <div class="stack">
      <div class="section-head"><h2>Member telemetry &amp; journal records</h2><span class="tag">${people.length} ${people.length === 1 ? 'person' : 'people'}</span><p><i class="dot mint"></i>Read off the board &amp; journals</p></div>
      ${
        report.ownerless_in_flight.length
          ? `<div class="journal-nudge"><p>${icon('warning', 20)}${report.ownerless_in_flight.length} in flight with nobody’s name on it: ${report.ownerless_in_flight.map(html).join(', ')}</p></div>`
          : ''
      }
      <div class="standup-list">${people.map(person).join('')}</div>
    </div>
    <div class="stack">
      <section class="card">
        <div class="card-head"><div class="card-title"><i class="tile soft">${icon('tag', 20)}</i><div><h2>Slack broadcast preview</h2><p>${state.project?.standup_post_time ? `Posts at ${html(state.project.standup_post_time)} on weekdays` : 'Posted when you choose'}</p></div></div>${slack ? `<span class="tag mint">Connected</span>` : ''}</div>
        <div class="slack-preview" id="slack-preview"><p class="preview-bot"><i class="dot mint"></i><b>Arc</b><small>Today</small></p>${
          state.slackPreview === undefined || state.slackPreview === null
            ? '<div class="skeleton line"></div><div class="skeleton line short"></div>'
            : state.slackPreview.text
              ? slackText(state.slackPreview.text)
              : '<p class="preview-meta">Nothing to post: no sprint is running today.</p>'
        }</div>
        <div class="brief-actions">${slackAction('Send now to Slack') || '<span class="subhead">Slack delivery is managed by your project lead.</span>'}</div>
      </section>
      <section class="card">
        <div class="card-head"><div class="card-title"><i class="tile mint">${icon('psychology', 20)}</i><div><h2>Standup intelligence</h2><p>From the board’s own numbers</p></div></div></div>
        <ul class="signals">
          ${
            sprint.closed_at
              ? `<li class="signal good">${icon('flag', 20)}<span><em class="signal-title">Sprint closed</em>Nothing is left to pace. Create the next sprint to plan again.</span></li>`
              : `<li class="signal ${pace > 8 ? 'watch' : 'good'}">${icon('trending_up', 20)}<span><em class="signal-title">Pace</em>${report.points_left} ${report.points_left === 1 ? 'point' : 'points'} left over ${report.days_left} working ${report.days_left === 1 ? 'day' : 'days'}: about ${pace} a day.</span></li>`
          }
          ${blocked ? `<li class="signal risk">${icon('warning', 20)}<span><em class="signal-title">Blockers</em>${blocked} ${blocked === 1 ? 'story is' : 'stories are'} waiting on other work.</span></li>` : ''}
          <li class="signal ${people.length - active ? 'watch' : 'good'}">${icon('verified', 20)}<span><em class="signal-title">${people.length - active ? `${people.length - active} quiet` : 'Nobody silent'}</em>${
            people.length - active
              ? `${people
                  .filter((row) => row.quiet)
                  .map((row) => html(row.member_name))
                  .join(', ')} finished, started and wrote nothing.`
              : 'Everyone finished, moved or wrote something.'
          }</span></li>
        </ul>
      </section>
      <section class="card">
        <div class="card-head"><div class="card-title"><i class="tile soft">${icon('edit_note', 20)}</i><h2>Add my standup update</h2></div><small class="muted-note">${html(state.user?.name || '')}</small></div>
        <form id="journal-form" class="journal-form">
          <label class="field-label" for="journal-text">Quick note or journal reflection</label>
          <textarea id="journal-text" rows="3" maxlength="12000" aria-label="Standup update" placeholder="e.g. Wrapped up the review early, starting the sharding spike">${html(state.journalDraft)}</textarea>
          <div id="journal-draft-status">${journalDraftNotice()}</div>
          <input type="hidden" id="journal-day" value="${state.journalDay || projectDay()}" />
          <label class="journal-share"><input type="checkbox" id="journal-shared"${state.journalShared ? ' checked' : ''} /> Include in the team’s standup</label>
          <button class="button dark wide" type="submit" ${state.journalSaving ? 'disabled' : ''}>${icon('send', 18)}${state.journalSaving ? 'Saving…' : 'Post entry'}</button>
        </form>
      </section>
    </div>
  </div>`;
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
    return `<section class="card panel forecast">
      <div class="card-head"><div><h2>Forecast</h2><p>When the outstanding work lands</p></div></div>
      <p class="chart-empty">${html(f.caveats.at(-1) || 'Not enough finished sprints to say yet.')}</p>
    </section>`;
  }

  const plural = (n) => `${n} ${n === 1 ? 'sprint' : 'sprints'}`;
  return `<section class="card panel forecast">
    <div class="card-head">
      <div><h2>Forecast</h2><p>${f.backlog_points} points outstanding</p></div>
      <span class="tag ${f.confidence === 'fair' ? 'mint' : ''}">${html(f.confidence)} confidence</span>
    </div>
    <div class="forecast-range">
      <div><span class="forecast-label">If slow</span><strong>${plural(f.sprints_if_slow)}</strong><small>${f.slowest} pts a sprint</small></div>
      <div class="likely"><span class="forecast-label">Typically</span><strong>${plural(f.sprints_if_typical)}</strong><small>${f.average_velocity} pts a sprint</small></div>
      <div><span class="forecast-label">If well</span><strong>${plural(f.sprints_if_fast)}</strong><small>${f.fastest} pts a sprint</small></div>
    </div>
    ${f.finish_if_typical ? `<p class="forecast-date">At the usual pace that finishes around <strong>${html(dayLabel(f.finish_if_typical))}</strong>.</p>` : ''}
    ${caveats}
  </section>`;
};
