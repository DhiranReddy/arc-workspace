import { test, expect } from '@playwright/test';
import { open, person, teamMember } from './helpers.js';

test('scoped sprint edits require a lead and closed sprints reject further edits', async ({
  page,
  request,
  browser,
}) => {
  const lead = await person(request),
    member = await teamMember(request);
  const headers = { Authorization: `Bearer ${lead.access_token}` };
  const memberHeaders = { Authorization: `Bearer ${member.access_token}` };
  const made = await request.post('/projects', {
    headers,
    data: { name: 'Sprint boundaries', key: `S${Date.now().toString(36)}` },
  });
  const project = await made.json(),
    base = `/projects/${project.id}`;
  const invited = await request.post(`${base}/invitations`, {
    headers,
    data: { email: member.email },
  });
  const joined = await request.post(`/invitations/${(await invited.json()).id}/accept`, {
    headers: memberHeaders,
  });
  expect(joined.status()).toBe(200);
  const year = new Date().getFullYear();
  const created = await request.post(`${base}/sprints`, {
    headers,
    data: {
      name: 'Reviewed sprint',
      goal: 'Original goal',
      start_date: `${year}-10-05`,
      end_date: `${year}-10-16`,
      committed_story_points: 20,
    },
  });
  expect(created.status()).toBe(201);
  const sprint = await created.json(),
    path = `${base}/sprints/${sprint.id}`;
  await open(page, member, await joined.json(), 'sprints');
  await expect(page.locator(`[data-edit-sprint="${sprint.id}"]`)).toHaveCount(0);
  await expect(page.locator(`[data-close-sprint="${sprint.id}"]`)).toHaveCount(0);
  expect(
    (
      await request.patch(path, { headers: memberHeaders, data: { goal: 'Unauthorized' } })
    ).status(),
  ).toBe(403);
  const leadPage = await browser.newPage({ baseURL: new URL(page.url()).origin });
  await open(leadPage, lead, project, 'sprints');
  await leadPage.locator(`[data-edit-sprint="${sprint.id}"]`).click();
  await leadPage.locator('#modal-form [name="goal"]').fill('Reviewed goal');
  const teammateEdit = await request.patch(path, {
    headers,
    data: { goal: 'Teammate goal', expected_version: sprint.version },
  });
  expect(teammateEdit.status()).toBe(200);
  const conflict = leadPage.waitForResponse(
    (response) =>
      response.request().method() === 'PATCH' && response.url().endsWith(`/sprints/${sprint.id}`),
  );
  await leadPage.locator('#modal-form [type="submit"]').click();
  expect((await conflict).status()).toBe(409);
  await expect(leadPage.locator('#sprint-edit-conflict')).toContainText('Teammate goal');
  await expect(leadPage.locator('#modal-form [name="goal"]')).toHaveValue('Reviewed goal');
  await leadPage.locator('#sprint-keep-draft').click();
  const saved = leadPage.waitForResponse(
    (response) =>
      response.request().method() === 'PATCH' && response.url().endsWith(`/sprints/${sprint.id}`),
  );
  await leadPage.locator('#modal-form [type="submit"]').click();
  expect((await saved).status()).toBe(200);
  const closed = await request.post(path + '/close', { headers, data: {} });
  expect(closed.status()).toBe(200);
  expect((await request.patch(path, { headers, data: { goal: 'Too late' } })).status()).toBe(409);
  expect((await request.post(path + '/close', { headers, data: {} })).status()).toBe(409);
  await leadPage.context().close();
});
