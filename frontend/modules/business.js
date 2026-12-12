import { state } from './state.js';
import { dayLabel, html, localDay, momentLabel, notify, optionLabel } from './format.js';
import { apiRequest } from './api.js';
import { requestBlob } from './request.js';
import { confirmAction } from './dialogs.js';
import { refreshWorkspace } from './workspace.js';

export const monday = (day = localDay()) => {
  const date = new Date(`${day}T12:00:00`);
  date.setDate(date.getDate() - ((date.getDay() + 6) % 7));
  return localDay(date);
};
const dayAt = (week, offset) => {
  const date = new Date(`${week}T12:00:00`);
  date.setDate(date.getDate() + offset);
  return localDay(date);
};
const changed = () => document.dispatchEvent(new CustomEvent('aas:synced'));
let account = '',
  read = 0,
  due = 0;
const busy = new Map();
// Files stay in memory only; an uncertain upload can replay exactly its bytes/version.
const receiptUploads = new Map();
const receiptKey = (org, id) => `${org}:${id}`;
const receiptFor = (id) => receiptUploads.get(receiptKey(state.businessOrg, id));
const receiptPending = (id) => Boolean(receiptFor(id)?.file);
const receiptPicker = (row) => {
  const pending = receiptFor(row.id);
  return `<label class="button small">${row.receipt_id ? 'Replace receipt' : 'Attach receipt'}<input type="file" accept="application/pdf,image/png,image/jpeg" data-receipt-upload="${row.id}" data-version="${row.version}" ${pending?.file ? 'disabled' : ''} /></label>`;
};
const receiptNotice = (id) => {
  const pending = receiptFor(id);
  return pending
    ? `<p role="status" class="business-notice">${html(pending.message)}</p>${pending.file && pending.phase !== 'uploading' ? `<button type="button" class="button small" data-receipt-retry="${id}">Retry same receipt</button><button type="button" class="button small" data-receipt-discard="${id}">Discard pending upload</button>` : ''}`
    : '';
};
const scope = () => `${state.businessOrg}:${state.businessWeek}`;
const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
export const prepareBusinessAccount = () => {
  for (const entry of receiptUploads.values()) {
    if (
      entry.token !== state.token ||
      entry.org !== state.businessOrg ||
      state.view !== 'operations'
    )
      entry.controller?.abort();
  }
  if (account === state.token) return;
  for (const entry of receiptUploads.values()) entry.file = null;
  receiptUploads.clear();
  account = state.token;
  read++;
  due = 0;
  state.businessData = null;
  state.businessOrg = '';
  state.businessWeek = '';
  state.businessError = '';
  state.businessLoading = false;
  state.businessDrafts = {};
  state.businessPending = {};
  state.businessPreview = null;
  document.body.classList.remove('business-syncing');
};
export const refreshBusiness = async () => {
  const token = state.token,
    org = state.businessOrg,
    week = state.businessWeek,
    mine = ++read;
  if (!token || !org || !week) return;
  state.businessLoading = true;
  state.businessError = '';
  document.body.classList.add('business-syncing');
  changed();
  try {
    const data = await apiRequest(`/organizations/${org}/operations?week=${week}`, {}, token);
    if (
      token !== state.token ||
      org !== state.businessOrg ||
      week !== state.businessWeek ||
      mine !== read
    )
      return;
    state.businessData = data;
    // A successful save clears its draft before the refresh finishes. The
    // intermediate render can recreate that draft from the previous response;
    // throw away only such untouched copies once the fresh sheet is available.
    const cachedSheetDraft = state.businessDrafts[draftKey('sheet')];
    if (!cachedSheetDraft?.dirty) delete state.businessDrafts[draftKey('sheet')];
    state.businessError = '';
  } catch (error) {
    if (
      token !== state.token ||
      org !== state.businessOrg ||
      week !== state.businessWeek ||
      mine !== read
    )
      return;
    if ([401, 403, 404].includes(error.status)) state.businessData = null;
    state.businessError =
      error.status === 404
        ? 'Company operations are unavailable for this organization or server. For the updated local installation, use localhost:8001.'
        : error.message;
  } finally {
    if (mine === read) {
      state.businessLoading = false;
      document.body.classList.remove('business-syncing');
      due = Date.now() + 30_000;
      changed();
    }
  }
};
export const ensureBusiness = () => {
  if (state.view !== 'operations' || !state.token || !state.organizations?.length) return;
  if (!state.organizations.some((org) => org.id === state.businessOrg)) {
    state.businessOrg =
      state.organizations.find(
        (org) => org.id === state.organizationId || org.id === state.project?.organization_id,
      )?.id || state.organizations[0].id;
    state.businessData = null;
    due = 0;
  }
  state.businessWeek ||= monday();
  if (
    !state.businessLoading &&
    (Date.now() >= due || (!state.businessData && !state.businessError))
  )
    refreshBusiness();
};
const money = (row) => `${row.currency} ${Number(row.amount).toFixed(2)}`;
const hours = (sheet) =>
  hrs((sheet?.entries || []).reduce((total, entry) => total + entry.minutes, 0));
// 510 minutes → "8.5", 0 → "0": no trailing zeros, at most two decimals.
const hrs = (minutes) => String(Number((minutes / 60).toFixed(2)));
const titleCase = (text = '') => String(text).charAt(0).toUpperCase() + String(text).slice(1);
const name = (id) =>
  state.businessData?.people.find((person) => person.id === id)?.name ||
  (id === state.user?.id ? 'You' : 'Team member');
const reviewerChoices = (kind) =>
  kind === 'expense'
    ? state.businessData.expense_reviewers || state.businessData.reviewers
    : state.businessData.reviewers;
const reviewers = (id, kind) =>
  `<label>Send to<select id="business-reviewer-${id}" name="reviewer" required><option value="">Choose a reviewer</option>${reviewerChoices(
    kind,
  )
    .map((person) => `<option value="${person.id}">${html(person.name)}</option>`)
    .join('')}</select></label>`;
const draftKey = (kind, id = '') => `${state.businessOrg}:${kind}:${id || state.businessWeek}`;
const ownSheet = () => state.businessData?.sheets.find((sheet) => sheet.user_id === state.user?.id);
// API entries include nullable optional fields; local rows may omit them or
// use a different key order. Compare values, not their JSON representation.
const normalizedEntries = (entries) =>
  entries
    .filter((entry) => entry.minutes > 0)
    .map((entry) => ({
      day: entry.day,
      minutes: entry.minutes,
      project_id: entry.project_id || null,
      note: entry.note || '',
      source_log_id: entry.source_log_id || null,
      start_minute: entry.start_minute ?? null,
      end_minute: entry.end_minute ?? null,
    }));
const sheetDraft = () => {
  const key = draftKey('sheet');
  if (!state.businessDrafts[key]) {
    const saved = ownSheet();
    state.businessDrafts[key] = {
      version: saved?.version || 0,
      entries: saved?.entries.length
        ? structuredClone(saved.entries)
        : Array.from({ length: 7 }, (_, i) => ({
            day: dayAt(state.businessWeek, i),
            minutes: 0,
            note: '',
            project_id: null,
          })),
    };
  }
  return state.businessDrafts[key];
};
const pendingFor = (key) => state.businessPending[`${state.businessOrg}:${key}`];
const pendingNotice = (key) =>
  pendingFor(key)
    ? '<p class="business-notice" role="status">Earlier send not confirmed. Retry its exact saved request; changed values cannot be sent until it is confirmed.</p>'
    : '';
const submitForm = (kind, row) =>
  `<form data-business-submit="${row.id}" data-kind="${kind}" data-version="${row.version}">${reviewers(row.id, kind)}${reviewerChoices(kind).length ? '' : '<p class="business-notice">Another manager or organization admin must be assigned before you can submit. Self-approval is not allowed.</p>'}<button class="button small" type="submit" ${reviewerChoices(kind).length && !(kind === 'expense' && receiptPending(row.id)) ? '' : 'disabled'}>Submit ${kind === 'sheet' ? 'week' : 'claim'}</button>${pendingNotice(`${kind}:submit:${row.id}`)}</form>`;
const rowHistory = (id) => {
  const events = state.businessData.history.filter((event) => event.record_id === id);
  const history = events.length
    ? `<details id="business-history-${id}"><summary>Approval history</summary>${events.map((event) => `<p>${html(event.action.replaceAll('_', ' '))} · ${html(momentLabel(event.at))}${event.comment ? ` · ${html(event.comment)}` : ''}</p>`).join('')}</details>`
    : '';
  return history + receiptNotice(id);
};
const controls = (kind, row) => {
  const own = row.user_id === state.user?.id;
  if (own && row.status === 'submitted')
    return `<button class="button small" data-business-action="withdraw" data-kind="${kind}" data-id="${row.id}" data-version="${row.version}">Withdraw submission</button>`;
  if (!own && row.can_review && row.status === 'submitted')
    return `<form data-business-review="${row.id}" data-kind="${kind}" data-version="${row.version}"><label>Review note<textarea id="business-review-note-${kind}-${row.id}" name="comment" maxlength="1500" rows="2" placeholder="Required when returning for correction"></textarea></label><div class="org-event-actions"><button type="submit" class="button small" name="action" value="approve">Approve</button><button type="submit" class="button small" name="action" value="return">Return for correction</button></div>${pendingNotice(`${kind}:decision:${row.id}`)}</form>`;
  if (!own && row.can_record_paid && row.status === 'approved')
    return `<form data-business-paid="${row.id}" data-version="${row.version}"><label>External payment reference<input id="business-payment-reference-${row.id}" name="reference" required maxlength="120" placeholder="Transfer or payroll reference" /></label><p class="muted-note">Record a payment already made outside Arc. This does not transfer money.</p><button type="submit" class="button small">Record reimbursement</button>${pendingNotice(`expense:decision:${row.id}`)}</form>`;
  return '';
};

const minutesOf = (value) =>
  value.split(':').reduce((sum, part, i) => sum + Number(part) * (i ? 1 : 60), 0);
const clock = (minutes) =>
  minutes == null
    ? ''
    : `${String(Math.floor(minutes / 60) % 24).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
const timeInterval = (entry, i) =>
  `<details class="time-interval" id="time-interval-${i}"><summary>${entry.source_log_id ? 'Imported timer · ' : ''}Optional start/end</summary><label>Start<input id="time-start-${i}" data-time-clock name="start-${i}" type="time" value="${clock(entry.start_minute)}" /></label><label>End<input id="time-end-${i}" data-time-clock name="end-${i}" type="time" value="${clock(entry.end_minute)}" /></label><small>Same day; 00:00 end means midnight. Hours follow the entered interval.</small></details>`;
const previewPanel = () => {
  const preview = state.businessPreview;
  if (!preview || preview.scope !== scope()) return '';
  return `<section class="company-time-preview"><h3>Review timer imports</h3><p>${html(preview.note)}</p>${preview.entries.map((entry, i) => `<label class="workspace-check"><input type="checkbox" name="timer-preview" value="${i}" checked />${html(dayLabel(entry.day))} · ${hrs(entry.minutes)} h · ${html(entry.note)}</label>`).join('') || '<p>No unimported stopped timer logs for this week.</p>'}${preview.truncated ? '<p role="status">Only the first 70 logs are shown.</p>' : ''}<button type="button" class="button small" data-time-import>Import selected into draft</button></section>`;
};
const expensePolicyFields = (data, value) =>
  `<div class="org-form-pair"><label>Cost centre<select id="expense-cost-centre" name="cost_centre"><option value="">Not selected</option>${(data.policy?.cost_centres || []).map((centre) => `<option value="${html(centre)}" ${centre === value.cost_centre ? 'selected' : ''}>${html(centre)}</option>`).join('')}</select></label><label>Receipt exception explanation<textarea id="expense-receipt-exception" name="receipt_exception" maxlength="500" rows="2">${html(value.receipt_exception || '')}</textarea></label></div><p class="muted-note">${data.policy?.expense_enabled ? 'Company expense rules are enabled. Category/currency limits and receipt exceptions are checked when submitted.' : 'Standard receipt requirement applies; company-specific expense policies are not enabled.'} Duplicate receipts are flagged for an explicit approver review.</p>`;

export const businessDashboard = () => {
  const orgs = state.organizations || [];
  state.businessWeek ||= monday();
  const top = `<div class="page-head"><div class="page-title"><p class="page-eyebrow">Company operations</p><h1>Time &amp; expenses</h1><p class="subhead">A clear week. A clear path from claim to reimbursement.</p></div>${orgs.length ? `<div class="page-actions"><label>Organization<select id="business-org">${orgs.map((org) => `<option value="${org.id}" ${org.id === state.businessOrg ? 'selected' : ''}>${html(optionLabel(org.name))}</option>`).join('')}</select></label><label>Week starting Monday<input id="business-week" type="date" value="${state.businessWeek}" /></label><button class="button" data-business-refresh>Refresh</button></div>` : ''}</div>`;
  const data = state.businessData;
  const currentData =
    data && data.organization_id === state.businessOrg && data.week === state.businessWeek;
  if (state.businessError && !currentData)
    return `${top}<section class="card"><h2>Couldn’t load company operations</h2><p role="status">${html(state.businessError)}</p><button class="button" data-business-refresh>Try again</button></section>`;
  if (!currentData)
    return `${top}<section class="card"><p role="status">${orgs.length ? 'Loading your company workspace…' : state.organizations === null ? 'Loading your organizations…' : 'Join an organization to track time and expenses.'}</p></section>`;
  const refreshNotice = state.businessLoading
    ? '<p class="muted-note" role="status">Refreshing company operations… Showing the last loaded information.</p>'
    : state.businessError
      ? `<section class="card business-notice" role="alert"><p>${html(state.businessError)} Your last loaded records are still shown.</p><button type="button" class="button small" data-business-refresh>Retry refresh</button></section>`
      : '';
  const timeOn = Boolean(data.policy?.timesheet_enabled);
  const sheet = ownSheet(),
    editable = !sheet || ['draft', 'returned'].includes(sheet.status);
  const expenseOn = Boolean(data.policy?.expense_enabled);
  const draft = editable ? sheetDraft() : null;
  const stale = draft && draft.version !== (sheet?.version || 0);
  const sheetKey = `sheet:save:${scope()}`;
  const editor = !timeOn
    ? '<p class="business-notice">Weekly time entry is not enabled. An organization admin must agree the review and retention policy first.</p>'
    : editable
      ? `<form id="business-sheet-form"><div class="business-entry-list">${draft.entries
          .map(
            (entry, i) =>
              `<div class="business-entry" data-entry="${i}"><label><span>Day</span><select id="time-day-${i}" name="day-${i}">${Array.from(
                { length: 7 },
                (_, offset) => dayAt(data.week, offset),
              )
                .map(
                  (day) =>
                    `<option value="${day}" ${day === entry.day ? 'selected' : ''}>${html(new Date(`${day}T12:00:00`).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }))}</option>`,
                )
                .join(
                  '',
                )}</select></label><label><span>Hours</span><input id="time-hours-${i}" name="hours-${i}" type="number" min="0" max="24" step="any" value="${entry.minutes / 60}" /></label><label><span>Workspace</span><select id="time-project-${i}" name="project-${i}"><option value="">General work</option>${data.projects.map((project) => `<option value="${project.id}" ${entry.project_id === project.id ? 'selected' : ''}>${html(project.name)}</option>`).join('')}</select></label><label><span>Activity</span><input id="time-note-${i}" name="note-${i}" maxlength="500" value="${html(entry.note)}" placeholder="What did you work on?" /></label><button type="button" class="icon-button time-remove" data-time-remove="${i}" aria-label="Remove time row ${i + 1}" title="Remove this row">✕</button>${timeInterval(entry, i)}</div>`,
          )
          .join(
            '',
          )}</div><p class="muted-note">Actual time worked, recorded to the nearest minute. This is separate from sprint story work logs: do not count the same hours twice in your reports.</p>${stale ? '<p role="status">Your week changed in another window. Review the saved week before replacing your draft.</p>' : ''}${pendingNotice(sheetKey)}<div class="org-event-actions"><button type="button" class="button small" data-time-add>Add a time row</button><button type="button" class="button small" data-time-copy>Copy previous week</button><button type="button" class="button small" data-time-preview>Review timer logs</button><button type="submit" class="button dark" ${stale && !pendingFor(sheetKey) ? 'disabled' : ''}>${pendingFor(sheetKey) ? 'Confirm earlier save' : 'Save week'}</button><button type="button" class="button small" data-time-reset>Use saved week</button></div>${previewPanel()}</form>${sheet?.entries.length ? submitForm('sheet', sheet) : ''}`
      : `<p>This week is ${html(sheet.status)} and locked.</p>${controls('sheet', sheet)}`;
  const teamRows = data.people
    .map((person) => {
      const recorded = data.sheets.find((row) => row.user_id === person.id);
      return `<tr><th scope="row">${html(person.name)}</th>${Array.from({ length: 7 }, (_, i) => `<td>${hrs((recorded?.entries || []).filter((entry) => entry.day === dayAt(data.week, i)).reduce((sum, entry) => sum + entry.minutes, 0))}</td>`).join('')}<td>${hours(recorded)}h</td><td>${html(titleCase((recorded?.status || 'Not started').replaceAll('_', ' ')))}${recorded?.entries.length ? `<details id="time-details-${recorded.id}"><summary>Entries</summary><ul>${recorded.entries.map((entry) => `<li>${html(dayLabel(entry.day))} · ${hrs(entry.minutes)} h · ${html(entry.note || 'Work')}</li>`).join('')}</ul></details>` : ''}</td></tr>`;
    })
    .join('');
  const sheetReviews = [...data.sheets, ...(data.review_queue || [])].filter(
    (row) => row.user_id !== state.user?.id && row.status === 'submitted' && row.can_review,
  );
  const expenseCards = data.expenses
    .map(
      (row) =>
        `<article class="business-record"><div class="card-head"><div><h3>${html(row.title)}</h3><p>${html(name(row.user_id))} · ${html(dayLabel(row.expense_date))} · ${html(titleCase(row.category))}</p></div><div><b>${html(money(row))}</b><span class="tag">${html(row.status === 'paid' ? 'Reimbursed' : titleCase(row.status))}</span></div></div>${row.cost_centre ? `<p>Cost centre: ${html(row.cost_centre)}</p>` : ''}${row.receipt_exception ? `<p>Receipt exception: ${html(row.receipt_exception)}</p>` : ''}${[...(row.policy_issues || []), ...(row.warnings || [])].map((warning) => `<p class="business-notice">${html(warning)}</p>`).join('')}${row.note ? `<p>${html(row.note)}</p>` : ''}${row.review_comment ? `<p class="business-notice">Reviewer: ${html(row.review_comment)}</p>` : ''}${row.paid_at ? `<p>Recorded reimbursement: ${html(row.payment_reference)}</p>` : ''}<div class="org-event-actions">${row.receipt_id ? `<button type="button" class="button small" data-receipt-download="${row.id}">Download receipt</button>` : '<span>No receipt attached</span>'}${expenseOn && row.user_id === state.user?.id && ['draft', 'returned'].includes(row.status) ? `<button class="button small" type="button" data-expense-edit="${row.id}" ${receiptPending(row.id) ? 'disabled' : ''}>Edit claim</button>${receiptPicker(row)}` : ''}</div>${expenseOn && row.user_id === state.user?.id && ['draft', 'returned'].includes(row.status) ? submitForm('expense', row) : controls('expense', row)}${rowHistory(row.id)}</article>`,
    )
    .join('');
  const expenseKey = draftKey('expense', 'editor');
  const expenseDraft = state.businessDrafts[expenseKey] || {};
  return `${top}${refreshNotice}<div class="business-summary"><section class="card"><h2>Your week</h2><strong>${hours(sheet)} hours</strong><p>${html(titleCase(sheet?.status || 'Not started'))} · week of ${html(dayLabel(data.week))}</p></section><section class="card"><h2>Review queue</h2><strong>${sheetReviews.length + data.expenses.filter((row) => row.can_review && row.status === 'submitted').length}</strong><p>Timesheets and claims needing your decision</p></section><section class="card"><h2>Reimbursements</h2>${[...new Set(data.expenses.map((row) => row.currency))].map((currency) => `<p><b>${html(currency)} ${data.expenses.filter((row) => row.currency === currency && row.status === 'approved').reduce((sum, row) => sum + Math.round(Number(row.amount) * 100), 0) / 100}</b> approved, not recorded as reimbursed</p>`).join('') || '<p>No approved expenses awaiting reimbursement.</p>'}<small>Currencies are kept separate. No automatic payouts.</small></section></div>
    <section class="card business-card" id="weekly-time"><div class="card-head"><div><h2>Your weekly time</h2><p>Save as you go, then send the completed week for review.</p></div><span class="tag">${html(titleCase(sheet?.status || 'Draft'))}</span></div>${sheet?.review_comment ? `<p class="business-notice">${html(sheet.review_comment)}</p>` : ''}${editor}${sheet ? rowHistory(sheet.id) : ''}</section>
    <section class="card business-card"><div class="card-head"><div><h2>${data.admin ? 'Everyone’s week' : 'Visible weekly time'}</h2><p>${data.admin ? 'All organization members, including weeks not yet started. Hours per day.' : 'Your own week and submissions assigned to you. Private journals are not included.'}</p></div>${data.admin ? '<button class="button small" data-time-export>Download time CSV</button>' : ''}</div><div class="business-table-scroll"><table><thead><tr><th scope="col">Person</th>${Array.from({ length: 7 }, (_, i) => `<th scope="col">${html(new Date(`${dayAt(data.week, i)}T12:00:00`).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric' }))}</th>`).join('')}<th scope="col">Total</th><th scope="col">Status &amp; entries</th></tr></thead><tbody>${teamRows}</tbody></table></div>${sheetReviews.map((row) => `<article class="business-record"><h3>${html(name(row.user_id))} · Week of ${html(dayLabel(row.week))}</h3><p>${hours(row)} hours</p><ul>${row.entries.map((entry) => `<li>${html(dayLabel(entry.day))} · ${hrs(entry.minutes)} h · ${html(entry.note || 'Work')}</li>`).join('')}</ul>${controls('sheet', row)}</article>`).join('')}</section>
    <section class="card business-card" id="expense-compose">${expenseOn ? `<h2>${expenseDraft.id ? 'Edit your claim' : 'New expense claim'}</h2><p>Save the details, attach a private receipt, then choose your reviewer.</p><form id="business-expense-form"><label>Expense title<input id="expense-title" name="title" required maxlength="140" value="${html(expenseDraft.title || '')}" placeholder="Client visit, equipment, or another business expense" /></label><div class="org-form-pair"><label>Expense date<input id="expense-date" name="expense_date" type="date" required max="${localDay()}" value="${html(expenseDraft.expense_date || localDay())}" /></label><label>Amount<input id="expense-amount" name="amount" type="number" required min="0.01" max="10000000" step="0.01" value="${html(expenseDraft.amount || '')}" /></label><label>Currency<select id="expense-currency" name="currency">${['INR', 'USD', 'EUR', 'GBP', 'AUD', 'CAD', 'SGD'].map((value) => `<option ${value === (expenseDraft.currency || 'INR') ? 'selected' : ''}>${value}</option>`).join('')}</select></label><label>Category<select id="expense-category" name="category">${['travel', 'meals', 'equipment', 'software', 'other'].map((value) => `<option value="${value}" ${value === (expenseDraft.category || 'other') ? 'selected' : ''}>${titleCase(value)}</option>`).join('')}</select></label></div>${expensePolicyFields(data, expenseDraft)}<label>Business purpose<textarea id="expense-note" name="note" maxlength="1500" rows="2">${html(expenseDraft.note || '')}</textarea></label><p class="muted-note">Do not enter bank details or card numbers. Receipts require sign-in and are visible only to you, your assigned reviewer and organization admins.</p>${pendingNotice('expense:save')}<div class="org-event-actions"><button class="button dark" type="submit">${pendingFor('expense:save') ? 'Confirm earlier claim save' : 'Save expense draft'}</button><button type="button" class="button small" data-expense-reset>New claim</button></div></form>` : '<h2>Expense claims are not enabled</h2><p>Your organization admin must configure currencies, receipt handling, limits and reviewers before Arc collects expense data.</p>'}</section>
    <section class="card business-card" id="expense-claims"><div class="card-head"><div><h2>Claims &amp; reimbursements</h2><p>Draft → submitted → approved → reimbursed. Past claims remain visible.</p></div>${data.admin || data.finance ? '<button class="button small" data-expense-export>Download expense CSV</button>' : ''}</div>${expenseCards || '<p>No claims yet. A saved draft is the first step.</p>'}</section>`;
};

const base = () => `/organizations/${state.businessOrg}`;
const sendReceipt = async (entry, render) => {
  if (entry.phase === 'uploading' || entry.token !== state.token || entry.org !== state.businessOrg)
    return;
  const key = receiptKey(entry.org, entry.id);
  const controller = new AbortController();
  entry.controller = controller;
  entry.phase = 'uploading';
  entry.message = 'Uploading private receipt…';
  const current = () => receiptUploads.get(key) === entry && entry.token === state.token;
  const visible = () => current() && entry.org === state.businessOrg && state.view === 'operations';
  render({ keepTyped: true });
  try {
    await apiRequest(
      `/organizations/${entry.org}/expenses/${entry.id}/receipt?expected_version=${entry.version}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: entry.file,
        signal: controller.signal,
      },
      entry.token,
    );
    if (!current()) return;
    receiptUploads.delete(key);
    entry.file = null;
    if (entry.org === state.businessOrg && state.view === 'operations') {
      await refreshBusiness();
      if (entry.token === state.token && entry.org === state.businessOrg)
        notify('Private receipt attached.');
    }
  } catch (error) {
    if (!current()) return;
    entry.phase = error.retryable ? 'uncertain' : 'error';
    entry.message = error.retryable
      ? 'Receipt not confirmed. Retry the same receipt to check its saved result. The file is kept only in this session; discarding it does not undo a saved upload.'
      : error.message || 'The receipt could not be attached.';
    if (error.status === 429) entry.message += ` ${error.message}`;
    if (!error.retryable) entry.file = null;
    if (error.status === 409 && visible()) await refreshBusiness();
  } finally {
    entry.controller = null;
    if (
      entry.token === state.token &&
      entry.org === state.businessOrg &&
      state.view === 'operations'
    )
      render({ keepTyped: true });
  }
};
const saveDraftEntries = (form) => {
  const draft = sheetDraft();
  draft.dirty = true;
  draft.entries = [...form.querySelectorAll('[data-entry]')].map((row) => {
    const i = row.dataset.entry;
    const saved = sheetDraft().entries[Number(i)] || {};
    const start = form.elements[`start-${i}`]?.value || '',
      end = form.elements[`end-${i}`]?.value || '';
    return {
      source_log_id: saved.source_log_id || null,
      start_minute: start ? minutesOf(start) : null,
      end_minute: end ? (minutesOf(end) === 0 && start ? 1440 : minutesOf(end)) : null,
      day: form.elements[`day-${i}`].value,
      minutes: Math.round(Number(form.elements[`hours-${i}`].value) * 60),
      project_id: form.elements[`project-${i}`].value || null,
      note: form.elements[`note-${i}`].value,
    };
  });
};
const run = async (key, path, method, body, after, render) => {
  if (
    [...receiptUploads.values()].some(
      (entry) =>
        entry.file &&
        entry.org === state.businessOrg &&
        path.startsWith(`/organizations/${entry.org}/expenses/${entry.id}`),
    )
  ) {
    notify('Confirm or discard the pending receipt upload before changing this claim.');
    return;
  }
  const token = state.token,
    hereScope = scope(),
    org = state.businessOrg,
    busyKey = `${token}:${org}:${key}`;
  if (busy.has(busyKey)) return;
  const pending = pendingFor(key);
  if (pending && (pending.path !== path || pending.method !== method)) {
    notify('Confirm the earlier request before taking another action on this record.');
    return;
  }
  const ticket = {};
  busy.set(busyKey, ticket);
  const release = () => {
    if (busy.get(busyKey) === ticket) busy.delete(busyKey);
  };
  const command = pending || { path, method, body: { ...body, operation_id: crypto.randomUUID() } };
  const pendingKey = `${org}:${key}`;
  state.businessPending[pendingKey] = command;
  render({ keepTyped: true });
  try {
    await apiRequest(
      command.path,
      { method: command.method, body: JSON.stringify(command.body) },
      token,
    );
    if (token !== state.token || org !== state.businessOrg) return;
    delete state.businessPending[pendingKey];
    if (hereScope === scope()) after?.();
    await refreshBusiness();
    // Once the new record is visible, its next transition must be usable.
    // A slower inbox refresh is not an outstanding financial write.
    release();
    await refreshWorkspace();
    notify('Saved in Arc.');
  } catch (error) {
    if (token !== state.token || org !== state.businessOrg) return;
    if (!error.retryable) delete state.businessPending[pendingKey];
    notify(
      error.retryable
        ? 'Send not confirmed. Retry the same action to check its saved result.'
        : error.message,
    );
    if (error.status === 409) await refreshBusiness();
  } finally {
    release();
    if (token === state.token && hereScope === scope()) render({ keepTyped: true });
  }
};
const download = async (path, filename, token) => {
  const { blob } = await requestBlob(path, {
    headers: { Authorization: `Bearer ${state.token}` },
  });
  if (token !== state.token) return;
  const url = URL.createObjectURL(blob),
    link = document.createElement('a');
  link.href = url;
  const receiptSuffix = { 'application/pdf': 'pdf', 'image/png': 'png', 'image/jpeg': 'jpg' }[
    blob.type
  ];
  link.download =
    filename.startsWith('arc-receipt-') && receiptSuffix
      ? `${filename}.${receiptSuffix}`
      : filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};
export const bindBusiness = (render) => {
  if (state.view !== 'operations') return;
  const token = state.token,
    org = state.businessOrg,
    week = state.businessWeek;
  const here = () =>
    token === state.token && org === state.businessOrg && week === state.businessWeek;
  document.querySelectorAll('[data-business-refresh]').forEach((button) => {
    button.onclick = refreshBusiness;
  });
  document.querySelector('#business-org')?.addEventListener('change', (event) => {
    read++;
    state.businessOrg = event.target.value;
    state.businessData = null;
    state.businessError = '';
    state.businessLoading = false;
    due = 0;
    render();
    ensureBusiness();
  });
  document.querySelector('#business-week')?.addEventListener('change', (event) => {
    if (!event.target.value) return;
    read++;
    state.businessWeek = monday(event.target.value);
    state.businessData = null;
    state.businessError = '';
    state.businessLoading = false;
    due = 0;
    render();
    ensureBusiness();
  });
  const sheetForm = document.querySelector('#business-sheet-form');
  if (pendingFor(`sheet:save:${scope()}`))
    sheetForm
      ?.querySelectorAll('input, select, [data-time-add], [data-time-remove]')
      .forEach((field) => {
        field.disabled = true;
      });
  document
    .querySelectorAll('[data-business-review], [data-business-paid], [data-business-submit]')
    .forEach((form) => {
      const kind = form.dataset.kind || 'expense';
      const id =
        form.dataset.businessReview || form.dataset.businessPaid || form.dataset.businessSubmit;
      if (pendingFor(`${kind}:${form.dataset.businessSubmit ? 'submit' : 'decision'}:${id}`))
        form.querySelectorAll('input, select, textarea').forEach((field) => {
          field.disabled = true;
        });
    });
  sheetForm?.addEventListener('input', () => saveDraftEntries(sheetForm));
  sheetForm?.addEventListener('change', () => saveDraftEntries(sheetForm));
  sheetForm?.querySelectorAll('[data-time-clock]').forEach((input) =>
    input.addEventListener('change', () => {
      const i = input.closest('[data-entry]').dataset.entry;
      const start = sheetForm.elements[`start-${i}`].value,
        end = sheetForm.elements[`end-${i}`].value;
      if (start && end) {
        const duration = (minutesOf(end) || 1440) - minutesOf(start);
        if (duration > 0) sheetForm.elements[`hours-${i}`].value = duration / 60;
      }
      saveDraftEntries(sheetForm);
      const rows = sheetDraft().entries;
      const overlaps = rows.some(
        (row, index) =>
          row.start_minute != null &&
          rows
            .slice(index + 1)
            .some(
              (other) =>
                other.day === row.day &&
                other.start_minute != null &&
                row.start_minute < other.end_minute &&
                other.start_minute < row.end_minute,
            ),
      );
      let warning = sheetForm.querySelector('#time-overlap-warning');
      if (!warning) {
        warning = document.createElement('p');
        warning.id = 'time-overlap-warning';
        warning.setAttribute('role', 'status');
        sheetForm.append(warning);
      }
      warning.textContent = overlaps
        ? 'Overlapping time intervals: review these rows before submitting.'
        : '';
    }),
  );
  document.querySelector('[data-time-copy]')?.addEventListener('click', async () => {
    const token = state.token,
      selectedScope = scope(),
      week = state.businessWeek;
    if (pendingFor(`sheet:save:${selectedScope}`)) return;
    try {
      const previous = await apiRequest(`${base()}/operations?week=${dayAt(week, -7)}`, {}, token);
      if (token !== state.token || selectedScope !== scope()) return;
      const source = previous.sheets.find((row) => row.user_id === state.user?.id);
      if (!source?.entries.length) return notify('No recorded time in your previous week.');
      if (
        !(await confirmAction({
          title: 'Copy the previous week into this draft?',
          description:
            'Replace unsaved rows, shift dates by seven days and clear timer-source links. Review actual hours before saving; nothing is submitted.',
          confirmLabel: 'Copy into draft',
        })) ||
        token !== state.token ||
        selectedScope !== scope() ||
        pendingFor(`sheet:save:${selectedScope}`)
      )
        return;
      const allowed = new Set(state.businessData.projects.map((p) => p.id));
      sheetDraft().entries = source.entries.map((entry) => ({
        ...entry,
        day: dayAt(entry.day, 7),
        source_log_id: null,
        project_id: allowed.has(entry.project_id) ? entry.project_id : null,
      }));
      sheetDraft().dirty = true;
      state.businessPreview = null;
      render();
    } catch (error) {
      if (token === state.token && selectedScope === scope()) notify(error.message);
    }
  });
  document.querySelector('[data-time-preview]')?.addEventListener('click', async () => {
    const token = state.token,
      selectedScope = scope();
    try {
      const data = await apiRequest(
        `${base()}/time-preview?week=${state.businessWeek}&timezone=${encodeURIComponent(zone())}`,
        {},
        token,
      );
      if (token !== state.token || selectedScope !== scope()) return;
      state.businessPreview = { ...data, scope: selectedScope };
      render({ keepTyped: true });
    } catch (error) {
      if (token === state.token && selectedScope === scope()) notify(error.message);
    }
  });
  document.querySelector('[data-time-import]')?.addEventListener('click', () => {
    if (pendingFor(`sheet:save:${scope()}`) || state.businessPreview?.scope !== scope()) return;
    saveDraftEntries(sheetForm);
    const draft = sheetDraft(),
      ids = new Set(draft.entries.map((entry) => entry.source_log_id));
    const selected = [...sheetForm.querySelectorAll('[name="timer-preview"]:checked')]
      .map((input) => state.businessPreview.entries[Number(input.value)])
      .filter((entry) => !ids.has(entry.source_log_id));
    const rows = draft.entries.filter((entry) => entry.minutes > 0);
    if (rows.length + selected.length > 70)
      return notify('Select fewer logs; a week supports 70 rows.');
    draft.entries = [...rows, ...selected];
    draft.dirty = true;
    state.businessPreview = null;
    render();
    notify('Added to your draft. Review, then save when ready.');
  });
  document.querySelector('[data-time-add]')?.addEventListener('click', () => {
    const draft = sheetDraft();
    if (draft.entries.length >= 70) return notify('Use up to 70 time rows in one week.');
    draft.entries.push({ day: state.businessWeek, minutes: 0, project_id: null, note: '' });
    draft.dirty = true;
    render({ keepTyped: true });
  });
  document.querySelectorAll('[data-time-remove]').forEach((button) => {
    button.onclick = () => {
      const draft = sheetDraft();
      draft.entries.splice(Number(button.dataset.timeRemove), 1);
      draft.dirty = true;
      render();
    };
  });
  document.querySelector('[data-time-reset]')?.addEventListener('click', async () => {
    if (
      !(await confirmAction({
        title: 'Use the saved week?',
        description:
          'Your local edits will be cleared. An earlier unconfirmed save may already be stored; the latest record will be checked.',
      })) ||
      !here()
    )
      return;
    if (pendingFor(`sheet:save:${scope()}`)) return notify('Confirm the earlier save first.');
    delete state.businessDrafts[draftKey('sheet')];
    await refreshBusiness();
    if (here()) render();
  });
  sheetForm?.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!here()) return;
    saveDraftEntries(sheetForm);
    const draft = sheetDraft();
    run(
      `sheet:save:${scope()}`,
      `${base()}/timesheets/${week}`,
      'PUT',
      {
        expected_version: draft.version,
        entries: draft.entries.filter((entry) => entry.minutes > 0),
        timezone: zone(),
      },
      () => {
        delete state.businessDrafts[draftKey('sheet')];
      },
      render,
    );
  });
  const expenseForm = document.querySelector('#business-expense-form');
  if (pendingFor('expense:save'))
    expenseForm?.querySelectorAll('input, textarea, select').forEach((field) => {
      field.disabled = true;
    });
  expenseForm?.addEventListener('input', () => {
    const key = draftKey('expense', 'editor');
    state.businessDrafts[key] = {
      ...state.businessDrafts[key],
      ...Object.fromEntries(new FormData(expenseForm)),
    };
  });
  expenseForm?.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!here()) return;
    const key = draftKey('expense', 'editor');
    const draft = (state.businessDrafts[key] ||= {});
    draft.id ||= crypto.randomUUID();
    const payload = {
      ...Object.fromEntries(new FormData(expenseForm)),
      id: draft.id,
      expected_version: draft.version || 0,
      timezone: zone(),
    };
    run(
      'expense:save',
      `${base()}/expenses/${draft.id}`,
      'PUT',
      payload,
      () => {
        delete state.businessDrafts[key];
        const latest = document.querySelector('#business-expense-form');
        if (latest) {
          for (const name of ['title', 'amount', 'note', 'cost_centre', 'receipt_exception'])
            latest.elements[name].value = '';
          latest.elements.expense_date.value = localDay();
          latest.elements.currency.value = 'INR';
          latest.elements.category.value = 'other';
        }
      },
      render,
    );
  });
  document.querySelectorAll('[data-expense-edit]').forEach((button) => {
    button.onclick = () => {
      if (receiptPending(button.dataset.expenseEdit)) return;
      if (pendingFor('expense:save')) return notify('Confirm the earlier claim save first.');
      const record = state.businessData.expenses.find(
        (row) => row.id === button.dataset.expenseEdit,
      );
      state.businessDrafts[draftKey('expense', 'editor')] = { ...record };
      render();
      document.querySelector('#expense-title')?.focus();
    };
  });
  document.querySelector('[data-expense-reset]')?.addEventListener('click', async () => {
    if (pendingFor('expense:save')) return notify('Confirm the earlier claim save first.');
    if (
      !(await confirmAction({
        title: 'Start a new claim?',
        description: 'This clears the local editor. Saved expense claims stay in your list.',
      })) ||
      !here()
    )
      return;
    delete state.businessDrafts[draftKey('expense', 'editor')];
    render();
  });
  document.querySelectorAll('[data-business-submit]').forEach((form) =>
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (!here()) return;
      const kind = form.dataset.kind,
        id = form.dataset.businessSubmit;
      if (kind === 'sheet' && sheetForm) {
        saveDraftEntries(sheetForm);
        const saved = ownSheet();
        if (
          JSON.stringify(normalizedEntries(sheetDraft().entries)) !==
          JSON.stringify(normalizedEntries(saved.entries))
        )
          return notify('Save your changes before submitting the week.');
      }
      if (
        !(await confirmAction({
          title: `Submit this ${kind === 'sheet' ? 'week' : 'claim'}?`,
          description:
            'The saved record will be locked while your reviewer checks it. You can withdraw a pending submission.',
        })) ||
        !here()
      )
        return;
      run(
        `${kind}:submit:${id}`,
        `${base()}/${kind === 'sheet' ? 'timesheets' : 'expenses'}/${id}/submit`,
        'POST',
        {
          expected_version: Number(form.dataset.version),
          reviewer_id: form.elements.reviewer.value,
        },
        null,
        render,
      );
    }),
  );
  const decide = async (kind, id, version, action, comment = '', payment_reference = '') => {
    const key = `${kind}:decision:${id}`;
    const pending = pendingFor(key);
    if (pending && pending.body.action !== action)
      return notify('Confirm the earlier decision before making a different one.');
    if (
      !(await confirmAction({
        title:
          action === 'record_paid'
            ? 'Record this external reimbursement?'
            : `${action === 'approve' ? 'Approve' : action === 'return' ? 'Return' : 'Withdraw'} this submission?`,
        description:
          action === 'record_paid'
            ? 'Confirm the payment was made outside Arc. Arc will record the reference, not transfer money.'
            : 'This updates the saved approval status. Your decision remains in its history.',
      })) ||
      !here()
    )
      return;
    run(
      key,
      `${base()}/${kind === 'sheet' ? 'timesheets' : 'expenses'}/${id}/decision`,
      'POST',
      { expected_version: version, action, comment, payment_reference },
      null,
      render,
    );
  };
  document.querySelectorAll('[data-business-review]').forEach((form) =>
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      if (here())
        decide(
          form.dataset.kind,
          form.dataset.businessReview,
          Number(form.dataset.version),
          event.submitter?.value || 'approve',
          form.elements.comment.value,
        );
    }),
  );
  document.querySelectorAll('[data-business-action]').forEach((button) => {
    button.onclick = () => {
      if (here())
        decide(
          button.dataset.kind,
          button.dataset.id,
          Number(button.dataset.version),
          button.dataset.businessAction,
        );
    };
  });
  document.querySelectorAll('[data-business-paid]').forEach((form) =>
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      if (here())
        decide(
          'expense',
          form.dataset.businessPaid,
          Number(form.dataset.version),
          'record_paid',
          '',
          form.elements.reference.value,
        );
    }),
  );
  document.querySelectorAll('[data-receipt-upload]').forEach((input) =>
    input.addEventListener('change', async () => {
      const file = input.files[0];
      const id = input.dataset.receiptUpload;
      if (!file || !here() || receiptPending(id)) return;
      if (!file.size || file.size > 5 * 1024 * 1024) {
        notify('Receipts must be non-empty and no larger than 5 MB.');
        input.value = '';
        return;
      }
      if ([...receiptUploads.values()].filter((entry) => entry.file).length >= 4) {
        notify('Confirm or discard a pending receipt before adding another (up to four at once).');
        input.value = '';
        return;
      }
      const entry = {
        id,
        org,
        token,
        version: Number(input.dataset.version),
        file,
        phase: 'ready',
      };
      receiptUploads.set(receiptKey(org, id), entry);
      await sendReceipt(entry, render);
    }),
  );
  document.querySelectorAll('[data-receipt-retry]').forEach((button) => {
    button.onclick = () => {
      if (!here()) return;
      const entry = receiptFor(button.dataset.receiptRetry);
      if (entry?.file) void sendReceipt(entry, render);
    };
  });
  document.querySelectorAll('[data-receipt-discard]').forEach((button) => {
    button.onclick = async () => {
      const entry = receiptFor(button.dataset.receiptDiscard);
      if (!here() || !entry?.file || entry.phase === 'uploading') return;
      if (
        !(await confirmAction({
          title: 'Discard the pending receipt upload?',
          description:
            'This releases the selected file from this browser session. A receipt already saved on the server is not removed. Refresh and check the saved receipt before replacing it.',
          confirmLabel: 'Discard pending upload',
        })) ||
        !here()
      )
        return;
      if (receiptFor(entry.id) !== entry || entry.phase === 'uploading') return;
      receiptUploads.delete(receiptKey(org, entry.id));
      entry.file = null;
      await refreshBusiness();
      if (here()) render({ keepTyped: true });
    };
  });
  document.querySelectorAll('[data-receipt-download]').forEach((button) => {
    button.onclick = () =>
      download(
        `${base()}/expenses/${button.dataset.receiptDownload}/receipt`,
        `arc-receipt-${button.dataset.receiptDownload}`,
        token,
      ).catch((error) => {
        if (here()) notify(error.message);
      });
  });
  document.querySelector('[data-expense-export]')?.addEventListener('click', () =>
    download(`${base()}/expenses-export`, 'arc-expenses.csv', token).catch((error) => {
      if (here()) notify(error.message);
    }),
  );
  document.querySelector('[data-time-export]')?.addEventListener('click', () =>
    download(`${base()}/timesheets-export?week=${week}`, `arc-timesheets-${week}.csv`, token).catch(
      (error) => {
        if (here()) notify(error.message);
      },
    ),
  );
};
