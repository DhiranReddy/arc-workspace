import { test, expect } from '@playwright/test';
import { open, person, withDemo } from './helpers.js';

for (const theme of ['light', 'dark']) {
  test(`${theme}: studio brief connects to your work and reflows on mobile`, async ({
    page,
    request,
  }, testInfo) => {
    const who = await person(request);
    const project = await withDemo(request, who);
    await page.addInitScript(
      (theme) => localStorage.setItem('aas_theme', JSON.stringify(theme)),
      theme,
    );
    await open(page, who, project);
    await expect(page.locator('.sprint-focus')).toBeVisible();
    await expect(page.locator('.focus-date')).toContainText('Workspace brief');
    await expect(page.locator('.focus-next-story')).toContainText('Receipt emails');
    await page.screenshot({ path: testInfo.outputPath('overview-desktop.png'), fullPage: true });
    await page.locator('[data-focus-story]').click();
    await expect(page.locator('#issue-title')).toHaveValue('Receipt emails');
    await expect(page.locator('#close-issue')).toBeFocused();
    await page.locator('#close-issue').click();
    await page.locator('#board-lens-me').click();
    await expect(page.locator('#board-lens-me')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.issue-card')).toHaveCount(1);
    await expect(page.locator('.issue-card')).toContainText('Receipt emails');
    await expect(page.locator('#board-lens-me')).toBeFocused();
    await page.screenshot({ path: testInfo.outputPath('board-desktop.png'), fullPage: true });
    await page.locator('[data-clear-filters]').click();
    await expect(page.locator('#board-lens-all')).toBeFocused();
    await expect(page.locator('.issue-card')).toHaveCount(6);
    await page.setViewportSize({ width: 390, height: 844 });
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      .toBe(true);
    await page.screenshot({ path: testInfo.outputPath('board-mobile.png'), fullPage: true });
    await page.locator('.mobile-tabbar > [data-view="overview"]').click();
    await expect(page.locator('.sprint-focus')).toBeVisible();
    await expect
      .poll(() =>
        page
          .locator('.sprint-focus')
          .evaluate((element) => element.scrollWidth <= element.clientWidth),
      )
      .toBe(true);
    await page.screenshot({ path: testInfo.outputPath('overview-mobile.png'), fullPage: true });
  });
}
