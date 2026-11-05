import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { open, person } from './helpers.js';

const workspace = async (request) => {
  const who = await person(request);
  const headers = { Authorization: `Bearer ${who.access_token}` };
  const project = await (
    await request.post('/projects', {
      headers,
      data: { name: 'Safe changes', key: `R${Date.now().toString(36)}`, timezone: 'UTC' },
    })
  ).json();
  const base = `/projects/${project.id}`;
  const profile = await request.patch(`${base}/members/${who.user.id}`, {
    headers,
    data: { skills: 'Payments' },
  });
  expect(profile.ok()).toBe(true);
  const today = new Date().toISOString().slice(0, 10);
  const end = new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10);
  const sprint = await (
    await request.post(`${base}/sprints`, {
      headers,
      data: {
        name: 'Recovery sprint',
        start_date: today,
        end_date: end,
        committed_story_points: 20,
      },
    })
  ).json();
  const story = await (
    await request.post(`${base}/issues`, {
      headers,
      data: {
        title: 'Payment recovery',
        sprint_id: sprint.id,
        story_points: 8,
        labels: ['billing'],
        priority: 'high',
      },
    })
  ).json();
  return { who, headers, project, base, sprint, story };
};

for (const theme of ['light', 'dark']) {
  test(`${theme}: edit a split, recover a committed response loss, and open original history`, async ({
    page,
    request,
  }, testInfo) => {
    const context = await workspace(request);
    await page.addInitScript(
      (value) => localStorage.setItem('aas_theme', JSON.stringify(value)),
      theme,
    );
    await page.route(`**/issues/${context.story.id}/split`, (route) =>
      route.fulfill({
        json: {
          parts: [
            {
              title: 'Authorize payments',
              description: 'Authorize safely.',
              story_points: 2,
              acceptance: ['Recover safely'],
            },
            { title: 'Capture payments', description: 'Capture once.', story_points: 1 },
          ],
          note: '',
          generated_by: 'review fixture',
        },
      }),
    );
    let lost = false;
    const submitted = [];
    await page.route(`**/issues/${context.story.id}/split/apply`, async (route) => {
      submitted.push(route.request().postDataJSON());
      const response = await route.fetch();
      expect(response.ok()).toBe(true);
      if (!lost) {
        lost = true;
        await route.abort('failed');
      } else await route.fulfill({ response });
    });
    await open(page, context.who, context.project, 'work');
    await page.locator(`[data-issue="${context.story.id}"]`).click();
    await page.locator('#split-issue').click();
    await page.locator('[data-split-field="title"]').first().fill('Authorize and recover');
    await page.locator('[data-split-field="story_points"]').first().fill('3');
    await expect(page.locator('#issue-drawer')).toHaveCSS('opacity', '1');
    const accessibility = await new AxeBuilder({ page }).include('#issue-drawer').analyze();
    expect(
      accessibility.violations.filter(({ impact }) => ['serious', 'critical'].includes(impact)),
    ).toEqual([]);
    await page.screenshot({ path: testInfo.outputPath('split-review.png') });
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(
      false,
    );
    await page.screenshot({ path: testInfo.outputPath('split-review-mobile.png') });
    await page.locator('#split-apply').click();
    await expect(page.locator('#split-apply')).toContainText('retry');
    await expect(page.locator('[data-split-field="title"]').first()).toBeDisabled();
    await page.reload();
    await expect(page.locator('#issue-drawer')).toHaveCount(0);
    await expect(page.locator('.review-recovery')).toBeVisible();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.evaluate(() => window.scrollTo(0, 0));
    const trayAccessibility = await new AxeBuilder({ page }).include('.review-recovery').analyze();
    expect(
      trayAccessibility.violations.filter(({ impact }) => ['serious', 'critical'].includes(impact)),
    ).toEqual([]);
    await page.screenshot({ path: testInfo.outputPath('recovery-tray.png') });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: testInfo.outputPath('recovery-tray-mobile.png') });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.locator(`[data-resume-review="${context.story.id}"]`).click();
    await expect(page.locator('#modal')).toContainText('Authorize and recover');
    await expect(page.locator('#modal .modal')).toHaveCSS('opacity', '1');
    expect(submitted).toHaveLength(1);
    const recoveredAccessibility = await new AxeBuilder({ page }).include('#modal').analyze();
    expect(
      recoveredAccessibility.violations.filter(({ impact }) =>
        ['serious', 'critical'].includes(impact),
      ),
    ).toEqual([]);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.screenshot({ path: testInfo.outputPath('split-recovered.png') });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: testInfo.outputPath('split-recovered-mobile.png') });
    await page.locator('#modal-form [type="submit"]').click();
    await expect(page.locator('#modal')).toHaveCount(0);
    await expect(page.locator('#issue-drawer')).toHaveCount(0);
    expect(submitted).toHaveLength(2);
    expect(submitted[1]).toEqual(submitted[0]);
    const rows = await (
      await request.get(`${context.base}/issues`, { headers: context.headers })
    ).json();
    expect(rows).toHaveLength(2);
    expect(rows.find((row) => row.title === 'Authorize and recover').story_points).toBe(3);
    await page.locator('.issue-card').filter({ hasText: 'Authorize and recover' }).click();
    await page.getByRole('button', { name: 'View original story and history' }).click();
    await expect(page.locator('.closed-story-note')).toContainText('history are preserved');
    await expect(page.locator('#save-issue')).toHaveCount(0);
    await page.getByRole('button', { name: 'Open story 1' }).click();
    await expect(page.locator('#issue-title')).toHaveValue('Authorize and recover');
  });
}

test('an edited split survives reload and requires a deliberate comparison after a teammate changes its source', async ({
  page,
  request,
}) => {
  const context = await workspace(request);
  await page.route(`**/issues/${context.story.id}/split`, (route) =>
    route.fulfill({
      json: {
        parts: [
          {
            title: 'First part',
            description: 'Keep my scope',
            story_points: 3,
            acceptance: ['Test it'],
          },
          { title: 'Second part', description: '', story_points: 2, acceptance: [] },
        ],
        note: '',
        generated_by: 'fixture',
      },
    }),
  );
  const submitted = [];
  await page.route(`**/issues/${context.story.id}/split/apply`, async (route) => {
    submitted.push(route.request().postDataJSON());
    await route.continue();
  });
  await open(page, context.who, context.project, 'work');
  await page.locator(`[data-issue="${context.story.id}"]`).click();
  await page.locator('#split-issue').click();
  await page.locator('[data-split-field="title"]').first().fill('My edited replacement');
  await page.locator('#split-keep').check();
  const changed = await request.patch(`${context.base}/issues/${context.story.id}`, {
    headers: context.headers,
    data: { description: 'A teammate clarified the source', priority: 'low' },
  });
  expect(changed.ok()).toBe(true);
  const latest = await changed.json();
  await page.reload();
  await page.locator(`[data-resume-review="${context.story.id}"]`).click();
  await expect(page.locator('[data-split-field="title"]').first()).toHaveValue(
    'My edited replacement',
  );
  await expect(page.locator('#split-keep')).toBeChecked();
  await expect(page.locator('#split-apply')).toBeDisabled();
  await page.locator('.split .story-conflict-note summary').click();
  await expect(page.locator('.split .story-conflict-note')).toContainText(
    'A teammate clarified the source',
  );
  await page.locator('#split-use-latest').click();
  await page.locator('#confirmation-cancel').click();
  await expect(page.locator('#split-apply')).toBeDisabled();
  await page.locator('#split-use-latest').click();
  await page.locator('#confirmation-accept').click();
  await expect(page.locator('#split-apply')).toBeEnabled();
  expect(submitted).toHaveLength(0);
  await page.locator('#split-apply').click();
  await expect(page.locator('#issue-drawer')).toHaveCount(0);
  expect(submitted).toHaveLength(1);
  expect(submitted[0]).toMatchObject({ expected_version: latest.version, keep_original: true });
  const rows = await (
    await request.get(`${context.base}/issues`, { headers: context.headers })
  ).json();
  expect(rows).toHaveLength(3);
  expect(rows.find((row) => row.title === 'My edited replacement')).toMatchObject({
    priority: 'low',
    description: 'Keep my scope',
  });
});

test('plan approval survives response loss and reload without duplicate assignments or activity', async ({
  page,
  request,
}) => {
  const context = await workspace(request);
  let lost = false;
  const submitted = [];
  await page.route(`**/sprints/${context.sprint.id}/plan/apply`, async (route) => {
    submitted.push(route.request().postDataJSON());
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    if (!lost) {
      lost = true;
      await route.abort('failed');
    } else await route.fulfill({ response });
  });
  await open(page, context.who, context.project, 'plan');
  await page.locator('#make-plan').click();
  await expect(page.locator('.plan-row')).toHaveCount(1);
  await page.locator('#apply-plan').click();
  await expect(page.locator('#apply-plan')).toContainText('retry');
  await page.reload();
  await expect(page.locator('#apply-plan')).toContainText('retry');
  await expect(page.locator('#make-plan')).toBeDisabled();
  await page.locator('#apply-plan').click();
  await expect(page.locator('.issue-card')).toHaveCount(1);
  expect(submitted).toHaveLength(2);
  expect(submitted[1]).toEqual(submitted[0]);
  const activities = await (
    await request.get(`${context.base}/activity`, { headers: context.headers })
  ).json();
  expect(
    activities.filter(
      (row) => row.text?.includes('assigned 1 story') || row.message?.includes('assigned 1 story'),
    ),
  ).toHaveLength(1);
});
