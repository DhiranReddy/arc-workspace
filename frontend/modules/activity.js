import { state } from './state.js';
import { html } from './format.js';
import { apiRequest } from './api.js';

const labels = {
  users: 'Account',
  members: 'Profile',
  sessions: 'Sign-in session',
  projects: 'Workspace',
  organizations: 'Organization',
  sprints: 'Sprint',
  issues: 'Story',
  epics: 'Epic',
  comments: 'Comment',
  attachments: 'Attachment',
  holidays: 'Time off',
  leave_requests: 'Leave request',
  work_logs: 'Work log',
  work_entries: 'Journal entry',
  saved_reviews: 'Review',
  goals: 'Goal',
  memories: 'Work memory',
  recognitions: 'Appreciation',
  one_on_ones: 'One-on-one',
  organization_events: 'Organization event',
  organization_time_off: 'Organization time off',
  time_sheets: 'Timesheet',
  expense_claims: 'Expense claim',
  expense_receipts: 'Private receipt',
  business_decisions: 'Approval decision',
  organization_announcements: 'Announcement',
  work_preferences: 'Work preferences',
  focus_blocks: 'Focus block',
  impact_drafts: 'Impact summary',
  calendar_connections: 'Calendar connection',
  ui_preferences: 'Appearance',
  inbox_receipts: 'Action acknowledgement',
  notifications: 'Notification',
  integrations: 'Integration',
  invitations: 'Invitation',
  timers: 'Work timer',
  triage: 'Triage item',
  action_deliveries: 'Reminder delivery',
};
const fieldLabel = (field) =>
  ({
    password_hash: 'Password',
    token_version: 'Session security',
    totp_secret: 'Two-step verification',
  })[field] || field.replaceAll('_', ' ');
let moreRead = '';
let moreError = null;
export const activityScope = () =>
  state.view === 'organization' ? state.organizationId : 'personal';
export const activityKey = () => `${activityScope()}:${state.activityFilter || ''}`;
export const activityPath = () =>
  activityScope() === 'personal'
    ? '/auth/me/activity'
    : `/organizations/${activityScope()}/activity`;

export const activityPanel = (personal = false) => {
  const data = state.workspaceData;
  if (!data || !data.activityKey?.startsWith(`${activityScope()}:`)) return '';
  const refreshing = data.activityKey !== activityKey();
  const history = data.activity;
  const moreKey = history?.next_cursor
    ? `${state.token}:${activityKey()}:${history.next_cursor}`
    : '';
  const loadingMore = moreKey && moreRead === moreKey;
  const pageError = moreKey && moreError?.key === moreKey ? moreError.message : '';
  const options = personal
    ? [
        'users',
        'sessions',
        'ui_preferences',
        'work_preferences',
        'focus_blocks',
        'impact_drafts',
        'calendar_connections',
        'work_entries',
        'saved_reviews',
        'time_sheets',
        'expense_claims',
      ]
    : [
        'projects',
        'organizations',
        'sprints',
        'issues',
        'organization_events',
        'organization_time_off',
        'organization_announcements',
        'invitations',
        'holidays',
        'integrations',
      ];
  return `<section class="card activity-card"><div class="card-head"><div><h2>${personal ? 'Your activity' : 'Organization activity'}</h2><p>${personal ? 'Your changes and account activity, across devices.' : 'Shared workspace changes. Private journals, reviews and focus activity are excluded.'}</p></div></div>${
    !history?.durable
      ? '<p class="muted-note">Database change history is unavailable in this storage mode. Earlier selected actions remain in operational history.</p>'
      : `<details class="activity-history" id="database-activity"><summary>Explore change history</summary><label class="activity-filter">Activity type<select id="activity-filter"><option value="">All activity</option>${options.map((key) => `<option value="${key}"${state.activityFilter === key ? ' selected' : ''}>${labels[key]}</option>`).join('')}</select></label><div class="activity-list">${
          refreshing
            ? state.workspaceError
              ? `<p role="alert">${html(state.workspaceError)}</p><button type="button" class="button small" data-activity-filter-retry>Retry filtered activity</button>`
              : '<p role="status">Loading filtered activity…</p>'
            : history.items
                .map((event) => {
                  const person =
                    event.actor_id === state.user?.id
                      ? 'You'
                      : state.organizationData?.people?.find((p) => p.id === event.actor_id)
                          ?.name || (event.actor_id ? 'A team member' : 'System or former member');
                  return `<article><h3>${html(labels[event.collection] || 'Record')} ${html(event.operation)}</h3><p>${html(person)} · <time datetime="${html(event.at)}">${html(new Date(event.at).toLocaleString())}</time></p>${event.changed_fields?.length ? `<small>Fields changed: ${html(event.changed_fields.map(fieldLabel).join(', '))}</small>` : ''}<details><summary>Record details</summary><p>Record: <code>${html(event.target_id || 'Removed identity')}</code></p>${event.request_id ? `<p>Request: <code>${html(event.request_id)}</code></p>` : ''}</details></article>`;
                })
                .join('') ||
              '<p class="org-empty">No matching changes recorded yet. History starts when database auditing is enabled.</p>'
        }</div>${pageError ? `<p class="business-notice" role="alert">${html(pageError)}</p>` : ''}${!refreshing && history.next_cursor ? `<button class="button" data-activity-more${loadingMore ? ' disabled' : ''}>${loadingMore ? 'Loading older activity…' : pageError ? 'Retry older activity' : 'Load older activity'}</button>` : ''}<p class="muted-note">Metadata only—not copies of text or credentials. History is recorded with successful database changes, not every page visit or unsuccessful request.</p></details>`
  }</section>`;
};

export const bindActivity = (render, refresh) => {
  document.querySelector('#activity-filter')?.addEventListener('change', (event) => {
    state.activityFilter = event.target.value;
    refresh();
  });
  document.querySelector('[data-activity-filter-retry]')?.addEventListener('click', (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    button.textContent = 'Retrying…';
    refresh();
  });
  document.querySelector('[data-activity-more]')?.addEventListener('click', async (event) => {
    const button = event.currentTarget;
    const token = state.token,
      key = activityKey(),
      snapshot = state.workspaceData;
    const history = snapshot?.activity;
    if (!history?.next_cursor) return;
    const readKey = `${token}:${key}:${history.next_cursor}`;
    if (moreRead) return;
    moreRead = readKey;
    moreError = null;
    button.disabled = true;
    button.textContent = 'Loading older activity…';
    let renderAfter = false;
    let keepTyped = true;
    try {
      const query = new URLSearchParams({ cursor: history.next_cursor });
      if (state.activityFilter) query.set('collection', state.activityFilter);
      const result = await apiRequest(`${activityPath()}?${query}`, {}, token);
      if (token !== state.token || key !== activityKey() || snapshot !== state.workspaceData)
        return;
      const seen = new Set(history.items.map((row) => row.id));
      history.items.push(...result.items.filter((row) => !seen.has(row.id)));
      history.next_cursor = result.next_cursor;
      moreError = null;
      renderAfter = true;
    } catch (error) {
      if (token === state.token && key === activityKey()) {
        if ([401, 403, 404].includes(error.status)) {
          state.workspaceData = null;
          state.workspaceError = error.message;
          keepTyped = false;
        } else {
          moreError = { key: readKey, message: error.message || 'Could not load older activity.' };
        }
        renderAfter = true;
      }
    } finally {
      if (moreRead === readKey) moreRead = '';
      if (button.isConnected) button.disabled = false;
      if (renderAfter) render(keepTyped ? { keepTyped: true } : undefined);
    }
  });
};
