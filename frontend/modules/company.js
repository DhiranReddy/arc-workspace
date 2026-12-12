import { state } from './state.js';
import { dayLabel, html, localDay, notify, optionLabel } from './format.js';
import { apiRequest } from './api.js';
import { confirmAction } from './dialogs.js';
import { refreshWorkspace } from './workspace.js';
import { refreshOrganization } from './organization.js';

let account = '',
  revision = 0,
  due = 0;
const busy = new Map();
const changed = () => document.dispatchEvent(new CustomEvent('aas:synced'));
const current = () => state.companyData?.organization_id === state.companyOrg;
const base = () => `/organizations/${state.companyOrg}`;
const cacheKey = (key) => `${state.companyOrg}:${key}`;
const draft = (key, value) => {
  const cached = state.companyDrafts[cacheKey(key)];
  if (
    (key === 'onboarding' || key === 'policy' || key.startsWith('employee:')) &&
    cached &&
    !cached.__dirty &&
    !pending(key) &&
    Object.keys(value).length > 1 &&
    cached.expected_version !== value.expected_version
  ) {
    state.companyDrafts[cacheKey(key)] = structuredClone(value);
  }
  return (state.companyDrafts[cacheKey(key)] ||= structuredClone(value));
};
const pending = (key) => state.companyPending[cacheKey(key)];
const checked = (value) => (value ? 'checked' : '');
const tasks = {
  profile: 'Complete my work profile',
  manager: 'Meet my manager and confirm responsibilities',
  policies: 'Read the company’s expense and leave policies',
  security: 'Review account security and enable two-step sign-in',
};
const handover = {
  handover: 'Handover reviewed',
  equipment: 'Equipment returned or recorded as not applicable',
  external_access: 'External accounts reviewed and revoked where necessary',
  approvals: 'Pending approvals and direct reports checked',
};
const options = (people, selected = '') =>
  people
    .map(
      (p) =>
        `<option value="${p.user_id || p.id}" ${(p.user_id || p.id) === selected ? 'selected' : ''}>${html(p.name)}</option>`,
    )
    .join('');
const field = (label, name, value, type = 'text', attributes = '') =>
  `<label>${label}<input id="company-${name}" name="${name}" type="${type}" value="${html(value ?? '')}" ${attributes} /></label>`;
const checks = (items, name, values = []) =>
  Object.entries(items)
    .map(
      ([key, label]) =>
        `<label class="workspace-check"><input type="checkbox" name="${name}" value="${key}" ${checked(values.includes(key))} />${html(label)}</label>`,
    )
    .join('');
const status = (key) =>
  pending(key)
    ? '<p class="business-notice" role="status">Earlier request unconfirmed. Fields are locked; confirm its exact request before making changes.</p>'
    : '';

export const prepareCompanyAccount = () => {
  if (account === state.token) return;
  account = state.token;
  revision++;
  due = 0;
  state.companyOrg = '';
  state.companyData = null;
  state.companyInvitations = [];
  state.companyError = '';
  state.companyLoading = false;
  state.companyDrafts = {};
  state.companyPending = {};
};
export const refreshCompany = async () => {
  const token = state.token,
    org = state.companyOrg,
    mine = ++revision;
  if (!token) return;
  state.companyLoading = true;
  state.companyError = '';
  changed();
  const here = () => token === state.token && org === state.companyOrg && mine === revision;
  try {
    const [invitations, data] = await Promise.all([
      apiRequest('/company-invitations', {}, token),
      org ? apiRequest(`/organizations/${org}/company`, {}, token) : null,
    ]);
    if (!here()) return;
    state.companyData = data;
    state.companyInvitations = invitations;
    state.companyError = '';
  } catch (error) {
    if (!here()) return;
    if ([401, 403, 404].includes(error.status)) {
      state.companyData = null;
      state.companyInvitations = [];
    }
    state.companyError = error.message;
  } finally {
    if (here()) {
      state.companyLoading = false;
      due = Date.now() + 30_000;
      changed();
    }
  }
};
export const ensureCompany = () => {
  if (
    state.view !== 'company' ||
    !state.token ||
    state.companyLoading ||
    state.organizations === null
  )
    return;
  if (!state.organizations.some((o) => o.id === state.companyOrg)) {
    const nextOrg =
      state.organizations.find((o) => o.id === state.project?.organization_id)?.id ||
      state.organizations[0]?.id ||
      '';
    if (nextOrg !== state.companyOrg) {
      state.companyOrg = nextOrg;
      state.companyData = null;
      due = 0;
    }
  }
  if (Date.now() >= due || (state.companyOrg && !current() && !state.companyError))
    refreshCompany();
};

const policyFields = [
  'timesheet_enabled',
  'expense_enabled',
  'currencies',
  'expense_limits',
  'cost_centres',
  'cost_centre_required',
  'receipt_required',
  'allow_receipt_exception',
  'receipt_quota_mb',
  'leave_requests_enabled',
  'leave_enabled',
  'annual_leave_days',
  'leave_accrual',
  'approval_overdue_days',
  'timesheet_reminders',
  'retain_financial_on_deletion',
];
const policyEditor = (data) => {
  const value = draft('policy', {
    ...Object.fromEntries(policyFields.map((key) => [key, data.policy[key]])),
    expected_version: data.policy.version,
  });
  const limits = [
    ...(value.expense_limits || []),
    { currency: 'INR', category: 'other', amount: '' },
  ].slice(0, 35);
  return `<details class="card business-card" id="company-policies"><summary>Company policies</summary><p>Rules are off until you explicitly enable them. Limits apply per claim, in the claim’s currency; no conversion or tax calculation.</p><form id="company-policy-form" data-company-form="policy">
    <h3>Time entry</h3><label class="workspace-check"><input name="timesheet_enabled" type="checkbox" ${checked(value.timesheet_enabled)} />Enable weekly time entry and approval</label><p>Keep this off until reviewers, reporting expectations and retention are agreed.</p>
    <h3>Expense rules</h3><label class="workspace-check"><input name="expense_enabled" type="checkbox" ${checked(value.expense_enabled)} />Enable expense claims and policy enforcement</label>
    <fieldset><legend>Allowed currencies</legend>${checks(Object.fromEntries(['INR', 'USD', 'EUR', 'GBP', 'AUD', 'CAD', 'SGD'].map((c) => [c, c])), 'currencies', value.currencies)}</fieldset>
    <h4>Category limits</h4><p>Leave an amount blank for no limit. Each category/currency combination can appear once.</p><div class="company-limits">${limits.map((limit, i) => `<div class="org-form-pair company-limit"><label>Currency<select name="limit-currency-${i}">${['INR', 'USD', 'EUR', 'GBP', 'AUD', 'CAD', 'SGD'].map((c) => `<option ${c === limit.currency ? 'selected' : ''}>${c}</option>`).join('')}</select></label><label>Category<select name="limit-category-${i}">${['travel', 'meals', 'equipment', 'software', 'other'].map((c) => `<option ${c === limit.category ? 'selected' : ''}>${c}</option>`).join('')}</select></label><label>Maximum amount<input name="limit-amount-${i}" type="number" min="0.01" max="10000000" step="0.01" value="${html(limit.amount)}" /></label></div>`).join('')}</div>
    <label>Cost centres, one per line<textarea id="company-cost-centres" name="cost_centres" rows="3">${html((value.cost_centres || []).join('\n'))}</textarea></label>
    ${['cost_centre_required', 'receipt_required', 'allow_receipt_exception'].map((key) => `<label class="workspace-check"><input name="${key}" type="checkbox" ${checked(value[key])} />${{ cost_centre_required: 'Require a cost centre', receipt_required: 'Require a receipt', allow_receipt_exception: 'Allow documented receipt exceptions' }[key]}</label>`).join('')}
    ${field('Receipt storage quota (MB)', 'receipt_quota_mb', value.receipt_quota_mb, 'number', 'min="5" max="100000" required')}
    <button type="button" class="button small" data-company-add-limit>Add another category limit</button><h3>Leave rules</h3><label class="workspace-check"><input name="leave_requests_enabled" type="checkbox" ${checked(value.leave_requests_enabled)} />Enable employee leave requests and manager approval</label><label class="workspace-check"><input name="leave_enabled" type="checkbox" ${checked(value.leave_enabled)} />Enforce leave allowance and accrual checks</label>${field('Annual allowance (working days)', 'annual_leave_days', value.annual_leave_days, 'number', 'min="0" max="366" step="0.1" required')}
    <label>Accrual<select id="company-leave-accrual" name="leave_accrual"><option value="annual" ${value.leave_accrual === 'annual' ? 'selected' : ''}>Annual allowance</option><option value="monthly_completed" ${value.leave_accrual === 'monthly_completed' ? 'selected' : ''}>Completed months, one twelfth per month</option></select></label><p>Monday–Friday, excluding whole-organization holidays. Half days count as 0.5. No carryover, country-specific rules or automatic legal entitlement.</p>
    <h3>Review and retention</h3>${field('Mark approvals overdue after (days)', 'approval_overdue_days', value.approval_overdue_days, 'number', 'min="1" max="30" required')}<label class="workspace-check"><input name="timesheet_reminders" type="checkbox" ${checked(value.timesheet_reminders)} />Show reminders for the previous week’s missing timesheet</label><label class="workspace-check"><input name="retain_financial_on_deletion" type="checkbox" ${checked(value.retain_financial_on_deletion)} />Require administrator retention review before an account with financial records can be deleted</label><p>Email reminders still require the employee’s opt-in and configured delivery. Retention review is not a legal/compliance policy; agree your company rules first.</p>
    ${value.expected_version !== data.policy.version ? '<p role="status">Policy changed elsewhere. Saving will require you to refresh and review.</p>' : ''}${status('policy')}<div class="org-event-actions"><button class="button dark" type="submit">${pending('policy') ? 'Confirm earlier policy save' : 'Save company policies'}</button><button class="button small" type="button" data-company-reset="policy">Use saved policy</button></div></form></details>`;
};

const directory = (data) =>
  `<section class="card business-card" id="company-people"><h2>People &amp; lifecycle</h2><p>Company membership is independent of workspace membership. Offboarding preserves history and signs the person out on all devices.</p>${data.people
    .map((person) => {
      const key = `employee:${person.user_id}`,
        value = draft(key, { ...person, expected_version: person.version });
      return `<details id="company-person-${person.user_id}" class="company-person"><summary>${html(person.name)} <span class="tag">${[person.admin ? 'Org admin' : '', person.finance ? 'Finance' : '', person.department || ''].filter(Boolean).join(' · ') || 'Member'}</span></summary><form data-company-form="${key}" data-person="${person.user_id}"><div class="org-form-pair"><label>Department<input name="department" maxlength="80" value="${html(value.department)}" /></label><label>Location<input name="location" maxlength="80" value="${html(value.location)}" /></label><label>Start date<input name="start_date" type="date" value="${html(value.start_date || '')}" /></label><label>Leave allowance override<input name="leave_allowance" type="number" min="0" max="366" step="0.1" value="${html(value.leave_allowance ?? '')}" placeholder="Use company allowance" /></label></div>${status(key)}<div class="org-event-actions"><button class="button dark" type="submit">Save employee details</button><button class="button small" type="button" data-company-reset="${key}">Use saved details</button></div></form>
    <label class="workspace-check"><input type="checkbox" data-company-finance="${person.user_id}" ${checked(person.finance)} />Finance · submitted expenses and reimbursement records, not private journals or manager feedback</label><p>Onboarding: ${person.completed_tasks.length} / 4 acknowledged.</p>
    ${person.user_id === state.user?.id ? '' : `<details id="company-offboard-${person.user_id}"><summary>Offboarding checklist</summary><form data-company-form="offboard:${person.user_id}" data-person="${person.user_id}" data-version="${person.version}">${checks(handover, 'completed_tasks')}<label>Replacement reviewer/manager<select name="replacement_id"><option value="">No reassignment needed</option>${options(data.people.filter((p) => p.user_id !== person.user_id))}</select></label><label>Confirm the employee’s name<input name="confirm_name" required placeholder="${html(person.name)}" /></label><p>Ownership must be transferred first. A replacement must already hold the required manager/reviewer role. External access revocation is a manual checklist, not an integration.</p>${status(`offboard:${person.user_id}`)}<button class="button small danger" type="submit">Offboard employee</button></form></details>`}</details>`;
    })
    .join('')}</section>`;

export const companyDashboard = () => {
  const orgs = state.organizations || [],
    data = current() ? state.companyData : null;
  let top = `<div class="page-head"><div class="page-title"><p class="page-eyebrow">Your company, connected</p><h1>Company hub</h1><p class="subhead">Clear responsibilities. Thoughtful policies. A smoother working day.</p></div>${orgs.length ? `<div class="page-actions"><label>Organization<select id="company-org"><option value="">Choose organization</option>${orgs.map((o) => `<option value="${o.id}" ${o.id === state.companyOrg ? 'selected' : ''}>${html(optionLabel(o.name))}</option>`).join('')}</select></label><button class="button" data-company-refresh>Refresh</button></div>` : ''}</div>`;
  const invitations = (state.companyInvitations || [])
    .map(
      (i) =>
        `<article class="company-invitation"><h3>Join ${html(i.name)}</h3><p>Expires ${html(dayLabel(i.expires_at))}. Your account joins as a member, not an administrator.</p><button class="button small" data-company-accept="${i.id}">Accept company invitation</button></article>`,
    )
    .join('');
  const hasCachedCompanyData = Boolean(data || state.companyInvitations?.length);
  if (state.companyError && !hasCachedCompanyData)
    return `${top}<section class="card"><h2>Company hub unavailable</h2><p role="status">${html(state.companyError)}</p><button class="button" data-company-refresh>Try again</button></section>`;
  const refreshNotice =
    state.companyLoading && hasCachedCompanyData
      ? '<p class="muted-note" role="status">Refreshing company details… Showing the last loaded information.</p>'
      : state.companyError
        ? `<section class="card business-notice" role="alert"><p>${html(state.companyError)} Your last loaded company information is still shown.</p><button type="button" class="button small" data-company-refresh>Retry refresh</button></section>`
        : '';
  top += refreshNotice;
  if (!data)
    return `${top}<section class="card business-card">${invitations || `<p role="status">${state.companyLoading || state.organizations === null ? 'Loading company workspace…' : 'Your organization owner can invite your sign-in email. No workspace project is required to join.'}</p>`}</section>`;
  const profile = draft('onboarding', {
      completed_tasks: data.employee.completed_tasks,
      expected_version: data.employee.version,
    }),
    balance = data.leave_balance;
  return `${top}${invitations ? `<section class="card business-card">${invitations}</section>` : ''}<div class="business-summary"><section class="card"><h2>Your responsibilities</h2><strong>${data.admin ? 'Org admin' : data.finance ? 'Finance' : 'Team member'}</strong><p>${html(data.employee.department || 'Department not set')} · ${html(data.employee.location || 'Location not set')}</p></section><section class="card"><h2>Approvals awaiting you</h2><strong>${data.approvals.length}</strong><p>${data.approvals.filter((a) => a.overdue).length} overdue · oldest first</p></section><section class="card"><h2>Leave available</h2><strong>${balance.enabled ? `${html(balance.available)} days` : 'Not configured'}</strong><p>${balance.enabled ? `${html(balance.used)} used · ${html(balance.pending)} reserved · ${html(balance.accrued)} accrued` : 'Your admin needs to set company leave rules.'}</p><small>${balance.year} · annual/monthly rules, no carryover</small></section></div>
    <div class="org-grid"><section class="card business-card"><h2>Your onboarding</h2><p>Acknowledgements are saved to your company profile. They do not automatically verify external tasks.</p><form id="company-onboarding" data-company-form="onboarding">${checks(tasks, 'completed_tasks', profile.completed_tasks)}${status('onboarding')}<div class="org-event-actions"><button class="button dark" type="submit">Save onboarding progress</button><button class="button small" type="button" data-company-reset="onboarding">Use saved progress</button></div></form></section><section class="card business-card"><h2>Temporary approval cover</h2><p>Delegate your existing approvals for up to 91 days. Dates count in UTC, the organization’s shared clock. No chained delegation, self-approval, finance payout or journal access.</p><form id="company-delegate" data-company-form="delegation"><label>Delegate to<select name="delegate_id" required><option value="">Choose colleague</option>${options(data.delegation_targets)}</select></label><div class="org-form-pair">${field('From', 'start_date', localDay(new Date(), 'UTC'), 'date', 'required')}${field('Through', 'end_date', localDay(new Date(), 'UTC'), 'date', 'required')}</div>${checks({ sheet: 'Timesheets', expense: 'Expenses', leave: 'Leave' }, 'kinds')}${status('delegation')}<button class="button dark" type="submit">Set approval cover</button></form>${data.delegations.map((d) => `<p>${html(data.delegation_targets.find((p) => p.id === d.delegate_id)?.name || (d.delegate_id === state.user?.id ? 'You' : 'Colleague'))} · ${html(d.kinds.join(', '))} · ${html(dayLabel(d.start_date))} – ${html(dayLabel(d.end_date))} ${d.cancelled_at ? '· Cancelled' : d.user_id === state.user?.id || data.admin ? `<button class="link-quiet" data-company-cancel-delegation="${d.id}">Cancel cover</button>` : ''}</p>`).join('')}</section></div>
    <section class="card business-card" id="company-approvals"><div class="card-head"><div><h2>Approval centre</h2><p>Only submissions you currently have permission to review. Private drafts are not included.</p></div><button class="button small" data-company-refresh>Refresh queue</button></div>${data.approvals.map((a) => `<article class="business-record"><div class="card-head"><div><h3>${html(a.name)} · ${html(a.title)}</h3><p>${html(a.summary)}</p></div><span class="tag">${a.overdue ? 'Overdue · ' : ''}${a.age_days} days${a.delegated ? ' · Delegated' : ''}</span></div>${a.kind === 'leave' ? `<p>Team coverage: ${a.coverage.away_with_request} of ${a.coverage.team_size} people would be away at some point in this range. Existing approved absence only; pending requests are not included.</p><div class="org-event-actions"><button class="button small" data-company-leave="${a.id}" data-project="${a.project_id}" data-decision="approve">Approve leave</button><button class="button small" data-company-leave="${a.id}" data-project="${a.project_id}" data-decision="decline">Decline leave</button></div>` : `<button class="button small" data-company-review="${a.id}">Review ${a.kind === 'sheet' ? 'timesheet' : 'claim'}</button>`}</article>`).join('') || '<p>Your queue is clear. New submissions and delegated requests will appear here.</p>'}</section>
    ${data.admin ? `${policyEditor(data)}<section class="card business-card"><h2>Invite someone to the company</h2><p>No project membership required. The recipient signs in with this email and opens Company hub to accept. Invitations last seven days; this does not send email.</p><form id="company-invite" data-company-form="invitation">${field('Email address', 'email', '', 'email', 'required placeholder="name@company.com"')}${status('invitation')}<button class="button dark" type="submit">Create company invitation</button></form>${data.invitations.map((i) => `<p>${html(i.email)} · ${html(i.status.charAt(0).toUpperCase() + i.status.slice(1))}${i.status === 'pending' ? ` · expires ${html(dayLabel(i.expires_at))} <button class="link-quiet" data-company-cancel-invite="${i.id}">Cancel invitation</button>` : ''}</p>`).join('')}</section>${directory(data)}${readinessPanel(data)}` : ''}`;
};

// Each line names what this deployment actually runs, not a generic checklist.
const operatorChecks = (r) => {
  const database = { postgresql: 'PostgreSQL', mongodb: 'MongoDB' }[r.database];
  const providers = (r.sign_in_providers || []).map(
    (p) => ({ google: 'Google', github: 'GitHub' })[p],
  );
  return [
    database
      ? `${database} app user limited to reading and writing data: ${r.database_runtime_restricted ? 'yes' : 'no, it has admin rights'}`
      : 'Database: in-memory, for development only. Nothing survives a restart.',
    `Company HTTPS address: ${r.https_configured ? 'configured' : 'needs setup'}`,
    !r.receipt_uploads_enabled
      ? 'Receipt uploads: off. Expense claims work without attachments.'
      : `Receipt virus scanning: ${r.receipt_scanning_configured ? 'configured; check the scanner is running' : 'needs a scanner before receipts are accepted'}`,
    `Sign-in: email and password${providers.length ? `, ${providers.join(' and ')}` : ''}. Company SSO (SAML/OIDC) is not available yet.`,
    `Backups: run by your database host${r.database === 'mongodb' ? '; free Atlas clusters have none' : ''}. Rehearse a restore before the pilot.`,
  ];
};

const readinessPanel = (data) =>
  `<details class="card business-card" id="company-readiness"><summary>Before a company pilot</summary><p>These are configuration checks, not security or compliance certification. Scanner health, external backups and SSO require operator verification.</p><h3>Workflow decisions</h3><ul><li>Weekly time entry: ${data.policy.timesheet_enabled ? 'enabled' : 'disabled'}</li><li>Expense claims: ${data.policy.expense_enabled ? 'enabled' : 'disabled'}</li><li>Employee leave requests: ${data.policy.leave_requests_enabled ? 'enabled' : 'disabled'}</li></ul><h3>Operator checks</h3><ul>${operatorChecks(
    data.readiness || {},
  )
    .map((line) => `<li>${html(line)}</li>`)
    .join(
      '',
    )}</ul>${data.offboarded?.length ? `<h3>Former employees</h3>${data.offboarded.map((person) => `<p>${html(person.name)} · offboarded ${html(dayLabel(person.offboarded_at))} · history retained</p>`).join('')}` : ''}</details>`;

const policyValue = (form, version) => ({
  expected_version: version,
  ...Object.fromEntries(
    [
      'timesheet_enabled',
      'expense_enabled',
      'cost_centre_required',
      'receipt_required',
      'allow_receipt_exception',
      'leave_requests_enabled',
      'leave_enabled',
      'timesheet_reminders',
      'retain_financial_on_deletion',
    ].map((key) => [key, form.elements[key].checked]),
  ),
  currencies: new FormData(form).getAll('currencies'),
  cost_centres: form.elements.cost_centres.value
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean),
  expense_limits: [...form.querySelectorAll('.company-limit')]
    .map((row, i) => ({
      currency: form.elements[`limit-currency-${i}`].value,
      category: form.elements[`limit-category-${i}`].value,
      amount: form.elements[`limit-amount-${i}`].value,
    }))
    .filter((limit) => limit.amount),
  receipt_quota_mb: Number(form.elements.receipt_quota_mb.value),
  annual_leave_days: form.elements.annual_leave_days.value,
  leave_accrual: form.elements.leave_accrual.value,
  approval_overdue_days: Number(form.elements.approval_overdue_days.value),
});
const run = async (key, path, method, body, render, command = true) => {
  const token = state.token,
    org = state.companyOrg,
    storageKey = cacheKey(key),
    busyKey = `${token}:${storageKey}`;
  let selectedOrg = org;
  if (busy.has(busyKey)) return;
  const prior = pending(key);
  if (
    prior &&
    !(await confirmAction({
      title: 'Confirm the earlier request?',
      description: 'Arc will retry the exact unconfirmed request, not changed values.',
      confirmLabel: 'Confirm earlier request',
    }))
  )
    return;
  if (token !== state.token || org !== state.companyOrg) return;
  const request = prior || {
    path,
    method,
    body: command ? { ...body, operation_id: crypto.randomUUID() } : body,
  };
  state.companyPending[storageKey] = request;
  const ticket = {};
  busy.set(busyKey, ticket);
  render({ keepTyped: true });
  try {
    const result = await apiRequest(
      request.path,
      { method: request.method, body: JSON.stringify(request.body) },
      token,
    );
    if (token !== state.token || org !== state.companyOrg) return;
    delete state.companyPending[storageKey];
    delete state.companyDrafts[storageKey];
    await refreshOrganization();
    if (token !== state.token || org !== state.companyOrg) return;
    // Joining a second company should open that company, not the previously
    // selected one. Only change selection while the initiating scope is current.
    if (key.startsWith('accept:') && state.organizations?.some((o) => o.id === result?.id)) {
      selectedOrg = result.id;
      state.companyOrg = selectedOrg;
      state.companyData = null;
      state.companyError = '';
      revision++;
      due = 0;
    }
    await refreshCompany();
    if (token !== state.token || selectedOrg !== state.companyOrg) return;
    await refreshWorkspace();
    if (token !== state.token || selectedOrg !== state.companyOrg) return;
    notify('Company update saved.');
  } catch (error) {
    if (token !== state.token || selectedOrg !== state.companyOrg) return;
    if (!error.retryable) delete state.companyPending[storageKey];
    notify(
      error.retryable
        ? 'Request unconfirmed. Confirm the same request before sending changes.'
        : error.message,
    );
    if ([401, 403, 404].includes(error.status)) {
      state.companyData = null;
      state.companyError = error.message;
    }
    if (error.status === 409) await refreshCompany();
  } finally {
    if (busy.get(busyKey) === ticket) busy.delete(busyKey);
    if (token === state.token && selectedOrg === state.companyOrg) render({ keepTyped: true });
  }
};

export const bindCompany = (render) => {
  document.querySelector('#company-org')?.addEventListener('change', (e) => {
    state.companyOrg = e.target.value;
    state.companyData = null;
    state.companyError = '';
    state.companyLoading = false;
    revision++;
    due = 0;
    render();
    refreshCompany();
  });
  document.querySelectorAll('[data-company-refresh]').forEach((b) => (b.onclick = refreshCompany));
  document.querySelectorAll('[data-company-reset]').forEach(
    (b) =>
      (b.onclick = async () => {
        if (pending(b.dataset.companyReset)) return notify('Confirm the earlier request first.');
        if (
          await confirmAction({
            title: 'Use saved values?',
            description: 'Discard this unsaved editor and load the saved record.',
            confirmLabel: 'Use saved values',
          })
        ) {
          delete state.companyDrafts[cacheKey(b.dataset.companyReset)];
          render();
        }
      }),
  );
  document.querySelector('[data-company-add-limit]')?.addEventListener('click', () => {
    const form = document.querySelector('#company-policy-form');
    if (pending('policy')) return;
    state.companyDrafts[cacheKey('policy')] = policyValue(
      form,
      draft('policy', {}).expected_version,
    );
    render({ keepTyped: true });
  });
  document.querySelectorAll('[data-company-form]').forEach((form) => {
    const key = form.dataset.companyForm,
      data = state.companyData;
    const read = () => {
      if (key === 'policy')
        return policyValue(
          form,
          draft(key, { expected_version: data.policy.version }).expected_version,
        );
      const values = Object.fromEntries(new FormData(form));
      if (key === 'onboarding')
        return {
          completed_tasks: new FormData(form).getAll('completed_tasks'),
          expected_version: draft(key, { expected_version: data.employee.version })
            .expected_version,
        };
      if (key.startsWith('employee:'))
        return {
          ...values,
          start_date: values.start_date || null,
          leave_allowance: values.leave_allowance || null,
          expected_version: draft(key, { expected_version: 0 }).expected_version,
        };
      if (key.startsWith('offboard:'))
        return {
          ...values,
          replacement_id: values.replacement_id || null,
          completed_tasks: new FormData(form).getAll('completed_tasks'),
          expected_version: Number(form.dataset.version),
        };
      if (key === 'delegation')
        return { ...values, kinds: new FormData(form).getAll('kinds'), id: crypto.randomUUID() };
      return { ...values, id: crypto.randomUUID() };
    };
    if (!state.companyDrafts[cacheKey(key)]?.__dirty) form.reset();
    for (const control of form.elements)
      control.disabled = state.companyLoading || (!!pending(key) && control.type !== 'submit');
    if (['policy', 'onboarding'].includes(key) || key.startsWith('employee:'))
      for (const event of ['input', 'change'])
        form.addEventListener(event, () => {
          state.companyDrafts[cacheKey(key)] = { ...read(), __dirty: true };
        });
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const token = state.token,
        org = state.companyOrg,
        body = read();
      const destructive = key.startsWith('offboard:');
      if (
        !(await confirmAction({
          title: destructive ? 'End company access?' : 'Save this company update?',
          description: destructive
            ? 'This signs the employee out on every Arc device, removes company/workspace access and reassigns checked responsibilities. History remains. External account changes must be done separately.'
            : 'Review the selected company, rules and responsibilities before applying.',
          confirmLabel: destructive ? 'Offboard employee' : 'Save update',
        })) ||
        token !== state.token ||
        org !== state.companyOrg
      )
        return;
      let path = `${base()}/onboarding`,
        command = true;
      if (key === 'policy') path = `${base()}/company-policy`;
      else if (key.startsWith('employee:')) path = `${base()}/employees/${form.dataset.person}`;
      else if (destructive) path = `${base()}/employees/${form.dataset.person}/offboard`;
      else if (key === 'delegation') {
        path = `${base()}/delegations`;
        command = false;
      } else if (key === 'invitation') {
        path = `${base()}/company-invitations`;
        command = false;
      }
      run(
        key,
        path,
        ['delegation', 'invitation'].includes(key) || destructive ? 'POST' : 'PUT',
        body,
        render,
        command,
      );
    });
  });
  document.querySelectorAll('[data-company-review]').forEach(
    (b) =>
      (b.onclick = () => {
        const item = state.companyData?.approvals.find((a) => a.id === b.dataset.companyReview);
        if (!item) return;
        state.businessOrg = state.companyOrg;
        state.businessWeek = item.week;
        state.businessData = null;
        state.businessError = '';
        state.businessLoading = false;
        document.dispatchEvent(
          new CustomEvent('arc:open-action', { detail: { view: 'operations' } }),
        );
      }),
  );
  document.querySelectorAll('[data-company-leave]').forEach(
    (b) =>
      (b.onclick = async () => {
        const token = state.token,
          org = state.companyOrg;
        if (
          !(await confirmAction({
            title: `${b.dataset.decision === 'approve' ? 'Approve' : 'Decline'} this leave request?`,
            description:
              'Your current reviewer access and the available leave balance are checked again.',
            confirmLabel: 'Confirm decision',
          })) ||
          token !== state.token ||
          org !== state.companyOrg
        )
          return;
        run(
          `leave:${b.dataset.companyLeave}`,
          `/projects/${b.dataset.project}/leave-requests/${b.dataset.companyLeave}/decision`,
          'POST',
          { decision: b.dataset.decision },
          render,
          false,
        );
      }),
  );
  for (const [attribute, suffix] of [
    ['companyCancelDelegation', 'delegations'],
    ['companyCancelInvite', 'company-invitations'],
  ])
    document
      .querySelectorAll(`[data-${attribute.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}]`)
      .forEach(
        (b) =>
          (b.onclick = async () => {
            const token = state.token,
              org = state.companyOrg;
            if (
              !(await confirmAction({
                title: 'Cancel this record?',
                description: 'The record remains as cancelled history.',
                confirmLabel: 'Cancel record',
              })) ||
              token !== state.token ||
              org !== state.companyOrg
            )
              return;
            run(
              `${suffix}:${b.dataset[attribute]}`,
              `${base()}/${suffix}/${b.dataset[attribute]}`,
              'DELETE',
              {},
              render,
              false,
            );
          }),
      );
  document.querySelectorAll('[data-company-finance]').forEach(
    (input) =>
      (input.onchange = async () => {
        const token = state.token,
          org = state.companyOrg,
          grant = input.checked;
        if (
          !(await confirmAction({
            title: grant ? 'Grant finance access?' : 'Remove finance access?',
            description:
              'Finance can review submitted expenses and record payments made outside Arc. No admin, journal or manager-feedback access is granted.',
            confirmLabel: 'Update finance access',
          })) ||
          token !== state.token ||
          org !== state.companyOrg
        ) {
          input.checked = !grant;
          return;
        }
        run(
          `finance:${input.dataset.companyFinance}`,
          `${base()}/members/${input.dataset.companyFinance}/finance`,
          'PUT',
          { finance: grant },
          render,
          false,
        );
      }),
  );
  document
    .querySelectorAll('[data-company-accept]')
    .forEach(
      (b) =>
        (b.onclick = () =>
          run(
            `accept:${b.dataset.companyAccept}`,
            `/company-invitations/${b.dataset.companyAccept}/accept`,
            'POST',
            {},
            render,
            false,
          )),
    );
};
