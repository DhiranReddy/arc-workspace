import { state } from './state.js';
import { apiRequest } from './api.js';
import { requestBlob } from './request.js';
import { html, localDay, momentLabel, notify } from './format.js';
import { confirmAction } from './dialogs.js';
import {
  activityScope,
  activityKey,
  activityPath,
  activityPanel,
  bindActivity,
} from './activity.js';
import { appearanceSnapshot, applyAppearance } from './appearance.js';
// An hour of the day (0–23) picked as a time, e.g. 09:00.
/** Every timezone this browser knows, with the chosen one kept even if it is an old alias. */
const zones = (chosen) => {
  const known = Intl.supportedValuesOf?.('timeZone') || [];
  return known.includes(chosen) ? known : [chosen, ...known];
};

const hourSelect = (id, value) =>
  `<select id="${id}" required>${Array.from({ length: 24 }, (_, hour) => `<option value="${hour}" ${hour === Number(value) ? 'selected' : ''}>${String(hour).padStart(2, '0')}:00</option>`).join('')}</select>`;

let account = '';
let reading = false;
let revision = 0;
let due = 0;
const changed = () => {
  // Personal background reads must not replace a story or active dialog.
  // State is already current; closing/navigating renders it. Access errors
  // still repaint immediately so stale private data never stays on screen.
  if (
    !state.workspaceError &&
    document.querySelector('#issue-drawer, body > .modal-backdrop, body > .palette-backdrop')
  ) {
    ensureWorkspace();
    return;
  }
  document.dispatchEvent(new CustomEvent('aas:synced'));
};
const month = () => state.impactMonth || localDay().slice(0, 7);
const request = (path, method, body, token = state.token) =>
  apiRequest(path, { method, ...(body ? { body: JSON.stringify(body) } : {}) }, token);

export const refreshWorkspace = async () => {
  const token = state.token;
  if (!token) return;
  const mine = ++revision;
  const selectedMonth = month();
  const org = state.organizationId;
  const appearanceRead = appearanceSnapshot();
  if (state.workspaceData?.activityScope && state.workspaceData.activityScope !== activityScope()) {
    state.activityFilter = '';
  }
  const historyScope = activityScope();
  const historyKey = activityKey();
  reading = true;
  state.workspaceLoading = true;
  state.workspaceError = '';
  document.body.classList.add('workspace-syncing');
  const here = () =>
    token === state.token &&
    mine === revision &&
    selectedMonth === month() &&
    org === state.organizationId &&
    historyKey === activityKey();
  try {
    const [workspace, actions, calendars, impact, pulse, audit, activity] = await Promise.all([
      request('/auth/me/workspace', 'GET', null, token),
      request('/auth/me/actions', 'GET', null, token),
      request('/auth/me/calendars', 'GET', null, token),
      state.view === 'impact'
        ? request(`/auth/me/impact?month=${selectedMonth}`, 'GET', null, token)
        : null,
      state.view === 'organization' && org
        ? request(`/organizations/${org}/pulse`, 'GET', null, token)
        : null,
      state.view === 'organization' && org
        ? request(`/organizations/${org}/audit`, 'GET', null, token)
        : null,
      ['personal', 'organization'].includes(state.view) && (state.view !== 'organization' || org)
        ? request(
            `${activityPath()}${state.activityFilter ? `?collection=${state.activityFilter}` : ''}`,
            'GET',
            null,
            token,
          )
        : null,
    ]);
    if (!here()) return;
    applyAppearance(workspace?.appearance, appearanceRead);
    if (state.focusSend && workspace.focus.some((block) => block.id === state.focusSend.id)) {
      state.focusSend = null;
      notify('Your previous focus block was saved.');
    }
    state.workspaceData = {
      workspace,
      actions,
      calendars,
      impact,
      pulse,
      audit,
      activity,
      activityKey: historyKey,
      activityScope: historyScope,
      org,
      month: selectedMonth,
    };
    state.workspaceError = '';
    adoptDeviceZone(workspace, token);
  } catch (error) {
    if (!here()) return;
    const cached = state.workspaceData;
    const sameScope =
      cached &&
      cached.org === org &&
      cached.month === selectedMonth &&
      cached.activityScope === historyScope;
    if (!sameScope || [401, 403, 404].includes(error.status)) state.workspaceData = null;
    state.workspaceError = error.message;
  } finally {
    if (mine === revision) {
      reading = false;
      state.workspaceLoading = false;
      document.body.classList.remove('workspace-syncing');
      // Initial organization hydration can change the fence mid-read. Retry
      // immediately instead of leaving a personal screen loading for a minute.
      due = here() ? Date.now() + 60_000 : 0;
      if (token === state.token) changed();
    }
  }
};

export const prepareWorkspaceAccount = () => {
  if (account !== state.token) {
    account = state.token;
    revision++;
    reading = false;
    document.body.classList.remove('workspace-syncing');
    due = 0;
    state.workspaceData = null;
    state.workspaceError = '';
    state.workspaceLoading = false;
    state.impactEdits = {};
    state.focusSend = null;
    state.timeSuggestions = null;
    state.activityFilter = '';
  }
};

export const ensureWorkspace = () => {
  prepareWorkspaceAccount();
  const data = state.workspaceData;
  if (!state.token || reading) return;
  const needed =
    (['personal', 'organization'].includes(state.view) &&
      (!data?.activity || data.activityKey !== activityKey())) ||
    (state.view === 'impact' && (!data?.impact || data.month !== month())) ||
    (state.view === 'organization' &&
      state.organizationId &&
      (!data?.pulse || data.org !== state.organizationId));
  if (Date.now() >= due || (needed && !state.workspaceError)) refreshWorkspace();
};

/**
 * Nobody has chosen a timezone yet: store this device's instead of the server's UTC,
 * so reminders and the times on screen agree from the first visit.
 */
const adoptDeviceZone = (workspace, token) => {
  const device = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const p = workspace?.preferences;
  const saved = workspace?.onboarding?.find((step) => step.view === 'personal')?.complete;
  if (saved || !p || !device || p.timezone === device) return;
  request('/auth/me/workspace/preferences', 'PUT', { ...p, timezone: device }, token)
    .then(() => {
      if (token !== state.token || state.workspaceData?.workspace !== workspace) return;
      p.timezone = device;
      changed();
    })
    .catch(() => {});
};

const heading = (title, subtitle) =>
  `<div class="page-head workspace-page-head"><div class="page-title"><p class="page-eyebrow">Your personal workspace</p><h1>${title}</h1><p class="subhead">${subtitle}</p></div><button class="button" data-workspace-refresh>Refresh</button></div>`;
// "Try again" only once a load has failed; until then it is still on its way.
const unavailable = () =>
  state.workspaceError
    ? `<section class="card"><p role="alert">${html(state.workspaceError)}</p><button class="button" data-workspace-refresh>Try again</button></section>`
    : '<section class="card workspace-loading" role="status"><span class="spinner" aria-hidden="true"></span><p>Loading your workspace…</p></section>';
const workspaceNotice = (monthScoped = false) => {
  const cached = state.workspaceData;
  if (!cached || (monthScoped && cached.month !== month())) return '';
  if (state.workspaceLoading)
    return '<p class="muted-note" role="status">Refreshing your workspace… Showing the last loaded information.</p>';
  if (state.workspaceError)
    return `<section class="card business-notice" role="alert"><p>${html(state.workspaceError)} Your last loaded information is still shown.</p><button type="button" class="button small" data-workspace-refresh>Retry refresh</button></section>`;
  return '';
};
const date = momentLabel;

export const actionDashboard = () => {
  let top = heading('Action inbox', 'Less chasing. A clear place for what needs you.');
  const data = state.workspaceData?.actions;
  if (!data) return top + unavailable();
  top += workspaceNotice();
  return `${top}<section class="workspace-hero"><div><p class="eyebrow">Clear the small things. Make room for the meaningful.</p><h2>${data.unread ? `${data.unread} new ${data.unread === 1 ? 'update' : 'updates'} for you.` : 'You’re all caught up.'}</h2><p>Approvals, invitations, appreciation and feedback. Only what you’re allowed to see.</p></div>${data.unread ? '<button class="button" data-actions-read-all>Mark all seen</button>' : ''}</section><section class="card workspace-list">${data.items.length ? data.items.map((item) => `<article class="workspace-action ${item.read ? 'is-read' : ''}"><div><span class="tag">${html(item.kind)}</span><h2>${html(item.title)}</h2><p class="org-message">${html(item.detail)}</p><small>${html(date(item.at))}</small></div><div class="workspace-action-buttons">${item.view !== 'actions' ? `<button class="button small" data-action-open="${html(item.key)}">Open</button>` : ''}${!item.read ? `<button class="link-quiet" data-action-read="${html(item.key)}">Mark seen</button>` : '<span class="tag">Seen</span>'}</div></article>`).join('') : '<p class="org-empty">Nothing needs your attention. Updates will arrive here as your team works.</p>'}</section>`;
};

export const impactDashboard = () => {
  const saved = state.workspaceData?.impact;
  const editing = state.impactEdits[month()];
  const data = saved ? { ...saved, draft: editing?.text ?? saved.draft } : null;
  let top = heading(
    'Arc Impact',
    'A record of what moved forward because of you. Private, evidence-led, and yours to shape.',
  );
  top += workspaceNotice(true);
  if (editing && saved && editing.version !== saved.version) {
    top +=
      '<section class="card" role="status"><h2>Your saved summary changed</h2><p>Your unsaved text is preserved below. Copy it before loading the newer saved version, then reconcile your changes.</p><button class="button" data-impact-reload>Load saved version</button></section>';
  }
  return `${top}<label class="impact-month">Review month<input id="impact-month" type="month" value="${html(month())}" /></label>${!data || state.workspaceData.month !== month() ? unavailable() : `<div class="org-grid"><section class="card"><div class="card-head"><div><h2>The story behind your work</h2><p>Write in your own voice. No ranking. No automatic performance score.</p></div></div><form id="impact-form"><label for="impact-text">Monthly achievement summary</label><textarea id="impact-text" rows="12" maxlength="12000" placeholder="What changed? What did you learn? What deserves to be remembered?">${html(data.draft)}</textarea><p class="muted-note">Saved only to your account. Downloads include the evidence beside it. Save before you reload: unsaved text stays only in this tab.</p><div class="org-event-actions"><button class="button dark" type="submit">Save summary</button><button class="button" type="button" data-impact-draft>Start from evidence</button><button class="button" type="button" data-impact-export>Export saved summary</button></div></form></section><section class="card"><h2>Your evidence trail</h2>${data.evidence.length ? data.evidence.map((item) => `<article class="impact-evidence"><span class="tag">${html(item.kind)}</span><h3>${html(item.title)}</h3><small>${html(item.project)} · ${html(date(item.at))}</small></article>`).join('') : '<p class="org-empty">No dated evidence this month yet. Finished stories, appreciation and published feedback will appear here.</p>'}</section></div>`}`;
};

const rhythmDashboard = () => {
  const data = state.workspaceData;
  let top = heading(
    'Your rhythm',
    'A workday with intention. Space for focus, fewer interruptions.',
  );
  if (!data?.workspace) return top + unavailable();
  top += workspaceNotice();
  const p = data.workspace.preferences;
  const timezone = p.timezone;
  const device = Intl.DateTimeFormat().resolvedOptions().timeZone;
  // Saved somewhere other than where this device is: say so, and offer the switch.
  const elsewhere =
    device && device !== timezone
      ? `<div class="zone-mismatch"><p class="muted-note">Saved as ${html(timezone)}; this device is on ${html(device)}.</p><button type="button" class="button small" data-device-zone="${html(device)}">Use ${html(device)}</button></div>`
      : '';
  return `${top}<div class="org-grid"><section class="card"><h2>Make Arc yours</h2><form id="work-preferences"><label>Timezone<select id="work-timezone" required>${zones(
    timezone,
  )
    .map(
      (zone) =>
        `<option value="${html(zone)}"${zone === timezone ? ' selected' : ''}>${html(zone.replaceAll('_', ' '))}</option>`,
    )
    .join(
      '',
    )}</select></label>${elsewhere}<label>Workday starts at${hourSelect('work-start', p.workday_start)}</label><div class="org-form-pair"><label>Quiet hours begin${hourSelect('quiet-start', p.quiet_start)}</label><label>Quiet hours end${hourSelect('quiet-end', p.quiet_end)}</label></div><label class="workspace-check"><input id="work-reminders" type="checkbox"${p.reminders ? ' checked' : ''} /> Email me a daily action reminder outside quiet hours</label><p class="muted-note">Off unless you turn it on, and sent only to a confirmed email address. The same begin and end time keeps the whole day quiet.</p><button class="button dark" type="submit">Save preferences</button></form></section><section class="card"><h2>Protect a focus block</h2><p>Reserved time reduces planning capacity. Your private focus details are not shared.</p><form id="focus-form"><div class="org-form-pair"><label>From<input id="focus-start" type="datetime-local" required /></label><label>Until<input id="focus-end" type="datetime-local" required /></label></div><p class="muted-note">Times use this device’s timezone: ${html(Intl.DateTimeFormat().resolvedOptions().timeZone)}.</p><button class="button dark" type="submit">Protect time</button></form><div class="workspace-list">${data.workspace.focus
    .filter((b) => new Date(b.ends_at) > new Date())
    .map(
      (b) =>
        `<article class="workspace-action"><p>${html(date(b.starts_at))} – ${html(date(b.ends_at))}</p><button class="link-quiet" data-focus-remove="${b.id}">Remove</button></article>`,
    )
    .join(
      '',
    )}</div></section></div><section class="card"><div class="card-head"><div><h2>Calendar connections</h2><p>Your busy times, not your meeting titles. Refresh brings the next 30 days into planning.</p></div></div><div class="org-grid">${data.calendars.map((c) => `<article class="calendar-provider"><h3>${c.provider === 'google' ? 'Google Calendar' : 'Microsoft 365'}</h3><p>${c.connected ? (c.synced_at ? `Last refreshed ${html(date(c.synced_at))}` : 'Connected · refresh to import busy times') : c.configured ? 'Ready to connect' : c.provider === 'microsoft' ? 'Coming soon' : 'Not set up for this workspace yet'}</p><small>${c.provider === 'microsoft' ? 'Work and school accounts only. ' : ''}Snapshots expire after 24 hours. No automatic event write-back.</small><div class="org-event-actions">${c.connected ? `<button class="button" data-calendar-sync="${c.provider}">Refresh busy times</button><button class="link-quiet" data-calendar-disconnect="${c.provider}">Disconnect</button>` : `<button class="button" data-calendar-connect="${c.provider}"${!c.configured ? ' disabled' : ''}>${!c.configured && c.provider === 'microsoft' ? 'Coming soon' : 'Connect with consent'}</button>`}</div></article>`).join('')}</div></section>`;
};

export const personalDashboard = () => rhythmDashboard() + activityPanel(true);

export const organizationPulse = () => {
  const data = state.workspaceData;
  if (!data || data.org !== state.organizationId || !data.pulse) return '';
  const cards = data.pulse.projects
    .map((p) => {
      const metrics = [
        [p.blocked_stories, 'Blocked stories'],
        [p.aging_work, 'In flight 7+ days'],
        [`${p.available_hours}h`, 'Sprint time left'],
        [`${p.reserved_hours}h`, 'Meetings & focus'],
        [p.overloaded_assignments || 0, 'Overloaded assignments'],
        [p.away_today || 0, 'Away today'],
      ];
      return `<article><h3>${html(p.name)}</h3><div class="pulse-metrics">${metrics.map(([value, label]) => `<span><b>${html(value)}</b>${label}</span>`).join('')}</div><p>${p.missing_managers ? `${p.missing_managers} reporting relationships need review` : 'Reporting relationships are in place'} · ${p.active_sprints} active sprint${p.active_sprints === 1 ? '' : 's'}</p></article>`;
    })
    .join('');
  const operations = (data.audit || [])
    .map((e) => {
      const person =
        state.organizationData?.people.find((p) => p.id === e.actor_id)?.name || 'Former member';
      return `<p>${html(e.action.replaceAll('.', ' '))} · ${html(date(e.at))} · ${html(person)}</p>`;
    })
    .join('');
  return `<section class="card org-pulse"><div class="card-head"><div><h2>Organization pulse</h2><p>Delivery signals, not a leaderboard. Private journals and feedback stay private.</p></div></div><div class="pulse-projects">${cards || '<p class="org-empty">Your teams’ delivery signals will appear when workspaces are created.</p>'}</div><details id="workspace-audit"><summary>Recent admin actions</summary>${operations || '<p>No operations recorded yet.</p>'}</details></section>${activityPanel()}`;
};

export const organizationScheduling = () => {
  const data = state.organizationData;
  if (!data || data.organization_id !== state.organizationId) return '';
  const result = state.timeSuggestions?.org === state.organizationId ? state.timeSuggestions : null;
  return `<section class="card org-pulse"><h2>Find a little room</h2><p>Suggest a shared meeting time, then review it before sending invitations.</p><form id="time-suggestion-form"><div class="org-form-pair"><label>Search from<input id="suggestion-day" type="date" required value="${localDay()}" /></label><label>Minutes together<input id="suggestion-duration" type="number" min="15" max="120" value="30" required /></label></div><fieldset><legend>Who needs to be there?</legend><div class="org-attendee-list">${data.people.map((person) => `<label><input id="suggestion-person-${person.id}" name="suggestion-attendee" type="checkbox" value="${person.id}" />${html(person.name)}</label>`).join('')}</div></fieldset><button class="button" type="submit">Suggest available times</button></form>${result ? `<p class="muted-note">${html(result.note)}</p><div class="org-event-actions">${result.slots.map((slot, index) => `<button class="button small" data-apply-slot="${index}">${html(date(slot.starts_at))}</button>`).join('') || '<p>No common slot found in these seven days. Try another week or fewer attendees.</p>'}</div>` : ''}</section>`;
};

export const bindWorkspace = (render) => {
  bindActivity(render, refreshWorkspace);
  const editedMonth = month();
  const impactVersion = state.workspaceData?.impact?.version;
  document.querySelector('#impact-text')?.addEventListener('input', (e) => {
    state.impactEdits[editedMonth] ||= { version: impactVersion, text: '' };
    state.impactEdits[editedMonth].text = e.target.value;
  });
  if (state.impactEdits[editedMonth] && state.impactEdits[editedMonth].version !== impactVersion) {
    const save = document.querySelector('#impact-form [type="submit"]');
    if (save) save.disabled = true;
  }
  document.querySelector('[data-impact-reload]')?.addEventListener('click', async () => {
    const token = state.token;
    if (
      !(await confirmAction({
        title: 'Load the saved summary?',
        message: 'Copy your unsaved text first. This replaces the editor with the saved version.',
        confirmLabel: 'Load saved version',
      }))
    )
      return;
    if (token !== state.token || month() !== editedMonth) return;
    delete state.impactEdits[editedMonth];
    render();
  });
  document.querySelector('#time-suggestion-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const token = state.token,
      org = state.organizationId;
    const body = {
      day: document.querySelector('#suggestion-day').value,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      duration_minutes: Number(document.querySelector('#suggestion-duration').value),
      attendee_ids: [...document.querySelectorAll('[name="suggestion-attendee"]:checked')].map(
        (input) => input.value,
      ),
    };
    // Old answers are for another question: clear them before asking again.
    state.timeSuggestions = null;
    if (!body.attendee_ids.length) {
      render();
      notify('Tick at least one person who needs to be there.');
      document.querySelector('[name="suggestion-attendee"]')?.focus();
      return;
    }
    run(e.submitter, async (t) => {
      const result = await request(`/organizations/${org}/available-times`, 'POST', body, t);
      if (state.token === token && state.organizationId === org)
        state.timeSuggestions = { org, attendees: body.attendee_ids, ...result };
    });
  });
  document.querySelectorAll('[data-apply-slot]').forEach(
    (b) =>
      (b.onclick = () => {
        const selected = state.timeSuggestions?.slots[Number(b.dataset.applySlot)];
        if (!selected || state.timeSuggestions.org !== state.organizationId) return;
        const local = (value) => {
          const at = new Date(value);
          return `${localDay(at)}T${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
        };
        document.querySelector('#org-event-start').value = local(selected.starts_at);
        document.querySelector('#org-event-end').value = local(selected.ends_at);
        const wanted = state.timeSuggestions.attendees;
        const audience = document.querySelector('#org-event-audience');
        audience.value = 'selected';
        audience.dispatchEvent(new Event('change'));
        document.querySelectorAll('[name="attendee"]').forEach((input) => {
          input.checked = wanted.includes(input.value);
        });
        document.querySelector('#org-event-title').focus();
        document
          .querySelector('#org-event-compose')
          .scrollIntoView({ behavior: 'smooth', block: 'center' });
        notify('Time and attendees copied. Review the invitation before sending.');
      }),
  );
  document
    .querySelectorAll('[data-workspace-refresh]')
    .forEach((b) => (b.onclick = refreshWorkspace));
  const run = async (button, operation) => {
    const token = state.token;
    button.disabled = true;
    try {
      await operation(token);
      if (token === state.token) await refreshWorkspace();
    } catch (error) {
      if (token === state.token) notify(error.message);
    } finally {
      if (button.isConnected) button.disabled = false;
    }
  };
  document
    .querySelectorAll('[data-action-read]')
    .forEach(
      (b) =>
        (b.onclick = () =>
          run(b, (t) =>
            request('/auth/me/actions/read', 'POST', { keys: [b.dataset.actionRead] }, t),
          )),
    );
  document.querySelector('[data-actions-read-all]')?.addEventListener('click', (e) =>
    run(e.currentTarget, (t) =>
      request(
        '/auth/me/actions/read',
        'POST',
        {
          keys: state.workspaceData.actions.items
            .filter((i) => !i.read)
            .map((i) => i.key)
            .slice(0, 200),
        },
        t,
      ),
    ),
  );
  document.querySelectorAll('[data-action-open]').forEach(
    (b) =>
      (b.onclick = async () => {
        const item = state.workspaceData?.actions.items.find((i) => i.key === b.dataset.actionOpen);
        if (!item) return;
        if (item.view === 'operations' && item.organization_id) {
          state.businessOrg = item.organization_id;
          state.businessWeek = item.week;
          state.businessData = null;
          state.businessError = '';
          state.businessLoading = false;
        }
        if (item.view === 'company' && item.organization_id) {
          state.companyOrg = item.organization_id;
          state.companyData = null;
          state.companyError = '';
          state.companyLoading = false;
        }
        document.dispatchEvent(new CustomEvent('arc:open-action', { detail: item }));
      }),
  );
  document.querySelector('#impact-month')?.addEventListener('change', (e) => {
    state.impactMonth = e.target.value;
    state.workspaceError = '';
    refreshWorkspace();
    render();
  });
  document.querySelector('#impact-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = document.querySelector('#impact-text').value;
    const selectedMonth = month();
    const version = state.impactEdits[selectedMonth]?.version ?? impactVersion;
    if (version !== state.workspaceData.impact.version) {
      notify(
        'Your saved summary changed. Copy your draft and load the saved version before saving.',
      );
      return;
    }
    run(e.submitter, async (t) => {
      let saved;
      try {
        saved = await request(`/auth/me/impact/${selectedMonth}`, 'PUT', { text, version }, t);
      } catch (error) {
        if (error.status === 409 && t === state.token) await refreshWorkspace();
        throw error;
      }
      if (t === state.token && month() === selectedMonth) {
        const edit = state.impactEdits[selectedMonth];
        if (edit?.text === text) delete state.impactEdits[selectedMonth];
        else if (edit) edit.version = saved.version;
        state.workspaceData.impact.version = saved.version;
        notify('Your impact summary is saved.');
      }
    });
  });
  document.querySelector('[data-impact-draft]')?.addEventListener('click', async () => {
    const input = document.querySelector('#impact-text');
    if (
      input.value &&
      !(await confirmAction({
        title: 'Replace this draft?',
        message: 'The saved version stays intact until you save.',
        confirmLabel: 'Replace draft',
      }))
    )
      return;
    if (input.isConnected) {
      input.value = state.workspaceData.impact.evidence
        .map((e) => `• ${e.title} (${e.project})`)
        .join('\n');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
  });
  document.querySelector('[data-impact-export]')?.addEventListener('click', async (e) => {
    run(e.currentTarget, async (token) => {
      const { blob } = await requestBlob(`/auth/me/impact/${month()}/export`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (token !== state.token) return;
      const url = URL.createObjectURL(blob),
        link = document.createElement('a');
      link.href = url;
      link.download = `arc-impact-${month()}.txt`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
  });
  document.querySelector('[data-device-zone]')?.addEventListener('click', (e) => {
    const select = document.querySelector('#work-timezone');
    const zone = e.currentTarget.dataset.deviceZone;
    if (![...select.options].some((option) => option.value === zone))
      select.add(new Option(zone, zone));
    select.value = zone;
    select.form.requestSubmit(select.form.querySelector('[type="submit"]'));
  });
  document.querySelector('#work-preferences')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const p = state.workspaceData.workspace.preferences;
    const body = {
      ...p,
      timezone: document.querySelector('#work-timezone').value,
      workday_start: Number(document.querySelector('#work-start').value),
      quiet_start: Number(document.querySelector('#quiet-start').value),
      quiet_end: Number(document.querySelector('#quiet-end').value),
      reminders: document.querySelector('#work-reminders').checked,
    };
    run(e.submitter, (t) => request('/auth/me/workspace/preferences', 'PUT', body, t));
  });
  document.querySelector('#focus-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    const sendButton = e.submitter;
    const body = {
      starts_at: new Date(document.querySelector('#focus-start').value).toISOString(),
      ends_at: new Date(document.querySelector('#focus-end').value).toISOString(),
    };
    const signature = JSON.stringify(body);
    if (state.focusSend && state.focusSend.signature !== signature) {
      notify(
        'The previous focus save was not confirmed. Refresh and check your protected time before changing it.',
      );
      return;
    }
    state.focusSend ||= { id: crypto.randomUUID(), signature };
    const id = state.focusSend.id;
    run(sendButton, async (t) => {
      await request('/auth/me/focus', 'POST', { ...body, id }, t);
      if (t === state.token && state.focusSend?.id === id) state.focusSend = null;
      if (t === state.token && form.isConnected) {
        form.reset();
      }
    });
  });
  document.querySelectorAll('[data-focus-remove]').forEach(
    (b) =>
      (b.onclick = async () => {
        if (
          await confirmAction({
            title: 'Release this focus time?',
            message: 'It will become available to planning again.',
            confirmLabel: 'Release time',
          })
        )
          run(b, (t) => request(`/auth/me/focus/${b.dataset.focusRemove}`, 'DELETE', null, t));
      }),
  );
  document.querySelectorAll('[data-calendar-connect]').forEach(
    (b) =>
      (b.onclick = () =>
        run(b, async (t) => {
          const result = await request(
            `/auth/me/calendars/${b.dataset.calendarConnect}/connect`,
            'POST',
            null,
            t,
          );
          if (t === state.token) location.assign(result.url);
        })),
  );
  document
    .querySelectorAll('[data-calendar-sync]')
    .forEach(
      (b) =>
        (b.onclick = () =>
          run(b, (t) =>
            request(`/auth/me/calendars/${b.dataset.calendarSync}/sync`, 'POST', null, t),
          )),
    );
  document.querySelectorAll('[data-calendar-disconnect]').forEach(
    (b) =>
      (b.onclick = async () => {
        if (
          await confirmAction({
            title: 'Disconnect this calendar?',
            message:
              'Arc will delete its stored credential and busy snapshot. You can also revoke consent in your provider account.',
            confirmLabel: 'Disconnect',
          })
        )
          run(b, (t) =>
            request(`/auth/me/calendars/${b.dataset.calendarDisconnect}`, 'DELETE', null, t),
          );
      }),
  );
};
