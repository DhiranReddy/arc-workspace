import { beforeEach, expect, test, vi } from 'vitest';
import { clearSession, state } from '../modules/state.js';
import { appTemplate } from '../modules/views.js';
import {
  bindOrganization,
  ensureOrganization,
  organizationDashboard,
  organizationEventsOn,
  organizationCalendar,
  organizationFeed,
  refreshOrganization,
} from '../modules/organization.js';

const data = () => ({
  organization_id: 'org1',
  name: 'Northstar',
  people: [
    {
      id: 'u1',
      name: 'Ada',
      email: 'ada@example.com',
      title: 'Engineer',
      skills: 'Python',
      capacity_hours_per_day: 8,
      admin: true,
      projects: [],
    },
  ],
  projects: [],
  announcements: [],
  events: [],
});
const reply = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
const settle = async () => {
  for (let i = 0; i < 12; i += 1) await Promise.resolve();
};

beforeEach(() => {
  clearSession();
  state.user = { id: 'u1', name: 'Ada' };
  state.token = crypto.randomUUID();
  state.project = null;
  state.view = 'organization';
  state.organizationNav = true;
  state.organizations = [{ id: 'org1', name: 'Northstar', admin: true }];
  state.organizationId = 'org1';
  state.organizationData = data();
  document.body.innerHTML = '';
});

test('the org dashboard is independent of project membership and work dashboard stays available', () => {
  document.body.innerHTML = appTemplate();
  expect(document.querySelector('.side-nav [data-view="organization"]')).not.toBeNull();
  expect(document.querySelector('#org-announcement-form')).not.toBeNull();
  expect(document.querySelector('#org-event-form')).not.toBeNull();
  expect(document.querySelector('[data-view="overview"]')).not.toBeNull();
  expect(document.querySelector('.side-nav [data-view="work"]')).toBeNull();
  expect(document.querySelector('.side-nav [data-then-scroll="#org-directory"]')).not.toBeNull();
  state.organizations[0].admin = false;
  expect(organizationDashboard()).toContain('Organization admin access required');
  expect(organizationDashboard()).not.toContain('ada@example.com');
});

test('a different organization cannot render the previous directory', () => {
  state.organizationId = 'org2';
  state.organizations.push({ id: 'org2', name: 'Other', admin: true });
  expect(organizationDashboard()).not.toContain('ada@example.com');
  state.organizationLoading = true;
  expect(organizationDashboard()).toContain('Loading your organization');
});

test('organization text is escaped and private details are never invented', () => {
  state.organizationData.announcements = [
    {
      title: '<script>bad</script>',
      message: '<img onerror="bad">',
      created_at: '2026-10-11T10:00:00Z',
    },
  ];
  const rendered = organizationDashboard();
  expect(rendered).toContain('&lt;script&gt;');
  expect(rendered).not.toContain('<script>');
  expect(rendered).toContain('Private reviews and journals stay private');
});

test('directory search reapplies restored text after a background repaint', () => {
  document.body.innerHTML = organizationDashboard();
  document.querySelector('#org-person-search').value = 'Nobody matches';
  bindOrganization(() => {});
  expect(document.querySelector('[data-org-person]').hidden).toBe(true);
  expect(document.querySelector('#org-no-people').hidden).toBe(false);
});

test('revoked admin permission clears the directory instead of showing stale data', async () => {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (path) => {
    if (path === '/organizations') return reply([{ id: 'org1', name: 'Northstar', admin: false }]);
    return reply({ organization_id: 'org1', name: 'Northstar', announcements: [], events: [] });
  });
  await refreshOrganization();
  expect(state.organizationData).toBeNull();
  expect(state.organizationId).toBe('');
  expect(organizationDashboard()).not.toContain('ada@example.com');
});

test('late reads cannot restore data after sign-out', async () => {
  let resolve;
  vi.spyOn(globalThis, 'fetch').mockImplementation(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const pending = refreshOrganization();
  clearSession();
  resolve(reply([{ id: 'org1', name: 'Northstar', admin: true }]));
  await pending;
  expect(state.organizations).toBeNull();
  expect(state.organizationData).toBeNull();
  expect(state.organizationFeed).toEqual([]);
});

test('failed reads have a cooldown, not an immediate repaint retry loop', async () => {
  state.organizations = null;
  const fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValue(reply({ detail: 'Unavailable' }, 500));
  ensureOrganization();
  await settle();
  expect(state.organizationError).toBeTruthy();
  ensureOrganization();
  await settle();
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(organizationFeed()).toContain('Try again');
});

test('organization feed and calendar distinguish initial loading from confirmed empty', () => {
  state.organizationData = null;
  state.organizationFeed = [];
  state.organizationLoading = true;
  expect(organizationFeed()).toContain('Loading organization updates');
  expect(organizationCalendar()).toContain('Loading organization invitations');

  state.organizationLoading = false;
  state.organizationFeed = [
    { organization_id: 'org1', name: 'Northstar', announcements: [], events: [] },
  ];
  expect(organizationFeed()).toContain('No organization updates yet');
  expect(organizationCalendar()).toContain('No organization event invitations yet');
});

test('organization feed, calendar and dashboard identify stale data during refresh', () => {
  state.organizationFeed = [
    {
      organization_id: 'org1',
      name: 'Northstar',
      announcements: [{ title: 'Launch', message: 'Ready', created_at: '2030-01-01' }],
      events: [
        {
          id: 'event1',
          title: 'Planning',
          starts_at: '2030-01-01T10:00:00Z',
          ends_at: '2030-01-01T11:00:00Z',
          timezone: 'UTC',
          invited_ids: ['u1'],
          responses: {},
        },
      ],
    },
  ];
  state.organizationLoading = true;
  expect(organizationFeed()).toContain('showing the last loaded updates');
  expect(organizationCalendar()).toContain('showing the last loaded calendar');
  expect(organizationDashboard()).toContain('Showing the last loaded information');
});

test('organization feed and calendar render explicit read failures with retry', () => {
  state.organizationLoading = false;
  state.organizationError = 'Network unavailable';
  expect(organizationFeed()).toContain('Network unavailable');
  expect(organizationCalendar()).toContain('Try again');
});

test('an unconfirmed announcement retries with the same ID and preserves the typed message', async () => {
  const sent = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (_path, init) => {
    sent.push(JSON.parse(init.body));
    throw new Error('offline');
  });
  document.body.innerHTML = organizationDashboard();
  bindOrganization(() => {});
  const form = document.querySelector('#org-announcement-form');
  document.querySelector('#org-announcement-title').value = 'Release day';
  document.querySelector('#org-announcement-message').value = 'Thank you';
  form.dispatchEvent(new Event('submit', { cancelable: true }));
  form.dispatchEvent(new Event('submit', { cancelable: true }));
  await settle();
  expect(sent).toHaveLength(1);
  expect(form.querySelector('.org-form-status').textContent).toContain('Send not confirmed');
  form.dispatchEvent(new Event('submit', { cancelable: true }));
  await settle();
  expect(sent).toHaveLength(2);
  expect(sent[1].id).toBe(sent[0].id);
  expect(document.querySelector('#org-announcement-message').value).toBe('Thank you');
});

test('a confirmed announcement does not clear newer typing', async () => {
  let resolve;
  vi.spyOn(globalThis, 'fetch').mockImplementation((path, init) => {
    if (init?.method === 'POST')
      return new Promise((done) => {
        resolve = done;
      });
    if (path === '/organizations')
      return Promise.resolve(reply([{ id: 'org1', name: 'Northstar', admin: true }]));
    if (path.endsWith('/dashboard')) return Promise.resolve(reply(data()));
    return Promise.resolve(
      reply({ organization_id: 'org1', name: 'Northstar', announcements: [], events: [] }),
    );
  });
  document.body.innerHTML = organizationDashboard();
  bindOrganization(() => {});
  document.querySelector('#org-announcement-title').value = 'First';
  document.querySelector('#org-announcement-message').value = 'First message';
  document
    .querySelector('#org-announcement-form')
    .dispatchEvent(new Event('submit', { cancelable: true }));
  document.querySelector('#org-announcement-message').value = 'My next message';
  resolve(reply({ id: 'saved' }, 201));
  await settle();
  expect(document.querySelector('#org-announcement-message').value).toBe('My next message');
});

test('calendar markers respect timezone, exclusive end, cancellations and declined invitations', () => {
  state.project = { timezone: 'Asia/Kolkata' };
  const event = {
    title: 'Midnight',
    starts_at: '2030-01-01T18:30:00Z',
    ends_at: '2030-01-02T18:30:00Z',
    responses: {},
  };
  state.organizationFeed = [{ events: [event] }];
  expect(organizationEventsOn('2030-01-01')).toEqual([]);
  expect(organizationEventsOn('2030-01-02')).toEqual([event]);
  expect(organizationEventsOn('2030-01-03')).toEqual([]);
  event.responses.u1 = 'declined';
  expect(organizationEventsOn('2030-01-02')).toEqual([]);
});
