import { beforeEach, expect, test, vi } from 'vitest';
import { clearSession, state } from '../modules/state.js';
import { apiRequest } from '../modules/api.js';
import { confirmAction } from '../modules/dialogs.js';
import { refreshWorkspace } from '../modules/workspace.js';
import {
  businessDashboard,
  bindBusiness,
  monday,
  prepareBusinessAccount,
  refreshBusiness,
} from '../modules/business.js';

vi.mock('../modules/api.js', () => ({ apiRequest: vi.fn() }));
vi.mock('../modules/dialogs.js', () => ({ confirmAction: vi.fn() }));
vi.mock('../modules/workspace.js', () => ({ refreshWorkspace: vi.fn() }));
const data = () => ({
  organization_id: 'org1',
  name: 'Company',
  week: '2026-10-05',
  admin: false,
  policy: { timesheet_enabled: true, expense_enabled: true, cost_centres: [] },
  people: [{ id: 'u1', name: 'Ada' }],
  reviewers: [{ id: 'u2', name: 'Manager' }],
  projects: [],
  sheets: [],
  expenses: [],
  history: [],
  review_queue: [],
});
const settle = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};
const paint = () => {
  document.body.innerHTML = businessDashboard();
  bindBusiness(paint);
};
const submit = (form) => form.dispatchEvent(new Event('submit', { cancelable: true }));
const receiptRecords = (count = 1) => {
  const records = data();
  records.expenses = Array.from({ length: count }, (_, index) => ({
    id: `claim${index}`,
    user_id: 'u1',
    title: 'Travel',
    expense_date: '2026-10-05',
    amount: '20.00',
    currency: 'USD',
    category: 'travel',
    status: 'draft',
    version: 2,
    receipt_id: null,
  }));
  state.businessData = records;
  return records;
};
const selectReceipt = (
  id = 'claim0',
  file = new File(['%PDF-1.4 Receipt'], 'receipt.pdf', { type: 'application/pdf' }),
) => {
  const input = document.querySelector(`[data-receipt-upload="${id}"]`);
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  input.dispatchEvent(new Event('change', { bubbles: true }));
  return file;
};
beforeEach(() => {
  vi.clearAllMocks();
  apiRequest.mockReset();
  refreshWorkspace.mockReset().mockResolvedValue();
  clearSession();
  state.token = crypto.randomUUID();
  prepareBusinessAccount();
  state.user = { id: 'u1', name: 'Ada' };
  state.view = 'operations';
  state.organizations = [{ id: 'org1', name: 'Company', admin: false }];
  state.businessOrg = 'org1';
  state.businessWeek = '2026-10-05';
  state.businessData = data();
  confirmAction.mockResolvedValue(true);
  apiRequest.mockResolvedValue(data());
  document.body.innerHTML = '';
});

test('weeks normalize to Monday, including Sundays', () => {
  expect(monday('2026-10-11')).toBe('2026-10-05');
  expect(monday('2026-10-05')).toBe('2026-10-05');
});

test('receipt sends remain single-flight through repaints and block claim submission', async () => {
  const records = receiptRecords();
  let finish;
  apiRequest.mockImplementation((path) =>
    path.includes('/receipt?')
      ? new Promise((resolve) => {
          finish = resolve;
        })
      : Promise.resolve(records),
  );
  paint();
  selectReceipt();
  paint();
  expect(document.querySelector('[data-receipt-upload]').disabled).toBe(true);
  expect(document.querySelector('[data-business-submit] button').disabled).toBe(true);
  selectReceipt();
  expect(apiRequest.mock.calls.filter(([path]) => path.includes('/receipt?'))).toHaveLength(1);
  finish({});
  await settle();
  expect(document.querySelector('[data-receipt-upload]').disabled).toBe(false);
});

test('an uncertain upload retries its original file and version after a refresh', async () => {
  const records = receiptRecords();
  let attempts = 0;
  apiRequest.mockImplementation(async (path) => {
    if (path.includes('/receipt?') && ++attempts === 1)
      throw Object.assign(new Error('Offline'), { retryable: true });
    return records;
  });
  paint();
  const file = selectReceipt();
  await settle();
  expect(document.querySelector('[data-receipt-retry]')).not.toBeNull();
  records.expenses[0].version = 7;
  paint();
  document.querySelector('[data-receipt-retry]').click();
  await settle();
  const writes = apiRequest.mock.calls.filter(([path]) => path.includes('/receipt?'));
  expect(writes).toHaveLength(2);
  expect(writes.map(([path]) => path)).toEqual(
    Array(2).fill('/organizations/org1/expenses/claim0/receipt?expected_version=2'),
  );
  expect(writes[0][1].body).toBe(file);
  expect(writes[1][1].body).toBe(file);
  expect(document.querySelector('[data-receipt-retry]')).toBeNull();
});

test('leaving an organization cancels a receipt and keeps late results out of the new view', async () => {
  const records = receiptRecords();
  let reject, signal;
  apiRequest.mockImplementation((path, options) => {
    if (path.includes('/receipt?')) {
      signal = options.signal;
      return new Promise((_, fail) => {
        reject = fail;
      });
    }
    return Promise.resolve(records);
  });
  paint();
  selectReceipt();
  state.businessOrg = 'org2';
  prepareBusinessAccount();
  const next = data();
  next.organization_id = 'org2';
  state.businessData = next;
  reject(Object.assign(new Error('Cancelled'), { retryable: true }));
  await settle();
  expect(signal.aborted).toBe(true);
  expect(state.businessData).toBe(next);
  state.businessOrg = 'org1';
  state.businessData = records;
  paint();
  expect(document.querySelector('[data-receipt-retry]')).not.toBeNull();
  state.token = 'another-account';
  prepareBusinessAccount();
  state.businessOrg = 'org1';
  state.businessData = records;
  paint();
  expect(document.querySelector('[data-receipt-retry]')).toBeNull();
  state.businessWeek = '2026-10-05';
  paint();
  expect(document.querySelector('[data-receipt-upload]').disabled).toBe(false);
});

test('discarding an uncertain receipt requires confirmation and refreshes saved data', async () => {
  const records = receiptRecords();
  apiRequest.mockImplementation(async (path) => {
    if (path.includes('/receipt?')) throw Object.assign(new Error('Offline'), { retryable: true });
    return records;
  });
  paint();
  selectReceipt();
  await settle();
  confirmAction.mockResolvedValueOnce(false);
  document.querySelector('[data-receipt-discard]').click();
  await settle();
  expect(document.querySelector('[data-receipt-retry]')).not.toBeNull();
  records.expenses[0].status = 'submitted';
  paint();
  expect(document.querySelector('[data-receipt-discard]')).not.toBeNull();
  document.querySelector('[data-receipt-discard]').click();
  await settle();
  expect(confirmAction.mock.calls.at(-1)[0].description).toContain('not removed');
  expect(document.querySelector('[data-receipt-retry]')).toBeNull();
  expect(apiRequest.mock.calls.filter(([path]) => path.includes('/receipt?'))).toHaveLength(1);
});

test('retains at most four pending receipt files and rejects empty uploads', async () => {
  const records = receiptRecords(5);
  apiRequest.mockImplementation(async (path) => {
    if (path.includes('/receipt?')) throw Object.assign(new Error('Offline'), { retryable: true });
    return records;
  });
  paint();
  selectReceipt('claim0', new File([], 'empty.pdf'));
  expect(apiRequest).not.toHaveBeenCalled();
  for (let index = 0; index < 5; index++) {
    selectReceipt(`claim${index}`);
    await settle();
  }
  expect(apiRequest.mock.calls.filter(([path]) => path.includes('/receipt?'))).toHaveLength(4);
});

test('weekly time entry is unavailable until company policy is enabled', () => {
  state.businessData.policy.timesheet_enabled = false;

  paint();

  expect(document.querySelector('#business-sheet-form')).toBeNull();
  expect(document.querySelector('#weekly-time').textContent).toContain(
    'Weekly time entry is not enabled',
  );
});

test('an unchanged API week with nullable fields can be submitted', async () => {
  state.businessData.sheets = [
    {
      id: 'sheet',
      user_id: 'u1',
      status: 'draft',
      version: 1,
      entries: [
        {
          day: '2026-10-05',
          minutes: 480,
          project_id: null,
          note: 'Work',
          source_log_id: null,
          start_minute: null,
          end_minute: null,
        },
      ],
    },
  ];
  paint();
  document.querySelector('#business-reviewer-sheet').value = 'u2';
  submit(document.querySelector('[data-business-submit]'));
  await settle();
  expect(
    apiRequest.mock.calls.some(
      ([path, init]) => path.endsWith('/submit') && init.method === 'POST',
    ),
  ).toBe(true);
});

test('changed clock intervals still require saving before submission', async () => {
  state.businessData.sheets = [
    {
      id: 'sheet',
      user_id: 'u1',
      status: 'draft',
      version: 1,
      entries: [
        {
          day: '2026-10-05',
          minutes: 60,
          project_id: null,
          note: '',
          source_log_id: null,
          start_minute: 540,
          end_minute: 600,
        },
      ],
    },
  ];
  paint();
  document.querySelector('#time-start-0').value = '10:00';
  document.querySelector('#time-end-0').value = '11:00';
  document.querySelector('#business-reviewer-sheet').value = 'u2';
  submit(document.querySelector('[data-business-submit]'));
  await settle();
  expect(confirmAction).not.toHaveBeenCalled();
  expect(apiRequest.mock.calls.some(([, init]) => init.method === 'POST')).toBe(false);
});

test('copying a week is a reviewed local draft and clears timer source links', async () => {
  apiRequest.mockResolvedValue({
    ...data(),
    sheets: [
      {
        user_id: 'u1',
        entries: [{ day: '2026-09-28', minutes: 60, note: 'Prior work', source_log_id: 'timer1' }],
      },
    ],
  });
  paint();
  document.querySelector('[data-time-copy]').click();
  await settle();
  expect(document.querySelector('#time-day-0').value).toBe('2026-10-05');
  expect(document.querySelector('#time-hours-0').value).toBe('1');
  expect(Object.values(state.businessDrafts)[0].entries[0].source_log_id).toBeNull();
  expect(apiRequest.mock.calls.every(([, init]) => !init.method)).toBe(true);
});

test('timer preview requires an explicit local import and never auto-saves', async () => {
  apiRequest.mockResolvedValue({
    entries: [{ day: '2026-10-05', minutes: 120, note: 'Timer work', source_log_id: 'timer1' }],
    note: 'Review before saving',
  });
  paint();
  document.querySelector('[data-time-preview]').click();
  await settle();
  expect(document.querySelector('#time-hours-0').value).toBe('0');
  document.querySelector('[data-time-import]').click();
  expect(document.querySelector('#time-hours-0').value).toBe('2');
  expect(Object.values(state.businessDrafts)[0].entries[0].source_log_id).toBe('timer1');
  expect(apiRequest.mock.calls.every(([, init]) => !init.method)).toBe(true);
});

test('finance reviewers are available for claims, not timesheets', () => {
  state.businessData.expense_reviewers = [{ id: 'finance', name: 'Finance' }];
  state.businessData.sheets = [
    {
      id: 'sheet',
      user_id: 'u1',
      version: 1,
      status: 'draft',
      entries: [{ day: '2026-10-05', minutes: 60 }],
    },
  ];
  state.businessData.expenses = [
    {
      id: 'claim',
      user_id: 'u1',
      title: 'Claim',
      amount: '1.00',
      currency: 'INR',
      status: 'draft',
      version: 1,
    },
  ];
  paint();
  expect(document.querySelector('#business-reviewer-claim').textContent).toContain('Finance');
  expect(document.querySelector('#business-reviewer-sheet').textContent).not.toContain('Finance');
});

test('expense collection is unavailable until company policy is enabled', () => {
  state.businessData.policy.expense_enabled = false;

  paint();

  expect(document.querySelector('#business-expense-form')).toBeNull();
  expect(document.querySelector('#expense-compose').textContent).toContain(
    'Expense claims are not enabled',
  );
});

test('private company data is organization-fenced and escaped', () => {
  state.businessData.expenses = [
    {
      id: 'claim',
      title: '<img onerror=bad>',
      amount: '42.10',
      currency: 'INR',
      expense_date: '2026-10-05',
      status: 'draft',
      user_id: 'u1',
      version: 1,
    },
  ];
  expect(businessDashboard()).toContain('&lt;img');
  expect(businessDashboard()).not.toContain('<img');
  state.businessOrg = 'org2';
  expect(businessDashboard()).not.toContain('42.10');
});

test('approved weeks are locked and self-approval/reimbursement never appears', () => {
  state.businessData.sheets = [
    { id: 'sheet', user_id: 'u1', status: 'approved', version: 2, entries: [{ minutes: 480 }] },
  ];
  state.businessData.expenses = [
    {
      id: 'claim',
      user_id: 'u1',
      title: 'Own claim',
      status: 'approved',
      amount: '10.00',
      currency: 'INR',
      can_review: true,
      can_record_paid: true,
    },
  ];
  paint();
  expect(document.querySelector('#business-sheet-form')).toBeNull();
  expect(document.querySelector('[data-business-paid]')).toBeNull();
  expect(document.querySelector('[data-business-review]')).toBeNull();
});

test('unconfirmed week saves freeze fields and retry an identical operation', async () => {
  let first = true;
  const writes = [];
  apiRequest.mockImplementation(async (_path, init) => {
    if (init.method === 'PUT') {
      writes.push(JSON.parse(init.body));
      if (first) {
        first = false;
        throw Object.assign(new Error('offline'), { retryable: true });
      }
    }
    return data();
  });
  paint();
  const input = document.querySelector('#time-hours-0');
  input.value = '8';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  submit(document.querySelector('#business-sheet-form'));
  await settle();
  expect(writes).toHaveLength(1);
  expect(document.querySelector('#time-hours-0').disabled).toBe(true);
  submit(document.querySelector('#business-sheet-form'));
  await settle();
  expect(writes).toHaveLength(2);
  expect(writes[1]).toEqual(writes[0]);
  expect(writes[0].entries[0].minutes).toBe(480);
});

test('a pending claim on another organization cannot freeze this organization editor', () => {
  state.businessPending['org2:expense:save'] = {
    body: {},
    path: '/organizations/org2/expenses/claim',
    method: 'PUT',
  };
  paint();
  expect(document.querySelector('#expense-title').disabled).toBe(false);
  expect(document.querySelector('#business-expense-form').textContent).not.toContain(
    'not confirmed',
  );
});

test('saving an expense clears the current editor, not only a detached old form', async () => {
  paint();
  for (const [id, value] of [
    ['expense-title', 'Train'],
    ['expense-amount', '42.10'],
  ]) {
    const input = document.querySelector(`#${id}`);
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }
  submit(document.querySelector('#business-expense-form'));
  await settle();
  expect(document.querySelector('#expense-title').value).toBe('');
  expect(document.querySelector('#expense-amount').value).toBe('');
});

test('late reads cannot restore finance data after account changes', async () => {
  let resolve;
  apiRequest.mockImplementation(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const pending = refreshBusiness();
  state.token = 'other';
  prepareBusinessAccount();
  resolve(data());
  await pending;
  expect(state.businessData).toBeNull();
  expect(state.businessDrafts).toEqual({});
});

test('a transient finance refresh failure keeps scoped records visible with a retry', async () => {
  const records = receiptRecords();
  apiRequest.mockRejectedValueOnce(new Error('Offline'));
  let repaint = 0;
  document.addEventListener('aas:synced', () => repaint++);

  const pending = refreshBusiness();
  expect(state.businessLoading).toBe(true);
  expect(repaint).toBe(1);
  await pending;

  expect(state.businessData).toBe(records);
  expect(state.businessError).toBe('Offline');
  const page = businessDashboard();
  expect(page).toContain('Your weekly time');
  expect(page).toContain('Your last loaded records are still shown');
  expect(page).toContain('Retry refresh');
});

test('revoked finance access clears previously loaded private records', async () => {
  const records = receiptRecords();
  apiRequest.mockRejectedValueOnce(Object.assign(new Error('Forbidden'), { status: 403 }));

  await refreshBusiness();

  expect(state.businessData).toBeNull();
  expect(records).not.toBe(state.businessData);
  expect(businessDashboard()).toContain('Couldn’t load company operations');
});

test('stale sheet drafts keep edits and require a saved-version review', () => {
  state.businessData.sheets = [
    {
      id: 'sheet',
      user_id: 'u1',
      status: 'draft',
      version: 2,
      entries: [{ day: '2026-10-05', minutes: 480, note: '' }],
    },
  ];
  state.businessDrafts['org1:sheet:2026-10-05'] = {
    version: 1,
    entries: [{ day: '2026-10-05', minutes: 60, note: 'Local draft' }],
  };
  paint();
  expect(document.querySelector('#time-note-0').value).toBe('Local draft');
  expect(document.querySelector('#business-sheet-form [type="submit"]').disabled).toBe(true);
});

test('a slow inbox refresh after approval cannot discard reimbursement recording', async () => {
  let finishInbox;
  refreshWorkspace.mockImplementationOnce(
    () =>
      new Promise((done) => {
        finishInbox = done;
      }),
  );
  const records = data();
  records.admin = true;
  records.expenses = [
    {
      id: 'claim',
      user_id: 'u2',
      title: 'Train',
      expense_date: '2026-10-05',
      amount: '42.10',
      currency: 'INR',
      status: 'submitted',
      version: 1,
      can_review: true,
      can_record_paid: true,
    },
  ];
  state.businessData = records;
  const writes = [];
  apiRequest.mockImplementation(async (_path, init) => {
    if (init.method === 'POST') {
      const body = JSON.parse(init.body);
      writes.push(body.action);
      records.expenses[0].status = body.action === 'approve' ? 'approved' : 'paid';
      records.expenses[0].version++;
    }
    return records;
  });
  paint();
  const review = document.querySelector('[data-business-review]');
  review.dispatchEvent(
    new SubmitEvent('submit', {
      cancelable: true,
      submitter: review.querySelector('[value="approve"]'),
    }),
  );
  await settle();
  paint();
  const payment = document.querySelector('[data-business-paid]');
  payment.elements.reference.value = 'External-123';
  submit(payment);
  await settle();
  expect(writes).toEqual(['approve', 'record_paid']);
  finishInbox();
  await settle();
});

test('with no organization there is nothing to pick, only the way in', () => {
  state.organizations = [];
  state.businessData = null;
  state.businessError = '';
  document.body.innerHTML = businessDashboard();
  expect(document.querySelector('#business-org')).toBeNull();
  expect(document.body.textContent).toContain('Join an organization');
});
