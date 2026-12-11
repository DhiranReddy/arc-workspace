import { state } from './state.js';
import { dayLabel, html, initials, localDay, notify, optionLabel } from './format.js';
import { apiRequest } from './api.js';
import { requestBlob } from './request.js';
import { confirmAction } from './dialogs.js';
import { rescheduleForm, timeOffPanel, bindOrganizationCalendar } from './organization-calendar.js';
import { organizationPulse, organizationScheduling, refreshWorkspace } from './workspace.js';

export const adminOrganizations = () => (state.organizations || []).filter((org) => org.admin);
const selected = () => adminOrganizations().find((org) => org.id === state.organizationId);
const current = () => selected() && state.organizationData?.organization_id === selected().id;
const changed = () => document.dispatchEvent(new CustomEvent('aas:synced'));
let read = 0;
let nextRead = 0;
let account = '';

/** Every read is fenced to account and selected organization; sensitive data is not cached. */
export const refreshOrganization = async () => {
  const token = state.token;
  if (!token) return;
  const mine = ++read;
  state.organizationLoading = true;
  document.body.classList.add('organization-syncing');
  changed();
  const here = () => state.token === token && read === mine;
  try {
    const orgs = await apiRequest('/organizations', {}, token);
    if (!here()) return;
    state.organizations = orgs;
    const admins = orgs.filter((org) => org.admin);
    if (!admins.some((org) => org.id === state.organizationId)) {
      state.organizationId =
        admins.find((org) => org.id === state.project?.organization_id)?.id || admins[0]?.id || '';
      state.organizationData = null;
    }
    const orgId = state.organizationId;
    const feeds = await Promise.all(
      orgs.map((org) => apiRequest(`/organizations/${org.id}/feed`, {}, token)),
    );
    const dashboard =
      state.view === 'organization' && orgId
        ? await apiRequest(`/organizations/${orgId}/dashboard`, {}, token)
        : null;
    if (!here() || orgId !== state.organizationId) return;
    state.organizationFeed = feeds;
    state.organizationData = dashboard;
    state.organizationError = '';
  } catch (error) {
    if (!here()) return;
    // No stale directory after loss of access, nor an empty-state lie on read failure.
    state.organizationData = null;
    state.organizationFeed = [];
    if ([401, 403, 404].includes(error.status)) state.organizations = [];
    state.organizationError = error.message;
  } finally {
    if (read === mine) document.body.classList.remove('organization-syncing');
    if (here()) {
      state.organizationLoading = false;
      nextRead = Date.now() + 60_000;
      changed();
    }
  }
};

export const ensureOrganization = () => {
  if (account !== state.token) {
    account = state.token;
    nextRead = 0;
  }
  if (!state.token || state.organizationLoading) return;
  if (
    (state.organizations === null && Date.now() >= nextRead) ||
    Date.now() >= nextRead ||
    (state.view === 'organization' && selected() && !current() && !state.organizationError)
  ) {
    refreshOrganization();
  }
};

const time = (event) => {
  const options = {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: event.timezone,
  };
  return `${new Date(event.starts_at).toLocaleString(undefined, options)} – ${new Date(event.ends_at).toLocaleString(undefined, options)} · ${event.timezone}`;
};
const events = (items, orgId, admin = false) =>
  items.length
    ? items
        .slice()
        .map((event) => {
          const ended = new Date(event.ends_at) <= new Date();
          const response = event.responses?.[state.user?.id] || 'Awaiting your response';
          const counts = Object.values(event.responses || {});
          return `<article class="org-event"><div class="org-event-date"><span>${html(new Date(event.starts_at).toLocaleString(undefined, { month: 'short', timeZone: event.timezone }))}</span><b>${html(new Date(event.starts_at).toLocaleString(undefined, { day: 'numeric', timeZone: event.timezone }))}</b></div><div class="org-event-body"><div class="org-event-title"><h3>${html(event.title)}</h3><span class="tag">${event.cancelled_at ? 'Cancelled' : ended ? 'Ended' : admin ? `${counts.filter((value) => value === 'accepted').length}/${event.invited_ids.length} accepted` : html(response)}</span></div><p>${html(time(event))}</p>${event.location ? `<small>${html(event.location)}</small>` : ''}${event.description ? `<p class="org-message">${html(event.description)}</p>` : ''}<div class="org-event-actions">${!event.cancelled_at && !ended && event.invited_ids.includes(state.user?.id) ? `<label class="org-rsvp">Your RSVP<select aria-label="Your response to ${html(event.title)}" data-org-rsvp="${event.id}" data-org="${orgId}" data-revision="${event.revision ?? 0}"><option value="">Choose a response</option>${['accepted', 'tentative', 'declined'].map((value) => `<option value="${value}" ${response === value ? 'selected' : ''}>${value[0].toUpperCase() + value.slice(1)}</option>`).join('')}</select></label>` : ''}<button type="button" class="button small" data-org-calendar="${event.id}" data-org="${orgId}">${event.cancelled_at ? 'Download cancellation' : 'Add to calendar'}</button>${admin && !event.cancelled_at && !ended ? `<button type="button" class="link-danger org-cancel" data-org-cancel="${event.id}" data-org="${orgId}">Cancel event</button>` : ''}</div>${admin ? `<details class="org-attendance"><summary>Invitation responses</summary><ul>${event.invited_ids.map((id) => `<li>${html(state.organizationData?.people.find((person) => person.id === id)?.name || 'Former member')} <span>${html(event.responses?.[id] || 'Pending')}</span></li>`).join('')}</ul></details>` : ''}${admin && !event.cancelled_at && new Date(event.starts_at) > new Date() ? rescheduleForm(event, orgId) : ''}</div></article>`;
        })
        .join('')
    : '<p class="org-empty">No invitations yet. A little space for what comes next.</p>';

const announcements = (items) =>
  items.length
    ? items
        .map(
          (item) =>
            `<article class="org-announcement"><small>${html(dayLabel(item.created_at))} · Organization announcement</small><h3>${html(item.title)}</h3><p class="org-message">${html(item.message)}</p></article>`,
        )
        .join('')
    : '<p class="org-empty">Your next update can bring everyone onto the same page.</p>';

const feedOverview = () => {
  const feeds = state.organizationFeed || [];
  if (state.organizationError)
    return `<section class="card org-feed"><h2>From your organization</h2><p role="status">${html(state.organizationError)}</p><button class="button" data-org-refresh>Try again</button></section>`;
  if (!feeds.some((feed) => feed.announcements.length || feed.events.length)) {
    if (state.organizationLoading && !feeds.length)
      return '<section class="card org-feed"><h2>From your organization</h2><p role="status">Loading organization updates…</p></section>';
    if (!state.organizations?.length) return '';
    return `<section class="card org-feed"><div class="card-head"><div><h2>From your organization</h2><p>${state.organizationLoading ? 'Refreshing your organization updates…' : 'Updates for everyone. Invitations just for you.'}</p></div><button type="button" class="button small" data-org-refresh>Refresh</button></div><p class="org-empty">No organization updates yet. Announcements and invitations will appear here.</p></section>`;
  }
  return `<section class="card org-feed"><div class="card-head"><div><h2>From your organization</h2><p>${state.organizationLoading ? 'Refreshing · showing the last loaded updates.' : 'Updates for everyone. Invitations just for you.'}</p></div><button type="button" class="button small" data-org-refresh>Refresh</button></div>${feeds.map((feed) => `<section class="org-feed-section"><h3>${html(feed.name)}</h3>${announcements(feed.announcements.slice(0, 3))}${events(feed.events.filter((event) => event.cancelled_at || new Date(event.ends_at) > new Date()).slice(-5), feed.organization_id)}</section>`).join('')}</section>`;
};

export const organizationEventsOn = (day) =>
  (state.organizationFeed || []).flatMap((feed) =>
    feed.events.filter(
      (event) =>
        !event.cancelled_at &&
        event.responses?.[state.user?.id] !== 'declined' &&
        localDay(new Date(event.starts_at), state.project?.timezone) <= day &&
        localDay(new Date(new Date(event.ends_at).getTime() - 1), state.project?.timezone) >= day,
    ),
  );

const eventCalendar = () => {
  const feeds = (state.organizationFeed || []).filter((feed) => feed.events.length);
  if (state.organizationError)
    return `<section class="card org-feed"><h2>Your organization calendar</h2><p role="status">${html(state.organizationError)}</p><button class="button" data-org-refresh>Try again</button></section>`;
  if (!feeds.length) {
    if (state.organizationLoading && !state.organizationFeed.length)
      return '<section class="card org-feed"><h2>Your organization calendar</h2><p role="status">Loading organization invitations…</p></section>';
    if (!state.organizations?.length) return '';
    return `<section class="card org-feed"><div class="card-head"><div><h2>Your organization calendar</h2><p>${state.organizationLoading ? 'Refreshing your organization calendar…' : 'Event invitations and your responses.'}</p></div><button type="button" class="button small" data-org-refresh>Refresh</button></div><p class="org-empty">No organization event invitations yet.</p></section>`;
  }
  return `<section class="card org-feed"><div class="card-head"><div><h2>Your organization calendar</h2><p>${state.organizationLoading ? 'Refreshing · showing the last loaded calendar.' : 'Event invitations and your responses. Downloads are separate from the team subscription feed.'}</p></div><button class="button small" data-org-refresh>Refresh</button></div>${feeds
    .map(
      (feed) =>
        `<h3>${html(feed.name)}</h3>${events(
          feed.events.filter((event) => new Date(event.ends_at) > new Date()),
          feed.organization_id,
        )}`,
    )
    .join('')}</section>`;
};

export const organizationDashboard = () => {
  const org = selected();
  let top = `<div class="page-head"><div class="page-title"><p class="page-eyebrow">Organization operations</p><div class="title-row"><h1>Organization</h1><span class="title-tag">Admin workspace</span></div><p class="subhead">One place to bring your people together.</p></div><div class="page-actions">${
    adminOrganizations().length
      ? `<label class="org-switch">Organization<select id="org-select">${adminOrganizations()
          .map(
            (item) =>
              `<option value="${item.id}" ${item.id === state.organizationId ? 'selected' : ''}>${html(optionLabel(item.name))}</option>`,
          )
          .join('')}</select></label>`
      : ''
  }<button type="button" class="button" data-org-refresh>Refresh</button><button type="button" class="button" data-view="overview">Work dashboard</button></div></div>`;
  if (state.organizationLoading && !current())
    return `${top}<section class="card"><p role="status">Loading your organization…</p></section>`;
  if (state.organizationError)
    return `${top}<section class="card"><h2>Couldn’t load the organization</h2><p role="status">${html(state.organizationError)}</p></section>`;
  if (!org || !current())
    return `${top}<section class="card"><h2>Organization admin access required</h2><p>Your work dashboard is unchanged. An organization owner can grant this separate role.</p></section>`;
  const data = state.organizationData;
  if (state.organizationLoading)
    top +=
      '<p class="muted-note" role="status">Refreshing organization details… Showing the last loaded information.</p>';
  const insights = organizationPulse() + organizationScheduling();
  const upcoming = data.events.filter(
    (event) => !event.cancelled_at && new Date(event.ends_at) > new Date(),
  );
  return `${top}<section class="org-hero"><div><p class="eyebrow">${html(org.name)} · Organization admin</p><h2>A shared direction.<br>A stronger organization.</h2><p>Reach every team, know your people, and make room for the moments that matter.</p><div class="org-hero-actions"><a class="button" href="#org-announcement-compose">Write an update</a><a class="button" href="#org-event-compose">Bring people together</a></div></div><div class="org-hero-orbit" aria-hidden="true"><i></i><i></i><i></i><b>${html(initials(org.name))}</b></div></section>
    <div class="org-stats"><article class="card"><small>People</small><strong>${data.people.length}</strong><span>Across your organization</span></article><article class="card"><small>Workspaces</small><strong>${data.projects.length}</strong><span>Independent teams, shared direction</span></article><article class="card"><small>Upcoming events</small><strong>${upcoming.length}</strong><span>Invitations with a clear response</span></article></div>${insights}
    <div class="org-grid"><section class="card" id="org-announcement-compose"><div class="card-head"><div><h2>Say it to everyone</h2><p>A clear update, delivered to every member’s Arc dashboard.</p></div></div><form id="org-announcement-form"><label>Title<input id="org-announcement-title" name="title" required maxlength="140" placeholder="What should everyone know?" /></label><label>Message<textarea id="org-announcement-message" name="message" required maxlength="5000" rows="5" placeholder="Share a decision, celebrate a milestone, or set the direction."></textarea></label><p class="muted-note">Visible to all current organization members. In-app delivery, not email.</p><p class="org-form-status" role="status"></p><button class="button dark" type="submit">Publish announcement</button></form></section>
    <section class="card" id="org-event-compose"><div class="card-head"><div><h2>Make time together</h2><p>Book in Arc. Invite everyone, or choose your people.</p></div></div><form id="org-event-form"><label>Event title<input id="org-event-title" name="title" required maxlength="140" placeholder="Town hall, workshop, or a moment to celebrate" /></label><div class="org-form-pair"><label>Starts<input id="org-event-start" name="starts_at" type="datetime-local" required /></label><label>Ends<input id="org-event-end" name="ends_at" type="datetime-local" required /></label></div><p class="muted-note">Times entered in this device’s timezone: ${html(Intl.DateTimeFormat().resolvedOptions().timeZone)}. Conflicts with Arc events, leave or 1-on-1s are blocked.</p><label>Location or meeting link<input id="org-event-location" name="location" maxlength="500" placeholder="A room or a video meeting link" /></label><label>Invitation note<textarea id="org-event-description" name="description" rows="2" maxlength="3000"></textarea></label><label>Invite<select id="org-event-audience" name="audience"><option value="organization">Everyone in ${html(optionLabel(org.name))}</option><option value="selected">Selected people</option></select></label><fieldset id="org-attendee-picker" hidden><legend>Choose attendees</legend><div class="org-attendee-list">${data.people.map((person) => `<label><input id="org-invite-${person.id}" type="checkbox" name="attendee" value="${person.id}" />${html(person.name)}</label>`).join('')}</div></fieldset><p class="muted-note">Invites reserve Arc calendar time until declined. Audience is fixed when booked; new members are not added automatically. Google/Outlook calendars can import the download.</p><p class="org-form-status" role="status"></p><button class="button dark" type="submit">Send invitations</button></form></section></div>
    ${timeOffPanel(true)}
    <section class="card org-directory" id="org-directory"><div class="card-head"><div><h2>Your people</h2><p>Public profiles and responsibilities across every workspace. Private reviews and journals stay private.</p></div><label class="org-search">Find a person<input id="org-person-search" type="search" placeholder="Name, email, role or skill" /></label></div><div class="org-directory-list">${data.people.map((person) => `<details class="org-person" id="org-person-${person.id}" data-org-person="${html(`${person.name} ${person.email} ${person.title} ${person.skills}`.toLowerCase())}"><summary><span class="avatar">${html(initials(person.name))}</span><span><b>${html(person.name)}</b><small>${html(person.title || [...new Set(person.projects.flatMap((project) => [project.lead ? 'Team lead' : '', project.manager ? 'Manager' : '']).filter(Boolean))].join(' · ') || 'Team member')}</small></span><span class="tag">${person.admin ? 'Org admin' : `${person.projects.length} workspace${person.projects.length === 1 ? '' : 's'}`}</span></summary><div class="org-person-details"><p><b>Email</b><span>${html(person.email)}</span></p><p><b>Skills</b><span>${html(person.skills || 'Not added yet')}</span></p><p><b>Daily capacity</b><span>${person.capacity_hours_per_day == null ? 'Not set' : `${person.capacity_hours_per_day} hours`}</span></p>${person.projects.map((project) => `<p><b>${html(project.name)}</b><span>${[project.lead ? 'Team lead' : 'Member', project.manager ? 'Manager' : ''].filter(Boolean).join(' · ')}${project.reports_to ? ` · Reports to ${html(data.people.find((p) => p.id === project.reports_to)?.name || 'assigned manager')}` : ''}</span></p>`).join('')}${roleControls(person, data)}</div></details>`).join('')}</div><p id="org-no-people" class="org-empty" hidden>No people match that search.</p></section>
    <div class="org-grid"><section class="card" id="org-updates"><div class="card-head"><div><h2>Organization updates</h2><p>Your latest messages to every team.</p></div></div>${announcements(data.announcements)}</section><section class="card" id="org-events"><div class="card-head"><div><h2>Events &amp; invitations</h2><p>Accepted, tentative or declined. No guesswork.</p></div></div>${events(data.events, org.id, true)}</section></div>`;
};

const roleControls = (person, data) =>
  `<div class="org-role-controls"><label class="workspace-check"><input type="checkbox" data-org-grant="${person.id}" data-org="${data.organization_id}" ${person.admin ? 'checked' : ''} ${person.id === data.owner_id ? 'disabled' : ''} />Organization admin · people, company time, expenses and calendars</label>${person.projects
    .map((assignment) => {
      const project = data.projects.find((row) => row.id === assignment.id);
      if (project?.access_policy !== 2) return '';
      const key = `${person.id}-${project.id}`;
      return `<details id="org-role-${key}"><summary>Manage roles · ${html(project.name)}</summary><form data-org-role-form="${person.id}" data-project="${project.id}" data-org="${data.organization_id}"><label class="workspace-check"><input id="org-lead-${key}" name="lead" type="checkbox" ${assignment.lead ? 'checked' : ''} ${person.id === project.owner_id ? 'disabled' : ''} />Team lead</label><label class="workspace-check"><input id="org-manager-${key}" name="manager" type="checkbox" ${assignment.manager ? 'checked' : ''} />Manager</label><label>Reports to<select id="org-report-${key}" name="reports_to"><option value="">No assigned manager</option>${(
        project.manager_ids || []
      )
        .filter((id) => id !== person.id)
        .map(
          (id) =>
            `<option value="${id}" ${assignment.reports_to === id ? 'selected' : ''}>${html(data.people.find((row) => row.id === id)?.name || 'Manager')}</option>`,
        )
        .join(
          '',
        )}</select></label><button type="submit" class="button small">Save workspace roles</button></form></details>`;
    })
    .join('')}</div>`;

const actions = new Set();
export const organizationFeed = () => feedOverview() + timeOffPanel();
export const organizationCalendar = () => eventCalendar() + timeOffPanel();

export const bindOrganization = (render) => {
  bindOrganizationCalendar(refreshOrganization, render);
  document
    .querySelectorAll('[data-org-refresh]')
    .forEach(
      (button) => (button.onclick = () => Promise.all([refreshOrganization(), refreshWorkspace()])),
    );
  document.querySelector('#org-select')?.addEventListener('change', (event) => {
    ++read;
    state.organizationId = event.target.value;
    state.organizationData = null;
    state.organizationError = '';
    state.organizationLoading = false;
    render();
    refreshOrganization();
  });
  const picker = document.querySelector('#org-attendee-picker');
  const audience = document.querySelector('#org-event-audience');
  const showAttendees = () => {
    if (picker) picker.hidden = audience?.value !== 'selected';
  };
  audience?.addEventListener('change', showAttendees);
  showAttendees();
  const search = document.querySelector('#org-person-search');
  const filterPeople = () => {
    const query = search?.value.trim().toLowerCase() || '';
    const rows = [...document.querySelectorAll('[data-org-person]')];
    rows.forEach((row) => (row.hidden = !row.dataset.orgPerson.includes(query)));
    const empty = document.querySelector('#org-no-people');
    if (empty) empty.hidden = rows.some((row) => !row.hidden);
  };
  search?.addEventListener('input', filterPeople);
  filterPeople();
  document.querySelectorAll('[data-org-role-form]').forEach((form) =>
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const token = state.token,
        org = form.dataset.org;
      const payload = {
        lead: form.elements.lead.checked,
        manager: form.elements.manager.checked,
        reports_to: form.elements.reports_to.value || null,
      };
      if (
        !(await confirmAction({
          title: 'Update workspace access?',
          description:
            'These roles control delivery planning and access to direct-report reviews and company submissions.',
          confirmLabel: 'Update roles',
        })) ||
        token !== state.token ||
        org !== state.organizationId
      )
        return;
      try {
        await apiRequest(
          `/projects/${form.dataset.project}/members/${form.dataset.orgRoleForm}/access`,
          { method: 'PUT', body: JSON.stringify(payload) },
          token,
        );
        if (token === state.token && org === state.organizationId) {
          await refreshOrganization();
          await refreshWorkspace();
          notify('Workspace roles updated.');
        }
      } catch (error) {
        if (token === state.token) notify(error.message);
      }
    }),
  );
  document.querySelectorAll('[data-org-grant]').forEach((input) =>
    input.addEventListener('change', async () => {
      const token = state.token,
        org = input.dataset.org,
        requested = input.checked;
      if (
        !(await confirmAction({
          title: requested
            ? 'Grant organization admin access?'
            : 'Remove organization admin access?',
          description:
            'Organization admins can manage roles, calendars, company timesheets and expense claims. This is separate from manager access.',
          confirmLabel: 'Update admin access',
        })) ||
        token !== state.token ||
        org !== state.organizationId
      ) {
        input.checked = !requested;
        return;
      }
      try {
        await apiRequest(
          `/organizations/${org}/members/${input.dataset.orgGrant}/role`,
          { method: 'PUT', body: JSON.stringify({ admin: requested }) },
          token,
        );
        if (token === state.token && org === state.organizationId) {
          await refreshOrganization();
          await refreshWorkspace();
        }
      } catch (error) {
        if (token === state.token) {
          input.checked = !requested;
          notify(error.message);
        }
      }
    }),
  );
  for (const kind of ['announcement', 'event']) {
    const form = document.querySelector(`#org-${kind}-form`);
    if (!form) continue;
    const token = state.token,
      orgId = state.organizationId;
    const key = `${token}:${orgId}:${kind}`;
    const sendKey = `${orgId}:${kind}`;
    const status = form.querySelector('.org-form-status');
    if (status && state.organizationSends[sendKey]?.error)
      status.textContent = state.organizationSends[sendKey].error;
    form.querySelector('button[type="submit"]').disabled = actions.has(key);
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (actions.has(key) || !current()) return;
      const fields = new FormData(form);
      if (
        kind === 'event' &&
        (!Number.isFinite(new Date(fields.get('starts_at')).getTime()) ||
          !Number.isFinite(new Date(fields.get('ends_at')).getTime()))
      ) {
        notify('Choose valid start and end times for the invitation.');
        return;
      }
      const payload =
        kind === 'announcement'
          ? { title: fields.get('title'), message: fields.get('message') }
          : {
              title: fields.get('title'),
              description: fields.get('description'),
              location: fields.get('location'),
              starts_at: new Date(fields.get('starts_at')).toISOString(),
              ends_at: new Date(fields.get('ends_at')).toISOString(),
              timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
              audience: fields.get('audience'),
              attendee_ids: fields.get('audience') === 'selected' ? fields.getAll('attendee') : [],
            };
      const fingerprint = JSON.stringify(payload);
      const previous = state.organizationSends[sendKey];
      actions.add(key);
      form.querySelector('button[type="submit"]').disabled = true;
      const here = () => state.token === token && state.organizationId === orgId;
      try {
        if (
          previous?.unknown &&
          previous.fingerprint !== fingerprint &&
          !(await confirmAction({
            title: 'The previous send was not confirmed',
            description:
              'Refresh and check the organization first. Sending changed text creates a new update or invitation, which could duplicate the previous one.',
            confirmLabel: 'Send a new version',
            cancelLabel: 'Keep and check',
          }))
        )
          return;
        if (!here()) return;
        const id = previous?.fingerprint === fingerprint ? previous.id : crypto.randomUUID();
        state.organizationSends[sendKey] = { id, fingerprint, unknown: true };
        await apiRequest(
          `/organizations/${orgId}/${kind === 'announcement' ? 'announcements' : 'events'}`,
          {
            method: 'POST',
            body: JSON.stringify({ id, ...payload }),
          },
          token,
        );
        if (!here()) return;
        delete state.organizationSends[sendKey];
        const latest = document.querySelector(`#org-${kind}-form`);
        if (latest && JSON.stringify([...new FormData(latest)]) === JSON.stringify([...fields])) {
          latest.reset();
        }
        notify(
          kind === 'announcement'
            ? 'Announcement published to the organization.'
            : 'Invitations sent in Arc.',
        );
        await refreshOrganization();
      } catch (error) {
        if (!here()) return;
        if (!error.retryable && state.organizationSends[sendKey])
          state.organizationSends[sendKey].unknown = false;
        const status = document.querySelector(`#org-${kind}-form .org-form-status`);
        if (status)
          status.textContent = error.retryable
            ? `${error.message} Send not confirmed. Refresh to check, or retry unchanged safely.`
            : error.message;
        if (state.organizationSends[sendKey])
          state.organizationSends[sendKey].error = status?.textContent || error.message;
        notify(error.message);
      } finally {
        actions.delete(key);
        if (here()) {
          const submit = document.querySelector(`#org-${kind}-form button[type="submit"]`);
          if (submit) submit.disabled = false;
        }
      }
    });
  }
  document
    .querySelectorAll('[data-org-rsvp], [data-org-cancel], [data-org-calendar]')
    .forEach((control) => {
      const token = state.token,
        orgId = control.dataset.org;
      const eventId =
        control.dataset.orgRsvp || control.dataset.orgCancel || control.dataset.orgCalendar;
      const key = `${token}:${orgId}:${eventId}`;
      control.disabled = actions.has(key);
      const act = async () => {
        if (actions.has(key) || (control.dataset.orgRsvp && !control.value)) return;
        actions.add(key);
        control.disabled = true;
        try {
          if (
            control.dataset.orgCancel &&
            !(await confirmAction({
              title: 'Cancel this event for everyone?',
              description:
                'Invitees will see the cancellation in Arc. Imported calendars need the cancellation download; they are not synced automatically.',
              confirmLabel: 'Cancel event',
              cancelLabel: 'Keep event',
            }))
          )
            return;
          if (state.token !== token) return;
          const base = `/organizations/${orgId}/events/${eventId}`;
          if (control.dataset.orgCalendar) {
            const { blob } = await requestBlob(`${base}/calendar`, {
              headers: { Authorization: `Bearer ${token}` },
            });
            if (state.token !== token) return;
            const url = URL.createObjectURL(blob),
              link = document.createElement('a');
            link.href = url;
            link.download = 'arc-event.ics';
            link.click();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
          } else {
            await apiRequest(
              control.dataset.orgCancel ? base : `${base}/response`,
              {
                method: control.dataset.orgCancel ? 'DELETE' : 'PUT',
                ...(control.dataset.orgRsvp
                  ? {
                      body: JSON.stringify({
                        response: control.value,
                        expected_revision: Number(control.dataset.revision),
                      }),
                    }
                  : {}),
              },
              token,
            );
            if (state.token !== token) return;
            await refreshOrganization();
          }
        } catch (error) {
          if (state.token === token) notify(error.message);
        } finally {
          actions.delete(key);
          control.disabled = false;
        }
      };
      control.addEventListener(control.tagName === 'SELECT' ? 'change' : 'click', act);
    });
};
