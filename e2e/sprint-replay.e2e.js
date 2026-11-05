import { expect, test } from '@playwright/test';
import { open, person } from './helpers.js';

const day = (offset) => {
  const value = new Date();
  value.setUTCDate(value.getUTCDate() + offset);
  return value.toISOString().slice(0, 10);
};

test('sprint create and close retries replay after the browser loses each response', async ({
  page,
  request,
}) => {
  const lead = await person(request);
  const headers = { Authorization: `Bearer ${lead.access_token}` };
  const made = await request.post('/projects', {
    headers,
    data: { name: 'Sprint replay', key: `R${Date.now().toString(36)}` },
  });
  expect(made.status()).toBe(201);
  const project = await made.json();
  await open(page, lead, project, 'overview');

  const createUrl = `**/projects/${project.id}/sprints`;
  const createBodies = [];
  let createCount = 0;
  await page.route(createUrl, async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    createBodies.push(route.request().postDataJSON());
    createCount += 1;
    if (createCount === 1) {
      const committed = await route.fetch();
      expect(committed.status()).toBe(201);
      await route.abort('failed');
      return;
    }
    await route.continue();
  });

  await page.locator('#new-sprint').click();
  await page.locator('#modal-form [name="goal"]').fill('A safely retried goal');
  await page.locator('#modal-form [type="submit"]').click();
  await expect(page.locator('#modal-error')).toContainText('Could not confirm the change');
  await expect(page.locator('#modal-form [name="goal"]')).toBeDisabled();
  await page.locator('#modal-form [type="submit"]').click();
  await expect(page.locator('#modal-form')).toHaveCount(0);

  expect(createBodies).toHaveLength(2);
  expect(createBodies[1]).toEqual(createBodies[0]);
  expect(createBodies[0].operation_id).toMatch(/^[0-9a-f-]{36}$/);
  const sprintRows = await (
    await request.get(`/projects/${project.id}/sprints`, { headers })
  ).json();
  expect(sprintRows).toHaveLength(1);
  const sprint = sprintRows[0];

  const targetResponse = await request.post(`/projects/${project.id}/sprints`, {
    headers,
    data: {
      name: 'Next sprint',
      start_date: day(40),
      end_date: day(53),
      committed_story_points: 20,
    },
  });
  expect(targetResponse.status()).toBe(201);
  const target = await targetResponse.json();
  const storyResponse = await request.post(`/projects/${project.id}/issues`, {
    headers,
    data: { sprint_id: sprint.id, title: 'Carry once', story_points: 5 },
  });
  expect(storyResponse.status()).toBe(201);
  const story = await storyResponse.json();

  await page.goto('/');
  await open(page, lead, project, 'sprints');
  await page.getByRole('button', { name: 'Sprint History', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Sprint History', exact: true })).toBeVisible();
  const closeUrl = `**/projects/${project.id}/sprints/${sprint.id}/close`;
  const closeBodies = [];
  let closeCount = 0;
  await page.route(closeUrl, async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    closeBodies.push(route.request().postDataJSON());
    closeCount += 1;
    if (closeCount === 1) {
      const committed = await route.fetch();
      expect(committed.status()).toBe(200);
      await route.abort('failed');
      return;
    }
    await route.continue();
  });
  await page.locator(`[data-close-sprint="${sprint.id}"]`).click();
  await page.locator('#modal-form [name="carry_over_to"]').selectOption(target.id);
  await page.locator('#modal-form [type="submit"]').click();
  await expect(page.locator('#modal-error')).toContainText('Could not confirm the change');
  await expect(page.locator('#modal-form [name="carry_over_to"]')).toBeDisabled();
  await page.locator('#modal-form [type="submit"]').click();
  await expect(page.locator('#modal-form')).toHaveCount(0);

  expect(closeBodies).toHaveLength(2);
  expect(closeBodies[1]).toEqual(closeBodies[0]);
  expect(closeBodies[0].operation_id).toMatch(/^[0-9a-f-]{36}$/);
  const savedStory = await (await request.get(`/issues/${story.id}`, { headers })).json();
  expect(savedStory.sprint_id).toBe(target.id);
  const activities = await (
    await request.get(`/projects/${project.id}/activity`, { headers })
  ).json();
  expect(activities.filter((entry) => entry.message.includes('closed Sprint 01'))).toHaveLength(1);
});
