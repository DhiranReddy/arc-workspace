import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { open, person, ready, withDemo } from './helpers.js';

for (const theme of ['light', 'dark']) {
  test(`${theme}: private drafts survive reload with deliberate accessible discard`, async ({
    page,
    request,
  }, testInfo) => {
    const who = await person(request);
    const project = await withDemo(request, who);
    await page.addInitScript(
      (value) => localStorage.setItem('aas_theme', JSON.stringify(value)),
      theme,
    );
    await open(page, who, project, 'memory');
    await page.locator('#journal-text').fill('A private note for my next one-on-one');
    await page.locator('#journal-day').fill('2026-09-15');
    await page.locator('#journal-shared').uncheck();
    await expect(page.locator('#journal-draft-status')).toContainText('Not posted');
    await page.reload();
    await ready(page);
    await expect(page.locator('#journal-text')).toHaveValue(
      'A private note for my next one-on-one',
    );
    await expect(page.locator('#journal-day')).toHaveValue('2026-09-15');
    await expect(page.locator('#journal-shared')).not.toBeChecked();
    await expect(page.locator('#journal-draft-status')).toContainText('Draft recovered');
    const accessibility = await new AxeBuilder({ page }).include('#journal-form').analyze();
    expect(
      accessibility.violations.filter(({ impact }) => ['serious', 'critical'].includes(impact)),
    ).toEqual([]);
    // Hydration can replace the form between Playwright's stability checks.
    await expect(async () => {
      await page.locator('#journal-form').scrollIntoViewIfNeeded();
    }).toPass();
    await page.screenshot({ path: testInfo.outputPath('draft-recovery.png') });
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(async () => {
      await page.locator('#journal-draft-status').scrollIntoViewIfNeeded();
    }).toPass();
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      .toBe(true);
    const sharing = await page.locator('.journal-row .journal-share').boundingBox();
    const date = await page.locator('#journal-day').boundingBox();
    expect(sharing.width).toBeGreaterThan(260);
    expect(date.y).toBeGreaterThanOrEqual(sharing.y + sharing.height);
    await page.screenshot({ path: testInfo.outputPath('draft-recovery-mobile.png') });
    await page.locator('#journal-discard').click();
    await expect(page.locator('#confirmation-cancel')).toBeFocused();
    await page.locator('#confirmation-cancel').click();
    await expect(page.locator('#journal-text')).toHaveValue(
      'A private note for my next one-on-one',
    );
    await page.locator('#journal-discard').click();
    await page.locator('#confirmation-accept').click();
    await expect(page.locator('#journal-text')).toHaveValue('');
    await page.reload();
    await ready(page);
    await expect(page.locator('#journal-text')).toHaveValue('');
    await expect(page.locator('#journal-discard')).toHaveCount(0);
  });
}

test('a lost journal response never silently reposts on reload or on an unapproved retry', async ({
  page,
  request,
}) => {
  const who = await person(request);
  const project = await withDemo(request, who);
  await open(page, who, project, 'memory');
  let writes = 0;
  await page.route('**/work-entries', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    writes += 1;
    const saved = await route.fetch();
    expect(saved.ok()).toBe(true);
    await route.abort('failed');
  });
  await page.locator('#journal-text').fill('Confirmed on the server, response lost on this device');
  await page.locator('#journal-shared').uncheck();
  await page.locator('#journal-form [type="submit"]').click();
  await expect(page.locator('#journal-draft-status')).toContainText(
    'previous save wasn’t confirmed',
  );
  await page.reload();
  await expect(page.locator('#journal-draft-status')).toContainText(
    'previous save wasn’t confirmed',
  );
  await page.locator('#journal-form [type="submit"]').click();
  await expect(page.locator('#confirmation')).toContainText('cannot record the same work twice');
  await page.locator('#confirmation-cancel').click();
  expect(writes).toBe(1);
  await page.locator('#journal-draft-status summary').click();
  await expect(page.locator('#journal-draft-status pre')).toContainText('response lost');
  await page.locator('#journal-discard').click();
  await expect(page.locator('#confirmation')).toContainText('does not undo it');
  await page.locator('#confirmation-accept').click();
  await expect(page.locator('#journal-text')).toHaveValue('');
  const entries = await request.get(`/projects/${project.id}/work-entries`, {
    headers: { Authorization: `Bearer ${who.access_token}` },
  });
  const matched = (await entries.json()).filter((entry) => entry.text.includes('response lost'));
  expect(matched).toHaveLength(1);
  expect(matched[0].shared).toBe(false);
});

test('an AI-status outage settles and explicit retry preserves unsent work', async ({
  page,
  request,
}) => {
  const who = await person(request);
  const project = await withDemo(request, who);
  await open(page, who, project, 'memory');
  await page.locator('#journal-text').fill('Keep this draft during an AI outage');
  let reads = 0;
  await page.route('**/projects/*/ai', async (route) => {
    reads += 1;
    await route.fulfill({ status: 503, json: { detail: 'Temporarily unavailable' } });
  });
  await page.evaluate(async () => {
    const { state } = await import('/static/modules/state.js');
    state.ai = undefined;
    document.dispatchEvent(new Event('aas:synced'));
  });
  await expect(page.locator('#ai-status-retry')).toBeVisible();
  await page.evaluate(() => {
    for (let i = 0; i < 5; i++) document.dispatchEvent(new Event('aas:synced'));
  });
  expect(reads).toBe(1);
  await page.unroute('**/projects/*/ai');
  await page.locator('#ai-status-retry').click();
  await expect(page.locator('#ai-status-retry')).toHaveCount(0);
  await expect(page.locator('#journal-text')).toHaveValue('Keep this draft during an AI outage');
});
