import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { open, person, withDemo } from './helpers.js';

test('a private journal draft survives page navigation and clears after saving', async ({
  page,
  request,
}) => {
  const who = await person(request);
  const project = await withDemo(request, who);
  await open(page, who, project, 'memory');
  await expect(page.locator('#journal-text')).toBeVisible();
  await page.locator('#journal-text').fill('Something I want to discuss privately');
  await page.locator('#journal-shared').uncheck();
  await page.locator('.sidebar [data-view="team"]').click();
  await page.locator('.sidebar [data-view="memory"][data-memory-tab="journal"]').click();
  await expect(page.locator('#journal-text')).toHaveValue('Something I want to discuss privately');
  await expect(page.locator('#journal-shared')).not.toBeChecked();
  const saved = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' && response.url().endsWith('/work-entries'),
  );
  await page.locator('#journal-form [type="submit"]').click();
  const response = await saved;
  expect(response.ok()).toBe(true);
  expect((await response.json())[0]).toMatchObject({
    text: 'Something I want to discuss privately',
    shared: false,
  });
  await expect(page.locator('#journal-text')).toHaveValue('');
});

for (const theme of ['light', 'dark']) {
  test(`${theme}: sprint setup is deliberate, accessible, and saves the chosen details`, async ({
    page,
    request,
  }, testInfo) => {
    const who = await person(request);
    const project = await withDemo(request, who);
    await page.addInitScript(
      (value) => localStorage.setItem('aas_theme', JSON.stringify(value)),
      theme,
    );
    await open(page, who, project, 'sprints');
    await expect(page.locator('.sprint-card').first()).toBeVisible();
    await page.locator('#new-sprint').click();
    const form = page.locator('#modal-form');
    await expect(form).toBeVisible();
    await form.locator('[name="name"]').fill('A calmer checkout');
    await page.evaluate(() => document.dispatchEvent(new Event('aas:synced')));
    await expect(form.locator('[name="name"]')).toHaveValue('A calmer checkout');
    await form.locator('[name="goal"]').fill('Make payment recovery predictable');
    await form.locator('[name="start_date"]').fill('2026-11-02');
    await form.locator('[name="end_date"]').fill('2026-11-13');
    await form.locator('[name="committed_story_points"]').fill('24');
    await form.locator('[type="submit"]').focus();
    await page.keyboard.press('Tab');
    // Focus wraps to the dialog's first control, its close button.
    await expect(page.locator('#modal #close-x')).toBeFocused();
    const accessibility = await new AxeBuilder({ page }).include('#modal').analyze();
    expect(
      accessibility.violations.filter(({ impact }) => ['serious', 'critical'].includes(impact)),
    ).toEqual([]);
    await page.screenshot({ path: testInfo.outputPath('sprint-setup.png') });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: testInfo.outputPath('sprint-setup-mobile.png') });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
    expect(overflow).toBe(false);
    const saved = page.waitForResponse(
      (response) => response.request().method() === 'POST' && response.url().endsWith('/sprints'),
    );
    await form.locator('[type="submit"]').click();
    const response = await saved;
    expect(response.status()).toBe(201);
    expect(await response.json()).toMatchObject({
      name: 'A calmer checkout',
      goal: 'Make payment recovery predictable',
      start_date: '2026-11-02',
      end_date: '2026-11-13',
      committed_story_points: 24,
    });
    await expect(page.locator('#modal')).toHaveCount(0);
  });
}

test('a failed board refresh keeps loaded stories and offers a working retry', async ({
  page,
  request,
}) => {
  const who = await person(request);
  const project = await withDemo(request, who);
  await open(page, who, project, 'work');
  await expect(page.locator('.issue-card').first()).toBeVisible();
  const before = await page.locator('.issue-card').count();
  await page.route('**/sprints/*/issues', (route) =>
    route.fulfill({ status: 503, json: { detail: 'Unavailable' } }),
  );
  await page.evaluate(async () => {
    const { syncProjectFromApi } = await import('/static/modules/sync.js');
    await syncProjectFromApi();
  });
  await expect(page.locator('.issue-card')).toHaveCount(before);
  await expect(page.locator('.workspace-alert')).toContainText('last loaded work');
  await page.unroute('**/sprints/*/issues');
  await page.locator('#sync-retry').click();
  await expect(page.locator('.workspace-alert')).toHaveCount(0);
  await expect(page.locator('.issue-card')).toHaveCount(before);
});

test('refresh failure and offline state stay visible while navigating every data view', async ({
  page,
  request,
}) => {
  const who = await person(request);
  const project = await withDemo(request, who);
  await open(page, who, project, 'work');
  const story = page.locator('.issue-card').first();
  await expect(story).toBeVisible();
  const storyId = await story.getAttribute('data-issue');
  await page.route('**/sprints/*/issues', (route) =>
    route.fulfill({ status: 503, json: { detail: 'Unavailable' } }),
  );
  await page.evaluate(async () => {
    const { syncProjectFromApi } = await import('/static/modules/sync.js');
    await syncProjectFromApi();
  });
  const alert = page.locator('.workspace-alert[role="alert"]');
  await expect(alert).toBeVisible();
  await expect(alert).toContainText('Workspace refresh needs attention');
  await expect(page.locator(`[data-issue="${storyId}"]`)).toBeVisible();

  const views = [
    ['overview'],
    ['work'],
    ['standup'],
    ['backlog'],
    ['plan'],
    ['memory'],
    ['reviews', '[data-memory-tab="reviews"]'],
    ['knowledge', '[data-memory-tab="knowledge"]'],
    ['analytics'],
    ['sprints'],
    ['calendar'],
    ['team'],
    ['settings'],
  ];
  for (const [view, selector] of views) {
    await page
      .locator(selector || `.sidebar [data-view="${view}"]`)
      .first()
      .click();
    await expect(page.locator('.workspace-alert[role="alert"]')).toBeVisible();
  }

  await page.evaluate(() => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
    window.dispatchEvent(new Event('offline'));
  });
  await expect(page.locator('body')).toHaveClass(/offline/);
  await expect(page.locator('.offline-banner')).toContainText('You’re offline');

  await page.evaluate(() => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    window.dispatchEvent(new Event('online'));
  });
  await page.unroute('**/sprints/*/issues');
  await page.locator('#sync-retry').click();
  await expect(page.locator('.workspace-alert')).toHaveCount(0);
  await page.locator('.sidebar [data-view="work"]').click();
  await expect(page.locator(`[data-issue="${storyId}"]`)).toBeVisible();
});

test('a teammate edit cannot silently replace a draft and a conflict preserves the draft', async ({
  page,
  request,
}) => {
  const who = await person(request);
  const project = await withDemo(request, who);
  await open(page, who, project, 'work');
  await expect(page.locator('.issue-card').first()).toBeVisible();
  const card = page.locator('.issue-card').first();
  const id = await card.getAttribute('data-issue');
  await card.click();
  await page.locator('#issue-title').fill('My unsaved draft');
  const changed = await request.patch(`/projects/${project.id}/issues/${id}`, {
    headers: { Authorization: `Bearer ${who.access_token}` },
    data: { title: 'Teammate title' },
  });
  expect(changed.ok()).toBe(true);
  await page.evaluate(async () => {
    const { syncProjectFromApi } = await import('/static/modules/sync.js');
    await syncProjectFromApi();
  });
  await expect(page.locator('#issue-title')).toHaveValue('My unsaved draft');
  const rejected = page.waitForResponse(
    (response) =>
      response.request().method() === 'PATCH' && response.url().endsWith(`/issues/${id}`),
  );
  await page.locator('#save-issue').click();
  expect((await rejected).status()).toBe(409);
  await expect(page.locator('#issue-title')).toHaveValue('My unsaved draft');
  await expect(page.locator('.story-conflict-note')).toContainText('Your draft is safe');
  const stored = await request.get(`/issues/${id}`, {
    headers: { Authorization: `Bearer ${who.access_token}` },
  });
  expect((await stored.json()).title).toBe('Teammate title');
  await page.locator('.story-conflict-note summary').click();
  await expect(page.locator('.story-conflict-note')).toContainText('Teammate title');
  await page.locator('#issue-keep-draft').click();
  await page.locator('#save-issue').click();
  await expect(page.locator('#issue-drawer')).toHaveCount(0);
  const reconciled = await request.get(`/issues/${id}`, {
    headers: { Authorization: `Bearer ${who.access_token}` },
  });
  expect((await reconciled.json()).title).toBe('My unsaved draft');
});
