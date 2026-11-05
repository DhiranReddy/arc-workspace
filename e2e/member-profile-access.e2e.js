import { test, expect } from '@playwright/test';
import { open, person, teamMember } from './helpers.js';

test('members edit their own planning profiles while leads edit teammates', async ({
  page,
  request,
}) => {
  const lead = await person(request),
    member = await teamMember(request);
  const leadHeaders = { Authorization: `Bearer ${lead.access_token}` };
  const memberHeaders = { Authorization: `Bearer ${member.access_token}` };
  const created = await request.post('/projects', {
    headers: leadHeaders,
    data: { name: 'Profile boundaries', key: `P${Date.now().toString(36)}` },
  });
  expect(created.status()).toBe(201);
  const project = await created.json();
  const base = `/projects/${project.id}`;
  const invite = await request.post(`${base}/invitations`, {
    headers: leadHeaders,
    data: { email: member.email },
  });
  const joined = await request.post(`/invitations/${(await invite.json()).id}/accept`, {
    headers: memberHeaders,
  });
  expect(joined.status()).toBe(200);
  await open(page, member, await joined.json(), 'team');
  const own = page.locator(`[data-member="${member.user.id}"]`);
  await expect(page.locator(`[data-save-member="${lead.user.id}"]`)).toHaveCount(0);
  await own.locator('.team-edit > summary').filter({ hasText: 'Hours, skills and GitHub' }).click();
  await own.locator('[data-field="skills"]').fill('Postgres, React');
  await own.locator('[data-save-member]').click();
  await expect
    .poll(async () => {
      const response = await request.get(`${base}/members`, { headers: memberHeaders });
      return (await response.json()).find((person) => person.id === member.user.id).skills;
    })
    .toBe('Postgres, React');
  const denied = await request.patch(`${base}/members/${lead.user.id}`, {
    headers: memberHeaders,
    data: { capacity_hours_per_day: 1, skills: 'Unauthorized change' },
  });
  expect(denied.status()).toBe(403);
  await open(page, lead, project, 'team');
  const teammate = page.locator(`[data-member="${member.user.id}"]`);
  await teammate
    .locator('.team-edit > summary')
    .filter({ hasText: 'Hours, skills and GitHub' })
    .click();
  await teammate.locator('[data-field="capacity_hours_per_day"]').fill('6');
  await teammate.locator('[data-save-member]').click();
  await expect
    .poll(async () => {
      const response = await request.get(`${base}/members`, { headers: leadHeaders });
      return (await response.json()).find((person) => person.id === member.user.id)
        .capacity_hours_per_day;
    })
    .toBe(6);
});
