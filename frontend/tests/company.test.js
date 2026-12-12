import { beforeEach, expect, test, vi } from 'vitest';
import { state, clearSession } from '../modules/state.js';
import { apiRequest } from '../modules/api.js';
import { confirmAction } from '../modules/dialogs.js';
import {
  companyDashboard,
  bindCompany,
  prepareCompanyAccount,
  refreshCompany,
  ensureCompany,
} from '../modules/company.js';

vi.mock('../modules/api.js', () => ({ apiRequest: vi.fn() }));
vi.mock('../modules/dialogs.js', () => ({ confirmAction: vi.fn() }));
vi.mock('../modules/organization.js', () => ({ refreshOrganization: vi.fn(async () => {}) }));
vi.mock('../modules/workspace.js', () => ({ refreshWorkspace: vi.fn(async () => {}) }));
const data = () => ({
  organization_id: 'org',
  name: 'Company',
  admin: true,
  finance: false,
  employee: {
    id: 'profile',
    user_id: 'u1',
    version: 0,
    department: 'Engineering',
    location: 'Remote',
    completed_tasks: [],
  },
  policy: {
    version: 0,
    expense_enabled: false,
    currencies: ['INR'],
    expense_limits: [],
    cost_centres: [],
    cost_centre_required: false,
    receipt_required: true,
    allow_receipt_exception: false,
    receipt_quota_mb: 100,
    leave_requests_enabled: false,
    leave_enabled: false,
    annual_leave_days: '0',
    leave_accrual: 'annual',
    approval_overdue_days: 3,
    timesheet_reminders: false,
    retain_financial_on_deletion: false,
  },
  leave_balance: { enabled: false, year: 2026 },
  people: [],
  invitations: [],
  delegations: [],
  delegation_targets: [{ id: 'u2', name: 'Rowan' }],
  approvals: [],
});
const settle = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
const paint = () => {
  document.body.innerHTML = companyDashboard();
  bindCompany(paint);
};
const submit = (form) => form.dispatchEvent(new Event('submit', { cancelable: true }));
beforeEach(() => {
  vi.clearAllMocks();
  clearSession();
  state.token = crypto.randomUUID();
  prepareCompanyAccount();
  state.user = { id: 'u1' };
  state.view = 'company';
  state.organizations = [{ id: 'org', name: 'Company' }];
  state.companyOrg = 'org';
  state.companyData = data();
  confirmAction.mockResolvedValue(true);
  apiRequest.mockImplementation(async (path) => (path === '/company-invitations' ? [] : data()));
});

test('company data and private profiles are scoped to organization and role', () => {
  state.companyData.employee.department = '<img onerror=bad>';
  expect(companyDashboard()).toContain('&lt;img');
  expect(companyDashboard()).not.toContain('<img');
  state.companyData.admin = false;
  state.companyData.finance = true;
  paint();
  expect(document.querySelector('#company-policy-form')).toBeNull();
  expect(document.querySelector('#company-people')).toBeNull();
  state.companyOrg = 'other';
  expect(companyDashboard()).not.toContain('&lt;img');
});
test('policy edits pin their original revision and never silently replace a newer policy', async () => {
  paint();
  const form = document.querySelector('#company-policy-form');
  form.elements.annual_leave_days.value = '24';
  form.dispatchEvent(new Event('input', { bubbles: true }));
  state.companyData.policy.version = 2;
  paint();
  submit(document.querySelector('#company-policy-form'));
  await settle();
  const call = apiRequest.mock.calls.find(([, init]) => init.method === 'PUT');
  expect(JSON.parse(call[1].body)).toMatchObject({ expected_version: 0, annual_leave_days: '24' });
});

test('pilot readiness shows explicit workflow decisions', () => {
  paint();
  const panel = document.querySelector('#company-readiness');
  expect(panel.textContent).toContain('Weekly time entry: disabled');
  expect(panel.textContent).toContain('Expense claims: disabled');
  expect(panel.textContent).toContain('Employee leave requests: disabled');

  state.companyData.policy.timesheet_enabled = true;
  state.companyData.policy.expense_enabled = true;
  state.companyData.policy.leave_requests_enabled = true;
  paint();
  expect(document.querySelector('#company-readiness').textContent).toContain(
    'Weekly time entry: enabled',
  );
});
test('operator checks name the database and sign-in this deployment actually runs', () => {
  state.companyData.readiness = {
    database: 'mongodb',
    database_runtime_restricted: true,
    https_configured: true,
    receipt_uploads_enabled: false,
    sign_in_providers: ['google', 'github'],
  };
  paint();
  const text = document.querySelector('#company-readiness').textContent;
  expect(text).toContain('MongoDB app user limited to reading and writing data: yes');
  expect(text).toContain('Receipt uploads: off');
  expect(text).toContain('Sign-in: email and password, Google and GitHub.');
  expect(text).not.toContain('PostgreSQL');
});
test('unconfirmed policy requests freeze fields and retry the same operation', async () => {
  const writes = [];
  apiRequest.mockImplementation(async (path, init) => {
    if (init.method === 'PUT') {
      writes.push(JSON.parse(init.body));
      if (writes.length === 1) throw Object.assign(new Error('offline'), { retryable: true });
    }
    return path === '/company-invitations' ? [] : data();
  });
  paint();
  submit(document.querySelector('#company-policy-form'));
  await settle();
  expect(document.querySelector('#company-annual_leave_days').disabled).toBe(true);
  submit(document.querySelector('#company-policy-form'));
  await settle();
  expect(writes).toHaveLength(2);
  expect(writes[1]).toEqual(writes[0]);
});
test('onboarding acknowledgement writes only allowed tasks, with a version', async () => {
  paint();
  document.querySelector('#company-onboarding [value="security"]').checked = true;
  submit(document.querySelector('#company-onboarding'));
  await settle();
  const write = apiRequest.mock.calls.find(
    ([path, init]) => path.endsWith('/onboarding') && init.method === 'PUT',
  );
  expect(JSON.parse(write[1].body)).toMatchObject({
    completed_tasks: ['security'],
    expected_version: 0,
  });
});

test('untouched onboarding follows a profile update instead of submitting a stale revision', async () => {
  paint();
  state.companyData.employee.version = 2;
  paint();
  document.querySelector('#company-onboarding [value="security"]').checked = true;
  submit(document.querySelector('#company-onboarding'));
  await settle();
  const write = apiRequest.mock.calls.find(
    ([path, init]) => path.endsWith('/onboarding') && init.method === 'PUT',
  );
  expect(JSON.parse(write[1].body).expected_version).toBe(2);
});
test('invitation acceptance is available without a workspace project', async () => {
  state.companyData = null;
  state.companyOrg = '';
  state.organizations = [];
  state.companyInvitations = [{ id: 'inv', name: 'Company', expires_at: '2030-01-01' }];
  paint();
  document.querySelector('[data-company-accept]').click();
  await settle();
  expect(
    apiRequest.mock.calls.find(
      ([path, init]) => path === '/company-invitations/inv/accept' && init.method === 'POST',
    ),
  ).toBeTruthy();
});

test('an invited person with no organization does not enter a refresh loop', async () => {
  state.organizations = [];
  state.companyOrg = '';
  state.companyData = null;
  await refreshCompany();
  apiRequest.mockClear();
  ensureCompany();
  ensureCompany();
  expect(apiRequest).not.toHaveBeenCalled();
});

test('a transient company refresh failure keeps same-scope data and invitations visible', async () => {
  const cached = state.companyData;
  state.companyInvitations = [{ id: 'invite', name: 'Next company', expires_at: '2030-01-01' }];
  apiRequest.mockRejectedValueOnce(new Error('Offline'));

  const pending = refreshCompany();
  expect(state.companyLoading).toBe(true);
  await pending;

  expect(state.companyData).toBe(cached);
  expect(state.companyInvitations).toHaveLength(1);
  expect(companyDashboard()).toContain('Your responsibilities');
  expect(companyDashboard()).toContain('last loaded company information is still shown');
  expect(companyDashboard()).toContain('Retry refresh');
});

test('revoked company access clears cached private details and invitations', async () => {
  state.companyInvitations = [{ id: 'invite', name: 'Private company', expires_at: '2030-01-01' }];
  apiRequest.mockRejectedValueOnce(Object.assign(new Error('Forbidden'), { status: 403 }));

  await refreshCompany();

  expect(state.companyData).toBeNull();
  expect(state.companyInvitations).toEqual([]);
  expect(companyDashboard()).toContain('Company hub unavailable');
  expect(companyDashboard()).not.toContain('Private company');
});

test('accepting another company opens the joined organization', async () => {
  state.companyInvitations = [{ id: 'inv', name: 'Next company', expires_at: '2030-01-01' }];
  state.organizations.push({ id: 'next', name: 'Next company' });
  apiRequest.mockImplementation(async (path, init) => {
    if (path.endsWith('/accept') && init.method === 'POST')
      return { id: 'next', name: 'Next company' };
    if (path === '/company-invitations') return [];
    return { ...data(), organization_id: 'next' };
  });
  paint();
  document.querySelector('[data-company-accept]').click();
  await settle();
  expect(state.companyOrg).toBe('next');
  expect(state.companyData.organization_id).toBe('next');
  expect(apiRequest.mock.calls.some(([path]) => path === '/organizations/next/company')).toBe(true);
});
test('a late company read cannot publish another account’s directory', async () => {
  let finish;
  apiRequest.mockImplementation((path) =>
    path === '/company-invitations'
      ? Promise.resolve([])
      : new Promise((resolve) => {
          finish = resolve;
        }),
  );
  const reading = refreshCompany();
  state.token = 'next-account';
  prepareCompanyAccount();
  finish(data());
  await reading;
  expect(state.companyData).toBeNull();
  expect(state.companyDrafts).toEqual({});
});
test('cancelled confirmation makes no policy mutation', async () => {
  confirmAction.mockResolvedValue(false);
  paint();
  submit(document.querySelector('#company-policy-form'));
  await settle();
  expect(apiRequest.mock.calls.some(([, init]) => init.method === 'PUT')).toBe(false);
});
test('approval links select the exact organization and week without a write', () => {
  state.companyData.approvals = [
    {
      id: 'sheet',
      kind: 'sheet',
      name: 'Rowan',
      title: 'Week',
      summary: '8h',
      week: '2026-10-05',
      age_days: 4,
      overdue: true,
    },
  ];
  paint();
  document.querySelector('[data-company-review]').click();
  expect(state.businessOrg).toBe('org');
  expect(state.businessWeek).toBe('2026-10-05');
  expect(apiRequest).not.toHaveBeenCalled();
});

test('with no organization the hub offers no empty picker', () => {
  state.organizations = [];
  document.body.innerHTML = companyDashboard();
  expect(document.querySelector('#company-org')).toBeNull();
});
