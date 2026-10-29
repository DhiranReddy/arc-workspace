// One person per test worker: the server allows five sign-ups an hour from one
// address, and every test here comes from the same one. Each test still gets
// a workspace of its own.
import { expect } from '@playwright/test';

let signedUp = null;
let teammate = null;
/** The multi-user workflows share one member per worker to respect signup limits. */
export const teamMember = async (request) => {
  teammate ??= newPerson(request, 'Rowan Member');
  return teammate;
};
export const ready = async (page) => {
  await expect(page.locator('.app')).toBeVisible();
  // Wait for critical project hydration, not unrelated background account/org
  // refreshes. "workspace-syncing" is not the project "syncing" class.
  await expect(page.locator('body')).not.toHaveClass(/(^|\s)syncing(\s|$)/);
};

/** Someone signed in through the API. */
export const person = async (request) => {
  signedUp ??= newPerson(request);
  return signedUp;
};

const newPerson = async (request, name = 'Ada Lead') => {
  const email = `${name.split(' ')[0].toLowerCase()}-${Date.now()}-${Math.random().toString(16).slice(2)}@example.com`;
  const signup = await request.post('/auth/signup', {
    // Uvicorn trusts proxy headers only from this loopback test server. Give
    // each fixture identity its own documentation-range address so a complete
    // browser run cannot consume the production signup allowance for later
    // tests merely because every Playwright request originates at 127.0.0.1.
    headers: {
      'X-Forwarded-For': `192.0.2.${Math.floor(Math.random() * 254) + 1}`,
    },
    data: { name, email, password: 'correct horse battery' },
  });
  return { ...(await signup.json()), email };
};

export const withDemo = async (request, who) => {
  const made = await request.post('/projects/demo', {
    headers: { Authorization: `Bearer ${who.access_token}` },
  });
  return made.json();
};

export const configureCompanyPolicy = async (request, who, organizationId, changes = {}) => {
  const headers = { Authorization: 'Bearer ' + who.access_token };
  const currentResponse = await request.get(`/organizations/${organizationId}/company`, {
    headers,
  });
  expect(currentResponse.status()).toBe(200);
  const current = (await currentResponse.json()).policy;
  const fields = [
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
  const payload = Object.fromEntries(fields.map((field) => [field, current[field]]));
  Object.assign(payload, changes, {
    operation_id: crypto.randomUUID(),
    expected_version: current.version,
  });
  const saved = await request.put(`/organizations/${organizationId}/company-policy`, {
    headers,
    data: payload,
  });
  expect(saved.status()).toBe(200);
  return saved.json();
};

/** Open the workspace as someone, on a view, without going through the form. */
export const open = async (page, who, project, view = 'overview') => {
  await page.goto('/login');
  // Visual tests deliberately seed a device theme. Seed its account preference
  // too now that real users' choices sync through PostgreSQL. An unseeded new
  // browser retains no fixture override and tests the actual cross-device read.
  const theme = await page.evaluate(() => {
    try {
      return JSON.parse(localStorage.getItem('aas_theme'));
    } catch {
      return null;
    }
  });
  if (['light', 'dark'].includes(theme)) {
    const saved = await page.request.put('/auth/me/appearance', {
      headers: { Authorization: `Bearer ${who.access_token}` },
      data: { theme },
    });
    expect(saved.status()).toBe(200);
  }
  await page.evaluate(
    ([user, token, current, where]) => {
      localStorage.setItem('aas_user', JSON.stringify(user));
      localStorage.setItem('aas_token', token);
      localStorage.setItem('aas_project', JSON.stringify(current));
      localStorage.setItem('aas_view', JSON.stringify(where));
    },
    [who.user, who.access_token, project, view],
  );
  await page.reload();
  await ready(page);
};
