import { expect, test } from '@playwright/test';
import { open, person, withDemo } from './helpers.js';

test('someone signs up, opens a demo, and finds the sprint', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Create an account' }).click();
  await page.getByLabel('Full name').fill('Grace Hopper');
  await page.getByLabel('Email address').fill(`grace-${Date.now()}@example.com`);
  await page.getByLabel('Password', { exact: true }).fill('correct horse battery');
  await page.locator('.auth-submit').click();
  await page.getByRole('button', { name: /open a demo workspace/ }).click();
  await expect(page.getByRole('heading', { name: 'Sprint 04 Overview' })).toBeVisible();
  await expect(page.locator('.page-head .title-tag')).toContainText('Active run');
});

test('a card dragged to Done stays there after a reload', async ({ page, request }) => {
  const ada = await person(request);
  const project = await withDemo(request, ada);
  await open(page, ada, project, 'work');

  const card = page.locator('.issue-card', { hasText: 'Receipt emails' });
  await card.dragTo(page.locator('[data-drop="done"]'));
  await expect(page.locator('[data-column="done"]')).toContainText('Receipt emails');
  await page.reload();
  await expect(page.locator('[data-column="done"]')).toContainText('Receipt emails');
});

test('an archived story opens read-only through its direct link', async ({ page, request }) => {
  const ada = await person(request);
  const project = await withDemo(request, ada);
  const headers = { Authorization: `Bearer ${ada.access_token}` };
  const sprints = await request.get(`/projects/${project.id}/sprints`, { headers });
  const closed = (await sprints.json()).find((sprint) => sprint.closed_at);
  const stories = await request.get(`/projects/${project.id}/sprints/${closed.id}/issues`, {
    headers,
  });
  const [story] = await stories.json();
  await open(page, ada, project);
  await page.goto(`/stories/${story.id}`);
  const drawer = page.locator('#issue-drawer');
  await expect(drawer).toBeVisible();
  await expect(drawer.locator('.closed-story-note')).toContainText('read-only');
  await expect(drawer.locator('#issue-title')).toBeDisabled();
  await expect(drawer.locator('#issue-points')).toBeDisabled();
  await expect(drawer.locator('#save-issue')).toHaveCount(0);
  await expect(drawer.locator('#comment-text')).toBeEnabled();
  await drawer.locator('#cancel-issue').click();
  await expect(drawer).toHaveCount(0);
});

test('a teammate’s change appears without a reload', async ({ browser, request }) => {
  const ada = await person(request);
  const project = await withDemo(request, ada);
  const page = await (await browser.newContext()).newPage();
  await open(page, ada, project, 'backlog');
  await expect(page.locator('#new-backlog-issue')).toBeVisible();
  await page.waitForTimeout(800); // the page's stream is open

  await request.post(`/projects/${project.id}/issues`, {
    headers: { Authorization: `Bearer ${ada.access_token}` },
    data: { title: 'Made somewhere else' },
  });
  await expect(page.locator('.backlog-row', { hasText: 'Made somewhere else' })).toBeVisible();
});

test('the backlog is ranked from the keyboard, and the rank is kept', async ({ page, request }) => {
  const ada = await person(request);
  const project = await withDemo(request, ada);
  for (const title of ['First', 'Second', 'Third'])
    await request.post(`/projects/${project.id}/issues`, {
      headers: { Authorization: `Bearer ${ada.access_token}` },
      data: { title },
    });
  await open(page, ada, project, 'backlog');

  await page.locator('[data-open-issue]', { hasText: 'Third' }).focus();
  const order = () => page.locator('.backlog-title strong').allTextContents();
  // Listening before the press: the save can finish before a later wait starts.
  const saved = page.waitForResponse((response) => response.request().method() === 'PATCH');
  await page.keyboard.press('Alt+ArrowUp');
  // Once the move is saved the page repaints; the story keeps the focus, so
  // the next press moves it again.
  expect((await saved).ok()).toBe(true);
  await expect.poll(order).toEqual(['First', 'Third', 'Second']);
  await expect(page.locator('[data-open-issue]', { hasText: 'Third' })).toBeFocused();
  const savedAgain = page.waitForResponse((response) => response.request().method() === 'PATCH');
  await page.keyboard.press('Alt+ArrowUp');
  // Optimistic ordering is not confirmation that PostgreSQL has committed it.
  // Reload only after the second save has succeeded too.
  expect((await savedAgain).ok()).toBe(true);
  await expect.poll(order).toEqual(['Third', 'First', 'Second']);
  await page.reload();
  await expect.poll(order).toEqual(['Third', 'First', 'Second']);
});

test('a description is written in Markdown and read formatted', async ({ page, request }) => {
  const ada = await person(request);
  const project = await withDemo(request, ada);
  await request.post(`/projects/${project.id}/issues`, {
    headers: { Authorization: `Bearer ${ada.access_token}` },
    data: { title: 'Formatted', description: '**Why**\n\n- one\n- two <script>x</script>' },
  });
  await open(page, ada, project, 'backlog');
  await page.locator('[data-open-issue]', { hasText: 'Formatted' }).click();

  const shown = page.locator('.description-view .md');
  await expect(shown.locator('strong')).toHaveText('Why');
  await expect(shown.locator('li')).toHaveCount(2);
  await expect(shown.locator('script')).toHaveCount(0);
});
