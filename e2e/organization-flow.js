import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { open, person, ready, teamMember } from './helpers.js';

test('organization dashboard: broadcasts, people, calendar invitations and member RSVP', async ({
  page,
  request,
  browser,
}, info) => {
  const admin = await person(request);
  const member = await teamMember(request),
    email = member.email;
  const headers = { Authorization: `Bearer ${admin.access_token}` };
  const memberHeaders = { Authorization: `Bearer ${member.access_token}` };
  const created = await request.post('/projects', {
    headers,
    data: { name: 'Northstar', key: `O${Date.now().toString(36)}` },
  });
  expect(created.status()).toBe(201);
  const project = await created.json();
  const invite = await request.post(`/projects/${project.id}/invitations`, {
    headers,
    data: { email },
  });
  const accepted = await request.post(`/invitations/${(await invite.json()).id}/accept`, {
    headers: memberHeaders,
  });
  expect(accepted.status()).toBe(200);
  const updated = await accepted.json();
  const base = `/organizations/${project.organization_id}`;
  await page.addInitScript(() => localStorage.setItem('aas_theme', JSON.stringify('light')));
  await open(page, admin, updated, 'organization');
  await expect(page.locator('#time-suggestion-form')).toBeVisible();
  const searchDay = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
  await page.locator('#suggestion-day').fill(searchDay);
  await page.locator(`#suggestion-person-${member.user.id}`).check();
  await page.getByRole('button', { name: 'Suggest available times' }).click();
  await expect(page.locator('[data-apply-slot]').first()).toBeVisible();
  await page.locator('[data-apply-slot]').first().click();
  await expect(page.locator(`#org-invite-${member.user.id}`)).toBeChecked();
  await expect(page.locator('#org-event-title')).toBeFocused();
  await expect(page.locator('#org-announcement-form')).toBeVisible();
  await expect(page.locator('.org-directory')).toContainText('Rowan Member');
  await page.locator('#org-person-search').fill('Rowan');
  await expect(page.locator('[data-org-person]:visible')).toHaveCount(1);
  await page.locator('[data-org-person]:visible > summary').click();
  await expect(page.locator('[data-org-person]:visible')).toContainText(email);
  await page.locator('#org-announcement-title').fill('Launch week');
  await page.locator('#org-announcement-message').fill('One direction, every team.');
  await page.evaluate(() => document.dispatchEvent(new Event('aas:synced')));
  await expect(page.locator('#org-announcement-message')).toHaveValue('One direction, every team.');
  await page.getByRole('button', { name: 'Publish announcement', exact: true }).click();
  await expect(page.locator('.org-announcement')).toContainText('One direction, every team.');
  await expect(page.locator('#org-announcement-message')).toHaveValue('');
  await expect(
    page.getByRole('heading', { name: 'Organization activity', exact: true }),
  ).toBeVisible();
  if ((await (await request.get(base + '/activity', { headers })).json()).durable) {
    await page.locator('#database-activity > summary').click();
    await page.locator('#activity-filter').selectOption('organization_announcements');
    await ready(page);
    await expect(page.locator('.activity-list')).toContainText('Announcement created');
    await expect(page.locator('.activity-list')).not.toContainText('One direction, every team.');
    await page.locator('#activity-filter').selectOption('');
    await ready(page);
    await page.locator('#database-activity > summary').click();
  }

  await page.locator('#org-event-title').fill('Organization town hall');
  await page.locator('#org-event-start').fill('2030-02-04T10:00');
  await page.locator('#org-event-end').fill('2030-02-04T11:00');
  await page.locator('#org-event-location').fill('Main room');
  // Recipient selection survives the same background repaint as the main forms.
  await page.locator('#org-event-audience').selectOption('selected');
  await expect(page.locator('#org-attendee-picker')).toBeVisible();
  await page.locator(`#org-invite-${member.user.id}`).check();
  await page.evaluate(() => document.dispatchEvent(new Event('aas:synced')));
  await expect(page.locator(`#org-invite-${member.user.id}`)).toBeChecked();
  await expect(page.locator('#org-attendee-picker')).toBeVisible();
  await page.locator('#org-event-audience').selectOption('organization');
  await page.getByRole('button', { name: 'Send invitations', exact: true }).click();
  await expect(page.locator('.org-event')).toContainText('Organization town hall');
  const event = (await (await request.get(base + '/dashboard', { headers })).json()).events[0];
  expect(event.invited_ids).toContain(member.user.id);
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Add to calendar', exact: true }).click();
  expect((await download).suggestedFilename()).toBe('arc-event.ics');
  await page.locator('#org-time-off-label').fill('Team reset day');
  await page.locator('#org-time-off-start').fill('2030-02-07');
  await page.locator('#org-time-off-end').fill('2030-02-07');
  await page.getByRole('button', { name: 'Assign time off', exact: true }).click();
  await expect(page.locator('.org-time-off-row')).toContainText('Team reset day');
  const holidayConflict = await request.post(base + '/events', {
    headers,
    data: {
      title: 'Should be blocked',
      starts_at: '2030-02-07T10:00:00Z',
      ends_at: '2030-02-07T11:00:00Z',
    },
  });
  expect(holidayConflict.status()).toBe(409);
  await page.screenshot({ path: info.outputPath('organization-light.png'), fullPage: true });
  let audit = await new AxeBuilder({ page }).analyze();
  expect(audit.violations.filter((item) => ['serious', 'critical'].includes(item.impact))).toEqual(
    [],
  );

  const context = await browser.newContext({
    baseURL: new URL(page.url()).origin,
    viewport: { width: 390, height: 844 },
  });
  const memberPage = await context.newPage();
  await open(memberPage, member, updated, 'overview');
  await expect(memberPage.locator('.org-feed')).toContainText('One direction, every team.');
  await expect(memberPage.locator('.org-feed')).toContainText('Organization town hall');
  await expect(memberPage.locator('.org-time-off-row')).toContainText('Team reset day');
  await expect(memberPage.locator('[data-time-off-cancel]')).toHaveCount(0);
  await expect(memberPage.locator('[data-view="organization"]')).toHaveCount(0);
  await memberPage.locator('[data-org-rsvp]').selectOption('accepted');
  await expect
    .poll(
      async () =>
        (await (await request.get(base + '/feed', { headers: memberHeaders })).json()).events[0]
          .responses[member.user.id],
    )
    .toBe('accepted');
  await expect(memberPage.locator('.org-feed .tag')).toContainText('accepted');
  expect(await memberPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
    true,
  );
  audit = await new AxeBuilder({ page: memberPage }).analyze();
  expect(audit.violations.filter((item) => ['serious', 'critical'].includes(item.impact))).toEqual(
    [],
  );
  await memberPage.screenshot({
    path: info.outputPath('member-invitation-mobile.png'),
    fullPage: true,
  });

  await page.locator('[data-org-refresh]').first().click();
  await expect(page.locator('.org-event .tag')).toContainText('1/2 accepted');
  await page.locator(`#reschedule-${event.id} > summary`).click();
  await page.locator(`#reschedule-start-${event.id}`).fill('2030-02-05T10:00');
  await page.locator(`#reschedule-end-${event.id}`).fill('2030-02-05T11:00');
  await page.getByRole('button', { name: 'Review reschedule', exact: true }).click();
  await page.locator('#confirmation-accept').click();
  await expect(page.locator('.org-event .tag')).toContainText('0/2 accepted');
  const rescheduled = (await (await request.get(base + '/dashboard', { headers })).json())
    .events[0];
  expect(rescheduled.revision).toBe(1);
  expect(rescheduled.responses).toEqual({});
  const calendar = await request.get(base + `/events/${event.id}/calendar`, { headers });
  expect(await calendar.text()).toContain(`UID:${event.id}@arc`);
  expect(await calendar.text()).toContain('SEQUENCE:1');
  await memberPage.locator('[data-org-refresh]').click();
  await expect(memberPage.locator('[data-org-rsvp]')).toHaveValue('');
  await memberPage.locator('[data-org-rsvp]').selectOption('accepted');
  await expect
    .poll(
      async () =>
        (await (await request.get(base + '/feed', { headers: memberHeaders })).json()).events[0]
          .responses[member.user.id],
    )
    .toBe('accepted');
  await page.locator('#theme-toggle').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.screenshot({ path: info.outputPath('organization-dark.png'), fullPage: true });
  audit = await new AxeBuilder({ page }).analyze();
  expect(audit.violations.filter((item) => ['serious', 'critical'].includes(item.impact))).toEqual(
    [],
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('#org-event-form')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  audit = await new AxeBuilder({ page }).analyze();
  expect(audit.violations.filter((item) => ['serious', 'critical'].includes(item.impact))).toEqual(
    [],
  );
  await page.screenshot({ path: info.outputPath('organization-dark-mobile.png'), fullPage: true });
  await page.getByRole('button', { name: 'Cancel time off', exact: true }).click();
  await page.locator('#confirmation-cancel').click();
  await expect(page.locator('.org-time-off-row')).toContainText('Team reset day');
  await page.getByRole('button', { name: 'Cancel time off', exact: true }).click();
  await page.locator('#confirmation-accept').click();
  await expect(page.locator('.org-time-off-row')).toHaveCount(0);
  await page.getByRole('button', { name: 'Cancel event', exact: true }).click();
  await page.locator('#confirmation-cancel').click();
  expect(
    (await (await request.get(base + '/dashboard', { headers })).json()).events[0].cancelled_at,
  ).toBeNull();
  await page.getByRole('button', { name: 'Cancel event', exact: true }).click();
  await page.locator('#confirmation-accept').click();
  await expect(page.locator('.org-event')).toContainText('Cancelled');
  await memberPage.locator('[data-org-refresh]').click();
  await expect(memberPage.locator('.org-event')).toContainText('Cancelled');
  await page.reload();
  await ready(page);
  await expect(page.locator('.org-announcement')).toContainText('Launch week');
  await context.close();
});
