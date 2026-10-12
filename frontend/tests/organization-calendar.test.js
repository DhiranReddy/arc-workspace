import { beforeEach, expect, test, vi } from 'vitest';
import { state, clearSession } from '../modules/state.js';
import {
  bindOrganizationCalendar,
  rescheduleForm,
  timeOffPanel,
} from '../modules/organization-calendar.js';
import { apiRequest } from '../modules/api.js';
import { confirmAction } from '../modules/dialogs.js';

vi.mock('../modules/api.js', () => ({ apiRequest: vi.fn() }));
vi.mock('../modules/dialogs.js', () => ({ confirmAction: vi.fn() }));
vi.mock('../modules/workspace.js', () => ({ refreshWorkspace: vi.fn() }));
const event = () => ({
  id: 'event1',
  revision: 0,
  starts_at: '2030-02-04T10:00:00Z',
  ends_at: '2030-02-04T11:00:00Z',
});
const settle = async () => {
  for (let i = 0; i < 15; i++) await Promise.resolve();
};
const refresh = vi.fn(),
  render = vi.fn();
const submit = (form) => form.dispatchEvent(new Event('submit', { cancelable: true }));

beforeEach(() => {
  vi.clearAllMocks();
  clearSession();
  state.token = 'token';
  state.organizationId = 'org1';
  state.organizations = [{ id: 'org1', name: 'Team', admin: true }];
  state.organizationData = {
    organization_id: 'org1',
    people: [
      { id: 'u1', name: 'Ada' },
      { id: 'u2', name: 'Rowan' },
    ],
    time_off: [],
  };
  confirmAction.mockResolvedValue(true);
  apiRequest.mockResolvedValue({});
  document.body.innerHTML = '';
});

test('time off editor is admin-only, organization-fenced and escaped', () => {
  state.organizationData.time_off = [
    {
      id: 't1',
      label: '<img onerror=bad>',
      start_date: '2030-01-01',
      end_date: '2030-01-01',
      timezone: 'UTC',
      member_ids: ['u1'],
    },
  ];
  const markup = timeOffPanel(true);
  expect(markup).toContain('&lt;img');
  expect(markup).not.toContain('<img');
  expect(markup).toContain('Cancel time off');
  state.organizations[0].admin = false;
  expect(timeOffPanel(true)).toBe('');
  state.organizations[0].admin = true;
  state.organizationId = 'org2';
  expect(timeOffPanel(true)).toBe('');
});

test('member time off has no administration controls', () => {
  state.organizationFeed = [
    {
      organization_id: 'org1',
      name: 'Team',
      time_off: [
        {
          id: 't1',
          label: 'Holiday',
          start_date: '2030-01-01',
          end_date: '2030-01-01',
          timezone: 'UTC',
          member_ids: null,
        },
      ],
    },
  ];
  expect(timeOffPanel()).toContain('Holiday');
  expect(timeOffPanel()).not.toContain('data-time-off-cancel');
  expect(timeOffPanel()).not.toContain('<form');
});

test('a form from an earlier organization cannot assign time off after switching', async () => {
  document.body.innerHTML = timeOffPanel(true);
  bindOrganizationCalendar(refresh, render);
  const form = document.querySelector('form');
  state.organizationId = 'org2';
  submit(form);
  await settle();
  expect(apiRequest).not.toHaveBeenCalled();
});

test('a reschedule draft pins the reviewed revision, with stale edits disabled', () => {
  document.body.innerHTML = rescheduleForm(event(), 'org1');
  bindOrganizationCalendar(refresh, render);
  const input = document.querySelector('[name="start"]');
  input.value = '2030-02-06T10:00';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  expect(state.organizationSends['org1:reschedule:event1'].draft.revision).toBe(0);
  document.body.innerHTML = rescheduleForm({ ...event(), revision: 1 }, 'org1');
  expect(document.querySelector('[type="submit"]').disabled).toBe(true);
  expect(document.querySelector('[name="start"]').value).toBe('2030-02-06T10:00');
  expect(document.body.textContent).toContain('changed while you were editing');
});

test('response loss retries the same reschedule and freezes changed input', async () => {
  apiRequest.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({});
  document.body.innerHTML = rescheduleForm(event(), 'org1');
  bindOrganizationCalendar(refresh, render);
  document.querySelector('[name="start"]').value = '2030-02-06T10:00';
  document.querySelector('[name="end"]').value = '2030-02-06T11:00';
  submit(document.querySelector('form'));
  submit(document.querySelector('form'));
  await settle();
  expect(apiRequest).toHaveBeenCalledTimes(1);
  const sent = apiRequest.mock.calls[0][1].body;
  document.body.innerHTML = rescheduleForm(event(), 'org1');
  bindOrganizationCalendar(refresh, render);
  expect(document.querySelector('[name="start"]').disabled).toBe(true);
  submit(document.querySelector('form'));
  await settle();
  expect(apiRequest.mock.calls[1][1].body).toBe(sent);
  expect(state.organizationSends['org1:reschedule:event1']).toBeUndefined();
});

test('account changes during reschedule confirmation cannot send the old edit', async () => {
  let approve;
  confirmAction.mockImplementation(
    () =>
      new Promise((done) => {
        approve = done;
      }),
  );
  document.body.innerHTML = rescheduleForm(event(), 'org1');
  bindOrganizationCalendar(refresh, render);
  submit(document.querySelector('form'));
  await settle();
  state.token = 'other';
  approve(true);
  await settle();
  expect(apiRequest).not.toHaveBeenCalled();
});

test('an unconfirmed time-off assignment can restore and retry its exact stable ID', async () => {
  apiRequest.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({});
  document.body.innerHTML = timeOffPanel(true);
  bindOrganizationCalendar(refresh, render);
  const form = document.querySelector('form');
  form.elements.label.value = 'Shutdown';
  form.elements.start_date.value = '2030-02-04';
  form.elements.end_date.value = '2030-02-04';
  submit(form);
  await settle();
  const first = JSON.parse(apiRequest.mock.calls[0][1].body);
  form.elements.label.value = 'Different';
  submit(form);
  await settle();
  expect(apiRequest).toHaveBeenCalledTimes(1);
  form.querySelector('.time-off-retry button').click();
  submit(form);
  await settle();
  expect(JSON.parse(apiRequest.mock.calls[1][1].body)).toEqual(first);
  expect(form.elements.label.value).toBe('');
});

test('a selected-person assignment does not clear changed checkboxes after its send', async () => {
  let resolve;
  apiRequest.mockImplementation(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  document.body.innerHTML = timeOffPanel(true);
  bindOrganizationCalendar(refresh, render);
  const form = document.querySelector('form');
  form.elements.label.value = 'Away';
  form.elements.start_date.value = '2030-02-04';
  form.elements.end_date.value = '2030-02-04';
  form.elements.audience.value = 'selected';
  document.querySelector('#time-off-person-u1').checked = true;
  document.querySelector('#time-off-person-u2').checked = true;
  submit(form);
  await settle();
  document.querySelector('#time-off-person-u1').checked = false;
  resolve({});
  await settle();
  expect(form.elements.label.value).toBe('Away');
  expect(document.querySelector('#time-off-person-u2').checked).toBe(true);
});
