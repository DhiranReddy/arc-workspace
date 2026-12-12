/**
 * Dates where the person is, leave for everyone at once, and a shared feed.
 */
import { beforeAll, beforeEach, expect, test, vi } from 'vitest';

const settle = async () => {
  for (let turn = 0; turn < 6; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

const sent = (method, fragment) =>
  globalThis.fetch.mock.calls
    .filter(([path, init]) => init?.method === method && String(path).includes(fragment))
    .map(([, init]) => JSON.parse(init.body));

const mockApi = () =>
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (path, init) => ({
    ok: true,
    status: 200,
    json: async () => {
      const url = String(path);
      if (init?.method === 'PATCH' && url.endsWith('/projects/p1')) {
        return { id: 'p1', name: 'Atlas', key: 'ATL', owner_id: 'u1', ...JSON.parse(init.body) };
      }
      if (init?.method === 'POST') return {};
      if (url.endsWith('/activity')) {
        return [
          {
            id: 'a1',
            message: 'Grace finished Refund webhooks',
            tone: 'success',
            at: '2026-09-16T10:00:00Z',
          },
        ];
      }
      if (url.endsWith('/members')) {
        return [
          { id: 'u1', name: 'Ada', capacity_hours_per_day: 8 },
          { id: 'u2', name: 'Grace', capacity_hours_per_day: 8 },
        ];
      }
      if (init?.method === 'PATCH' && url.endsWith('/auth/me')) {
        return { id: 'u1', name: 'Ada', email: 'ada@example.com', ...JSON.parse(init.body) };
      }
      if (init?.method === 'PUT' && url.endsWith('/integrations/slack')) {
        return { slack_connected: true, github_connected: false };
      }
      if (url.endsWith('/integrations')) return { slack_connected: false, github_connected: false };
      if (init?.method === 'PUT' && url.endsWith('/role')) {
        return { id: 'p1', name: 'Atlas', key: 'ATL', owner_id: 'u1', lead_ids: ['u2'] };
      }
      if (url.endsWith('/sprints')) return null;
      return [];
    },
  }));

beforeEach(mockApi);

beforeAll(async () => {
  localStorage.clear();
  localStorage.setItem('aas_user', JSON.stringify({ id: 'u1', name: 'Ada' }));
  localStorage.setItem('aas_token', 'token');
  localStorage.setItem(
    'aas_project',
    JSON.stringify({
      id: 'p1',
      name: 'Atlas',
      key: 'ATL',
      owner_id: 'u1',
      timezone: 'Asia/Kolkata',
    }),
  );
  localStorage.setItem('aas_view', JSON.stringify('settings'));
  mockApi();
  await import('../product.js');
  await settle();
});

test('a day is the date where the person is, not in UTC', async () => {
  const { localDay } = await import('../modules/format.js');
  // 23:30 local on the 16th is the 16th, whatever the UTC date says.
  expect(localDay(new Date(2026, 8, 16, 23, 30))).toBe('2026-09-16');
  expect(localDay(new Date(2026, 8, 17, 0, 15))).toBe('2026-09-17');
});

test('the activity feed is what the server recorded, not what this browser did', async () => {
  const { state } = await import('../modules/state.js');
  expect(state.activities.map((item) => item.message)).toEqual(['Grace finished Refund webhooks']);
});

test('the saved timezone stays selected even when the browser spells it differently', async () => {
  // Node's list has "Asia/Calcutta" and no "Asia/Kolkata".
  expect(document.querySelector('#project-timezone').value).toBe('Asia/Kolkata');
  document.querySelector('#project-settings').requestSubmit();
  await settle();

  expect(sent('PATCH', '/projects/p1')).toEqual([
    { timezone: 'Asia/Kolkata', standup_post_time: null, journal_reminder_time: null },
  ]);
});

test('the lead sets the timezone and when the standup and reminders go out', async () => {
  document.querySelector('#project-timezone').value = 'America/Los_Angeles';
  document.querySelector('#standup-time').value = '09:30';
  document.querySelector('#project-settings').requestSubmit();
  await settle();

  expect(sent('PATCH', '/projects/p1')).toEqual([
    { timezone: 'America/Los_Angeles', standup_post_time: '09:30', journal_reminder_time: null },
  ]);
});

test('a lead connects Slack with a webhook', async () => {
  document.querySelector('#slack-webhook').value = 'https://hooks.slack.com/services/T/B/X';
  document.querySelector('#slack-connect').click();
  await settle();

  const [path, init] = globalThis.fetch.mock.calls.find(([url]) =>
    String(url).endsWith('/integrations/slack'),
  );
  expect(init.method).toBe('PUT');
  expect(JSON.parse(init.body)).toEqual({ webhook_url: 'https://hooks.slack.com/services/T/B/X' });
  expect(path).toBe('/projects/p1/integrations/slack');
});

test('leave can be for everyone, and a half day is one day', async () => {
  document.querySelector('[data-view="team"]').click();
  await settle();
  document.querySelector('#book-leave-team').click();
  await settle();
  const form = document.querySelector('#modal-form');
  form.querySelector('[name="member_id"]').value = '';
  form.querySelector('[name="start_date"]').value = '2026-12-25';
  form.querySelector('[name="end_date"]').value = '2026-12-26';
  form.querySelector('[name="half_day"]').checked = true;
  form.querySelector('[name="reason"]').value = 'Christmas';
  form.requestSubmit();
  await settle();

  expect(sent('POST', '/holidays')).toEqual([
    {
      member_id: null,
      start_date: '2026-12-25',
      end_date: '2026-12-25',
      half_day: true,
      reason: 'Christmas',
    },
  ]);
});

test('booked leave counts at once, without waiting for the project to reload', async () => {
  const { state } = await import('../modules/state.js');
  const booked = {
    id: 'h9',
    member_id: 'u2',
    start_date: '2026-12-22',
    end_date: '2026-12-22',
    half_day: false,
    reason: 'Dentist',
  };
  const answer = (body) => ({ ok: true, status: 200, json: async () => body });
  globalThis.fetch.mockImplementation(async (path, init) => {
    const url = String(path);
    if (init?.method === 'POST' && url.endsWith('/holidays')) return answer(booked);
    if (init?.method === 'DELETE') return { ok: true, status: 204, json: async () => null };
    // The reload after a change never answers: what shows came from the change itself.
    if (url.endsWith('/holidays')) return new Promise(() => {});
    return answer(url.endsWith('/sprints') ? null : []);
  });
  document.querySelector('[data-view="team"]').click();
  await settle();
  document.querySelector('#book-leave-team').click();
  await settle();
  const form = document.querySelector('#modal-form');
  form.querySelector('[name="member_id"]').value = 'u2';
  form.querySelector('[name="start_date"]').value = '2026-12-22';
  form.querySelector('[name="end_date"]').value = '2026-12-22';
  form.requestSubmit();
  await settle();
  expect(state.holidays.map((leave) => leave.id)).toContain('h9');
});

const show = async (view) => {
  document.querySelector(`[data-view="${view}"]`).click();
  await settle();
};

test('the owner can make a teammate a lead, and nobody else is offered it', async () => {
  const { state } = await import('../modules/state.js');
  await show('team');
  const role = document.querySelector('[data-role-member="u2"]');
  expect(document.querySelector('[data-role-member="u1"]')).toBeNull(); // not on the owner
  role.value = 'lead';
  role.dispatchEvent(new Event('change'));
  await settle();
  expect(globalThis.fetch.mock.calls.find(([path]) => String(path).endsWith('/role'))[1].body).toBe(
    JSON.stringify({ role: 'lead' }),
  );

  // A lead who is not the owner manages the team but hands out no roles.
  state.project = { ...state.project, owner_id: 'u2', lead_ids: ['u1'] };
  await show('overview');
  await show('team');
  expect(document.querySelector('#invite-team')).not.toBeNull();
  expect(document.querySelector('[data-role-member]')).toBeNull();

  // A member does neither.
  state.project = { ...state.project, owner_id: 'u2', lead_ids: [] };
  await show('overview');
  await show('team');
  expect(document.querySelector('#invite-team')).toBeNull();
  expect(document.querySelector('#invite-side')).toBeNull();
  expect(document.querySelector('#project-settings')).toBeNull();
});

// Last: it signs out, and every test after it would start at the sign-in page.
test('the account menu turns emails off, and deleting needs the password', async () => {
  document.querySelector('#account').click();
  const form = document.querySelector('#modal-form');
  form.querySelector('[name="email_notifications"]').checked = false;
  form.requestSubmit();
  await settle();
  expect(sent('PATCH', '/auth/me')).toEqual([{ email_notifications: false, digest: 'off' }]);

  document.querySelector('#account').click();
  document.querySelector('#delete-account').click();
  await settle();
  expect(document.querySelector('#modal-error').textContent).toContain('password');
  expect(globalThis.fetch.mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(false);

  document.querySelector('#delete-password').value = 'correct horse battery staple';
  document.querySelector('#delete-account').click();
  await settle();
  document.querySelector('#confirmation-accept').click();
  await settle();
  const deletion = globalThis.fetch.mock.calls.find(([, init]) => init?.method === 'DELETE');
  expect(deletion[0]).toBe('/auth/me');
  expect(JSON.parse(deletion[1].body)).toEqual({ password: 'correct horse battery staple' });
});
