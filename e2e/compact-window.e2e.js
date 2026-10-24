import { test as base, expect, chromium, webkit } from '@playwright/test';
import { open, person, withDemo } from './helpers.js';

const withinWindow = async (locator) =>
  locator.evaluate((element) => {
    const box = element.getBoundingClientRect();
    return (
      box.left >= -1 &&
      box.top >= -1 &&
      box.right <= innerWidth + 1 &&
      box.bottom <= innerHeight + 1
    );
  });

const unobstructed = async (locator) =>
  locator.evaluate((element) => {
    const box = element.getBoundingClientRect();
    return element.contains(
      document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2),
    );
  });

for (const browserName of ['chromium', 'webkit']) {
  const test = base.extend({
    page: async ({ baseURL }, use) => {
      const browser = await { chromium, webkit }[browserName].launch();
      const page = await browser.newPage({ baseURL });
      try {
        await use(page);
      } finally {
        await browser.close();
      }
    },
  });
  for (const theme of ['light', 'dark']) {
    test(`${browserName} ${theme}: compact panels remain reachable and resize safely`, async ({
      page,
      request,
    }, info) => {
      const who = await person(request),
        project = await withDemo(request, who);
      await page.addInitScript(
        (value) => localStorage.setItem('aas_theme', JSON.stringify(value)),
        theme,
      );
      await page.setViewportSize({ width: 390, height: 600 });
      await open(page, who, project);

      await page.locator('#inbox').click();
      await expect(page.locator('.inbox-panel')).toBeVisible();
      await expect.poll(() => withinWindow(page.locator('.inbox-panel'))).toBe(true);
      await page.screenshot({ path: info.outputPath('compact-notifications.png') });
      await page.keyboard.press('Escape');
      await expect(page.locator('.inbox-panel')).toHaveCount(0);
      await expect(page.locator('#inbox')).toBeFocused();

      await page.locator('#ask-open').click();
      await page.locator('#ask-text').fill('Keep this question while I resize');
      for (const size of [
        { width: 390, height: 600 },
        { width: 844, height: 390 },
        { width: 1024, height: 600 },
      ]) {
        await page.setViewportSize(size);
        await expect.poll(() => withinWindow(page.locator('.ask-form'))).toBe(true);
        await expect.poll(() => unobstructed(page.locator('#ask-text'))).toBe(true);
        await expect(page.locator('#ask-text')).toHaveValue('Keep this question while I resize');
        if (size.height === 390)
          await page.screenshot({ path: info.outputPath('landscape-assistant.png') });
      }
      await page.locator('#inbox').click();
      await expect(page.locator('.assistant')).toHaveCount(0);
      await expect(page.locator('.inbox-panel')).toBeVisible();
      await page.keyboard.press('Escape');
      await page.locator('#ask-open').click();
      await expect(page.locator('#ask-text')).toHaveValue('Keep this question while I resize');
      await page.locator('#ask-close').click();
      await expect(page.locator('#ask-open')).toBeFocused();

      await page.setViewportSize({ width: 844, height: 390 });
      await page.locator('.mobile-more > summary').click();
      await expect(page.locator('.mobile-more')).toHaveAttribute('open', '');
      const last = page.locator('#mobile-project-switch');
      await last.focus();
      await page.evaluate(() => document.dispatchEvent(new Event('aas:synced')));
      await expect(page.locator('.mobile-more')).toHaveAttribute('open', '');
      await expect(last).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(page.locator('.mobile-more > summary')).toBeFocused();
      await page.keyboard.press('Shift+Tab');
      await expect(last).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(page.locator('.mobile-more')).not.toHaveAttribute('open');
      await expect(page.locator('.mobile-more > summary')).toBeFocused();
      await page.locator('.mobile-more > summary').click();
      await page.setViewportSize({ width: 1100, height: 600 });
      await expect(page.locator('.mobile-more')).not.toHaveAttribute('open');
      await expect(page.locator('body')).not.toHaveCSS('overflow', 'hidden');
      await page.setViewportSize({ width: 390, height: 600 });
      await page.locator('.mobile-more > summary').click();
      await page.mouse.click(10, 80);
      await expect(page.locator('.mobile-more')).not.toHaveAttribute('open');

      await page.locator('#open-palette').click();
      await page.setViewportSize({ width: 844, height: 390 });
      await expect.poll(() => withinWindow(page.locator('.palette'))).toBe(true);
      await expect(page.locator('#palette-input')).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(page.locator('.palette')).toHaveCount(0);

      await page.locator('#account').click();
      await expect(page.locator('.account-modal')).toBeVisible();
      await page.setViewportSize({ width: 844, height: 390 });
      await expect.poll(() => withinWindow(page.locator('.account-modal'))).toBe(true);
      await page.locator('#logout').click();
      await expect.poll(() => withinWindow(page.locator('.confirmation-card'))).toBe(true);
      await page.locator('#confirmation-cancel').scrollIntoViewIfNeeded();
      await expect.poll(() => unobstructed(page.locator('#confirmation-cancel'))).toBe(true);
      await page.locator('#confirmation-cancel').click();
      await expect(page.locator('.app')).toBeVisible();
      const close = page.locator('#close-modal');
      await close.scrollIntoViewIfNeeded();
      await expect.poll(() => unobstructed(close)).toBe(true);
      await page.screenshot({ path: info.outputPath('compact-account.png') });
      await close.click();
      await page.setViewportSize({ width: 1100, height: 480 });
      const team = page.locator('.sidebar [data-view="team"]');
      await team.scrollIntoViewIfNeeded();
      await team.click();
      await expect(page.locator('.sidebar [data-view="team"]')).toHaveAttribute(
        'aria-current',
        'page',
      );
      await expect.poll(() => unobstructed(page.locator('.sidebar [data-view="team"]'))).toBe(true);
      await page.evaluate(() => document.dispatchEvent(new Event('aas:synced')));
      await expect.poll(() => unobstructed(page.locator('.sidebar [data-view="team"]'))).toBe(true);
    });
  }
}
