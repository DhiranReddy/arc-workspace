import { expect, test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { open, person, withDemo } from './helpers.js';

const accessible = async (page) => {
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations.filter((v) => ['serious', 'critical'].includes(v.impact))).toEqual([]);
};

for (const colorScheme of ['light', 'dark']) {
  test.describe(`${colorScheme} sign-out confirmation`, () => {
    test.use({ colorScheme, reducedMotion: 'reduce' });
    test('cancel preserves edits; confirmation survives refresh and signs out once', async ({
      page,
      request,
    }, info) => {
      const who = await person(request);
      const project = await withDemo(request, who);
      const calls = [];
      await page.route('**/auth/logout*', async (route) => {
        calls.push(route.request());
        await route.fulfill({ status: 204 });
      });
      await open(page, who, project);
      await page.locator('#side-logout').click();
      const dialog = page.getByRole('alertdialog', { name: 'Sign out of Arc?' });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole('button', { name: 'Stay signed in' })).toBeFocused();
      await page.keyboard.press('Shift+Tab');
      await expect(dialog.getByRole('button', { name: 'Sign out', exact: true })).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(dialog.getByRole('button', { name: 'Stay signed in' })).toBeFocused();
      await accessible(page);
      await page.screenshot({ path: info.outputPath('signout-desktop.png') });
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      await expect(page.locator('#side-logout')).toBeFocused();
      expect(calls).toEqual([]);

      await page.locator('#account').click();
      await page.locator('#modal-form [name="digest"]').selectOption('weekly');
      await page.locator('#logout').click();
      await expect(dialog.locator('#confirmation-details')).toContainText('Unsaved changes');
      await dialog.getByRole('button', { name: 'Stay signed in' }).click();
      await expect(page.locator('#modal-form [name="digest"]')).toHaveValue('weekly');
      await expect(page.locator('#logout')).toBeFocused();
      await page.locator('#logout').click();
      await page.evaluate(() => document.dispatchEvent(new Event('aas:synced')));
      await expect(dialog).toBeVisible();
      await expect(page.locator('.app')).toHaveAttribute('inert', '');
      await expect(dialog.getByRole('button', { name: 'Stay signed in' })).toBeFocused();
      await page.setViewportSize({ width: 390, height: 844 });
      await expect
        .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
        .toBe(true);
      await accessible(page);
      await page.screenshot({ path: info.outputPath('signout-mobile.png') });
      await dialog.getByRole('button', { name: 'Sign out', exact: true }).click();
      await expect(page.getByRole('heading', { name: 'Start with your email.' })).toBeVisible();
      await expect(page.locator('.entry-description')).toHaveText(
        'You’re signed out on this device.',
      );
      expect(calls).toHaveLength(1);
      expect(calls[0].headers().authorization).toBe(`Bearer ${who.access_token}`);
      expect(await page.evaluate(() => localStorage.getItem('aas_token'))).toBeNull();
    });
  });
}

test('command-palette sign-out also requires confirmation', async ({ page, request }) => {
  const who = await person(request);
  const project = await withDemo(request, who);
  await open(page, who, project);
  await page.locator('#open-palette').click();
  await page.locator('#palette-input').fill('sign out');
  await page.locator('[data-command="do:logout-everywhere"]').click();
  const dialog = page.getByRole('alertdialog', { name: 'Sign out everywhere?' });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('every browser and device');
  await dialog.getByRole('button', { name: 'Stay signed in' }).click();
  await expect(page.locator('.app')).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('aas_token'))).toBe(who.access_token);
});

test('failed remote revocation does not retain local private data or pretend every device signed out', async ({
  page,
  request,
}) => {
  const who = await person(request);
  const project = await withDemo(request, who);
  await open(page, who, project);
  await page.route('**/auth/logout*', (route) =>
    route.fulfill({ status: 503, json: { detail: 'Offline' } }),
  );
  await page.locator('#account').click();
  await page.locator('#logout-everywhere').click();
  await page
    .getByRole('alertdialog')
    .getByRole('button', { name: 'Sign out everywhere', exact: true })
    .click();
  await expect(page.locator('#auth-form')).toBeVisible();
  await expect(page.locator('.entry-description')).toContainText(
    'couldn’t confirm sign-out on your other devices',
  );
  expect(await page.evaluate(() => localStorage.getItem('aas_token'))).toBeNull();
});
