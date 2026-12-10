import { state } from './state.js';
import { dayLabel, html, localDay, notify } from './format.js';
import { apiRequest } from './api.js';
import { confirmAction } from './dialogs.js';
import { refreshWorkspace } from './workspace.js';

const localTime = (iso) => {
  const at = new Date(iso);
  return `${localDay(at)}T${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
};
const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const keyFor = (org, event) => `${org}:reschedule:${event.id}`;

export const rescheduleForm = (event, org) => {
  const saved = state.organizationSends[keyFor(org, event)];
  const draft = saved?.draft;
  const revision = draft?.revision ?? event.revision ?? 0;
  const stale = revision !== (event.revision ?? 0) && !saved?.unconfirmed;
  return `<details class="org-reschedule" id="reschedule-${event.id}"><summary>Reschedule event</summary><form data-reschedule-form="${event.id}" data-org="${org}" data-revision="${revision}"><div class="org-form-pair"><label>New start<input id="reschedule-start-${event.id}" name="start" type="datetime-local" required value="${html(draft?.start || localTime(event.starts_at))}"${saved?.unconfirmed ? ' disabled' : ''} /></label><label>New end<input id="reschedule-end-${event.id}" name="end" type="datetime-local" required value="${html(draft?.end || localTime(event.ends_at))}"${saved?.unconfirmed ? ' disabled' : ''} /></label></div><p class="muted-note">Times use ${html(zone())}. Current invitees remain invited. Everyone must RSVP again. Imported calendars need the updated download.</p>${stale ? '<p class="org-form-status" role="status">This event changed while you were editing. Start again from its latest schedule.</p>' : ''}${saved?.unconfirmed ? '<p role="status">The earlier change was not confirmed. Retry that exact change to check its saved result.</p>' : ''}<button type="submit" class="button small"${stale ? ' disabled' : ''}>${saved?.unconfirmed ? 'Confirm earlier change' : 'Review reschedule'}</button>${draft ? '<button type="button" class="link-quiet" data-reschedule-discard="' + event.id + '" data-org="' + org + '">Start again</button>' : ''}</form></details>`;
};

const timeOffRows = (rows, org, people = [], admin = false) =>
  rows
    .filter((row) => !row.cancelled_at && row.end_date >= localDay(new Date(), row.timezone))
    .map(
      (row) =>
        `<article class="org-time-off-row"><div><h3>${html(row.label)}</h3><p>${html(dayLabel(row.start_date))} – ${html(dayLabel(row.end_date))}${row.half_day ? ' · Half day' : ''} · ${html(row.timezone)}</p><small>${row.member_ids === null ? 'Everyone in the organization, including future members' : admin ? row.member_ids.map((id) => html(people.find((person) => person.id === id)?.name || 'Member')).join(', ') : 'Assigned to you'}</small></div>${admin ? `<button class="link-quiet" data-time-off-cancel="${row.id}" data-org="${org}">Cancel time off</button>` : ''}</article>`,
    )
    .join('');

export const timeOffPanel = (admin = false) => {
  if (state.organizationError) return '';
  if (!admin) {
    const feeds = (state.organizationFeed || []).filter((feed) =>
      (feed.time_off || []).some((row) => !row.cancelled_at && row.end_date >= localDay()),
    );
    return feeds.length
      ? `<section class="card"><h2>Organization time off</h2><p>Shared holidays and time off assigned to you. Planning and bookings account for these dates.</p>${feeds.map((feed) => `<h3>${html(feed.name)}</h3>${timeOffRows(feed.time_off, feed.organization_id)}`).join('')}</section>`
      : '';
  }
  const data = state.organizationData;
  if (
    !data ||
    data.organization_id !== state.organizationId ||
    !state.organizations?.some((org) => org.id === data.organization_id && org.admin)
  )
    return '';
  return `<section class="card org-time-off" id="org-time-off"><div class="card-head"><div><h2>Make room for time off</h2><p>One organization calendar. Every workspace plans around it.</p></div></div><form id="org-time-off-form" data-org="${data.organization_id}"><label>Calendar label<input id="org-time-off-label" name="label" required maxlength="120" placeholder="Public holiday, shutdown, or assigned time off" /></label><div class="org-form-pair"><label>From<input id="org-time-off-start" name="start_date" type="date" required min="${localDay()}" /></label><label>Until<input id="org-time-off-end" name="end_date" type="date" required min="${localDay()}" /></label></div><label>Applies to<select id="org-time-off-audience" name="audience"><option value="organization">Everyone in the organization</option><option value="selected">Selected people</option></select></label><fieldset id="org-time-off-picker" hidden><legend>Choose people</legend><div class="org-attendee-list">${data.people.map((person) => `<label><input id="time-off-person-${person.id}" type="checkbox" name="person" value="${person.id}" />${html(person.name)}</label>`).join('')}</div></fieldset><label class="workspace-check"><input id="org-time-off-half" name="half_day" type="checkbox" /> Half of one day</label><p class="muted-note">Dates use ${html(zone())}. Everyone-wide labels are shared; selected-person labels are visible only to those people and admins. Half days reduce capacity by half, but conservatively block bookings for that date.</p><button type="submit" class="button dark">Assign time off</button></form><div class="org-time-off-list">${timeOffRows(data.time_off || [], data.organization_id, data.people, true) || '<p class="org-empty">No upcoming organization time off yet.</p>'}</div></section>`;
};

const active = new Set();
export const bindOrganizationCalendar = (refresh, render) => {
  const form = document.querySelector('#org-time-off-form');
  const formToken = state.token;
  const formOrg = form?.dataset.org;
  const picker = document.querySelector('#org-time-off-picker');
  const audience = document.querySelector('#org-time-off-audience');
  if (picker) picker.hidden = audience?.value !== 'selected';
  audience?.addEventListener('change', () => {
    picker.hidden = audience.value !== 'selected';
  });
  const showRetry = () => {
    const saved = state.organizationSends[`${formOrg}:time-off`];
    if (!form || !saved?.unconfirmed || !saved.payload) return;
    let status = form.querySelector('.time-off-retry');
    if (!status) {
      status = document.createElement('p');
      status.className = 'time-off-retry';
      status.setAttribute('role', 'status');
      form.append(status);
    }
    status.textContent = 'Earlier assignment not confirmed. ';
    const restore = document.createElement('button');
    restore.type = 'button';
    restore.className = 'link-quiet';
    restore.textContent = 'Restore earlier values to retry';
    restore.onclick = () => {
      const p = saved.payload;
      for (const name of ['label', 'start_date', 'end_date']) form.elements[name].value = p[name];
      form.elements.half_day.checked = p.half_day;
      audience.value = p.member_ids === null ? 'organization' : 'selected';
      picker.hidden = p.member_ids === null;
      form.querySelectorAll('[name="person"]').forEach((input) => {
        input.checked = p.member_ids?.includes(input.value) || false;
      });
      form.querySelector('[type="submit"]').focus();
    };
    status.append(restore);
  };
  showRetry();
  form?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const token = formToken,
      org = formOrg,
      key = `${org}:time-off`;
    if (token !== state.token || org !== state.organizationId) return;
    if (active.has(`${token}:${key}`)) return;
    const data = new FormData(form);
    const payload = {
      label: data.get('label'),
      start_date: data.get('start_date'),
      end_date: data.get('end_date'),
      timezone: zone(),
      half_day: data.has('half_day'),
      member_ids: data.get('audience') === 'selected' ? data.getAll('person') : null,
    };
    const fingerprint = JSON.stringify(payload),
      previous = state.organizationSends[key];
    if (previous?.unconfirmed && previous.fingerprint !== fingerprint) {
      notify(
        'The earlier assignment was not confirmed. Restore its values and retry before assigning different time off.',
      );
      return;
    }
    const id = previous?.fingerprint === fingerprint ? previous.id : crypto.randomUUID();
    state.organizationSends[key] = { fingerprint, id, payload, unconfirmed: true };
    const button = event.submitter || form.querySelector('[type="submit"]');
    active.add(`${token}:${key}`);
    button.disabled = true;
    try {
      await apiRequest(
        `/organizations/${org}/time-off`,
        { method: 'POST', body: JSON.stringify({ ...payload, id }) },
        token,
      );
      if (token !== state.token || org !== state.organizationId) return;
      // Keep newer typing if this form changed during the send.
      if (JSON.stringify([...new FormData(form)]) === JSON.stringify([...data])) form.reset();
      delete state.organizationSends[key];
      form.querySelector('.time-off-retry')?.remove();
      await refresh();
      await refreshWorkspace();
      notify('Time off assigned across the organization.');
    } catch (error) {
      if (token !== state.token || org !== state.organizationId) return;
      if (error.status && error.status < 500) delete state.organizationSends[key];
      else showRetry();
      notify(
        error.status && error.status < 500
          ? error.message
          : 'Assignment not confirmed. Keep these values and retry to check the saved result.',
      );
    } finally {
      active.delete(`${token}:${key}`);
      if (button.isConnected) button.disabled = false;
    }
  });
  document.querySelectorAll('[data-time-off-cancel]').forEach((button) =>
    button.addEventListener('click', async () => {
      const token = state.token,
        org = button.dataset.org;
      if (
        !(await confirmAction({
          title: 'Cancel this time off?',
          description: 'Capacity is restored for these dates. Existing events are not changed.',
          confirmLabel: 'Cancel time off',
          cancelLabel: 'Keep time off',
        })) ||
        token !== state.token ||
        org !== state.organizationId
      )
        return;
      button.disabled = true;
      try {
        await apiRequest(
          `/organizations/${org}/time-off/${button.dataset.timeOffCancel}`,
          { method: 'DELETE' },
          token,
        );
        if (token === state.token && org === state.organizationId) {
          await refresh();
          await refreshWorkspace();
        }
      } catch (error) {
        if (token === state.token) notify(error.message);
      } finally {
        if (button.isConnected) button.disabled = false;
      }
    }),
  );
  document.querySelectorAll('[data-reschedule-form]').forEach((editor) => {
    const token = state.token,
      org = editor.dataset.org,
      id = editor.dataset.rescheduleForm,
      key = `${org}:reschedule:${id}`;
    editor.addEventListener('input', () => {
      const previous = state.organizationSends[key];
      if (previous?.unconfirmed) return;
      state.organizationSends[key] = {
        draft: {
          revision: previous?.draft?.revision ?? Number(editor.dataset.revision),
          start: editor.elements.start.value,
          end: editor.elements.end.value,
        },
      };
    });
    editor.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (active.has(`${token}:${key}`)) return;
      const saved = state.organizationSends[key];
      const draft = saved?.draft || {
        revision: Number(editor.dataset.revision),
        start: editor.elements.start.value,
        end: editor.elements.end.value,
      };
      let body;
      try {
        body = saved?.unconfirmed
          ? saved.body
          : {
              operation_id: crypto.randomUUID(),
              expected_revision: draft.revision,
              starts_at: new Date(draft.start).toISOString(),
              ends_at: new Date(draft.end).toISOString(),
              timezone: zone(),
            };
      } catch {
        notify('Choose valid start and end times.');
        return;
      }
      active.add(`${token}:${key}`);
      const button = event.submitter || editor.querySelector('[type="submit"]');
      button.disabled = true;
      try {
        if (
          !(await confirmAction({
            title: 'Reschedule for everyone?',
            description:
              'The invitation keeps its calendar ID. Everyone will be asked to RSVP again for the new time.',
            confirmLabel: 'Reschedule event',
            cancelLabel: 'Keep editing',
          })) ||
          token !== state.token ||
          org !== state.organizationId
        )
          return;
        state.organizationSends[key] = { draft, body, unconfirmed: true };
        await apiRequest(
          `/organizations/${org}/events/${id}/reschedule`,
          { method: 'POST', body: JSON.stringify(body) },
          token,
        );
        if (token !== state.token || org !== state.organizationId) return;
        delete state.organizationSends[key];
        await refresh();
        await refreshWorkspace();
        notify('New time saved. Invitees can RSVP again.');
      } catch (error) {
        if (token !== state.token || org !== state.organizationId) return;
        if (error.status && error.status < 500) state.organizationSends[key] = { draft };
        notify(error.message);
        render();
      } finally {
        active.delete(`${token}:${key}`);
        if (button.isConnected) button.disabled = false;
      }
    });
  });
  document.querySelectorAll('[data-reschedule-discard]').forEach((button) =>
    button.addEventListener('click', async () => {
      const token = state.token,
        key = `${button.dataset.org}:reschedule:${button.dataset.rescheduleDiscard}`;
      if (
        !(await confirmAction({
          title: 'Start from the latest schedule?',
          description:
            'This clears only the local edit. An earlier unconfirmed change may already be saved; refresh checks its current time.',
          confirmLabel: 'Start again',
        })) ||
        token !== state.token
      )
        return;
      delete state.organizationSends[key];
      await refresh();
      render();
    }),
  );
};
