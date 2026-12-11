import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { open, person, ready } from './helpers.js';

test('personal workspace: action acknowledgements, impact summary, rhythm and accessible themes', async ({
  page,
  request,
  browser,
}, info) => {
  test.setTimeout(90_000);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const who = await person(request);
  const headers = { Authorization: `Bearer ${who.access_token}` };
  expect(
    (await request.put('/auth/me/appearance', { headers, data: { theme: 'light' } })).status(),
  ).toBe(200);
  const created = await request.post('/projects', {
    headers,
    data: { name: 'Meaningful work', key: `W${Date.now().toString(36)}` },
  });
  expect(created.status()).toBe(201);
  const project = await created.json();
  await request.post(`/organizations/${project.organization_id}/announcements`, {
    headers,
    data: { title: 'A new chapter', message: 'A place for meaningful work.' },
  });
  await open(page, who, project, 'actions');
  await expect(page.getByRole('heading', { name: 'Action inbox', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'A new chapter', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Mark all seen' }).click();
  await expect(page.getByRole('heading', { name: 'You’re all caught up.' })).toBeVisible();
  await page.reload();
  await ready(page);
  await expect(page.getByRole('heading', { name: 'You’re all caught up.' })).toBeVisible();
  await page.locator('.side-nav [data-view="impact"]').click();
  await expect(page.locator('#impact-text')).toBeVisible();
  await page.locator('#impact-text').fill('I helped our team ship thoughtfully.');
  await page.evaluate(() => document.dispatchEvent(new Event('aas:synced')));
  await expect(page.locator('#impact-text')).toHaveValue('I helped our team ship thoughtfully.');
  await page.getByRole('button', { name: 'Save summary', exact: true }).click();
  await expect
    .poll(
      async () =>
        (
          await (
            await request.get(
              `/auth/me/impact?month=${await page.locator('#impact-month').inputValue()}`,
              { headers },
            )
          ).json()
        ).draft,
    )
    .toBe('I helped our team ship thoughtfully.');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export saved summary' }).click();
  expect((await download).suggestedFilename()).toContain('arc-impact-');
  await page.locator('.side-nav [data-view="personal"]').click();
  await expect(page.locator('#work-timezone')).toBeVisible();
  await page.locator('#work-timezone').selectOption('Europe/London');
  await page.getByRole('button', { name: 'Save preferences' }).click();
  await expect
    .poll(
      async () =>
        (await (await request.get('/auth/me/workspace', { headers })).json()).preferences.timezone,
    )
    .toBe('Europe/London');
  await expect(page.getByRole('heading', { name: 'Calendar connections' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Your activity', exact: true })).toBeVisible();
  const history = await (await request.get('/auth/me/activity', { headers })).json();
  if (history.durable) {
    await page.locator('#database-activity > summary').click();
    await page.locator('#activity-filter').selectOption('work_preferences');
    await ready(page);
    await expect(page.locator('.activity-list')).toContainText('Work preferences');
    await expect(page.locator('.activity-list')).toContainText('timezone');
    await page.locator('#activity-filter').selectOption('');
    await ready(page);
  }
  const times = await page.evaluate(() => {
    const at = new Date(Date.now() + 3 * 86400000);
    at.setHours(14, 0, 0, 0);
    const local = (value) =>
      `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}T${String(value.getHours()).padStart(2, '0')}:00`;
    const end = new Date(at.getTime() + 3600000);
    return { start: local(at), end: local(end), iso: at.toISOString() };
  });
  await page.locator('#focus-start').fill(times.start);
  await page.locator('#focus-end').fill(times.end);
  await page.getByRole('button', { name: 'Protect time', exact: true }).click();
  await expect(page.locator('[data-focus-remove]')).toBeVisible();
  await page.reload();
  await ready(page);
  await expect(page.locator('[data-focus-remove]')).toBeVisible();
  await page.locator('[data-focus-remove]').click();
  await page.locator('#confirmation-accept').click();
  await expect(page.locator('[data-focus-remove]')).toHaveCount(0);
  for (const theme of ['light', 'dark']) {
    if ((await page.locator('html').getAttribute('data-theme')) !== theme) {
      await page.locator('#theme-toggle').click();
    }
    await expect
      .poll(
        async () =>
          (await (await request.get('/auth/me/workspace', { headers })).json()).appearance?.theme,
      )
      .toBe(theme);
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      for (const view of ['actions', 'impact', 'personal']) {
        if (width === 1440) await page.locator(`.side-nav [data-view="${view}"]`).click();
        else {
          await page.locator('.mobile-more > summary').click();
          await page.locator(`.mobile-more [data-view="${view}"]`).click();
        }
        await ready(page);
        const audit = await new AxeBuilder({ page }).analyze();
        expect(audit.violations.filter((v) => ['serious', 'critical'].includes(v.impact))).toEqual(
          [],
        );
      }
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      ).toBeTruthy();
      await page.screenshot({
        path: info.outputPath(`rhythm-${theme}-${width}.png`),
        fullPage: true,
      });
    }
  }
  const anotherDevice = await browser.newContext({ baseURL: new URL(page.url()).origin });
  try {
    const otherPage = await anotherDevice.newPage();
    await open(otherPage, who, project, 'personal');
    await expect(otherPage.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect(
      otherPage.getByRole('heading', { name: 'Your activity', exact: true }),
    ).toBeVisible();
    if (history.durable)
      await expect(otherPage.locator('.activity-list')).toContainText('Work preferences');
  } finally {
    await anotherDevice.close();
  }
});
