/**
 * Every main view, checked by axe in light and dark. A serious or critical
 * problem -- text too faint to read, a control with no name, a field nobody
 * can tell the purpose of -- fails the build.
 */
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { open, person, withDemo } from './helpers.js';

const VIEWS = [
  'overview',
  'work',
  'standup',
  'backlog',
  'plan',
  'memory',
  'reviews',
  'knowledge',
  'analytics',
  'sprints',
  'calendar',
  'team',
  'settings',
];

// The journal, reviews and team memory are one view, reached from the sidebar by tab.
const link = (view) =>
  ['reviews', 'knowledge'].includes(view)
    ? `.sidebar [data-memory-tab="${view}"]`
    : `[data-view="${view}"]`;

const problems = async (page) => {
  const { violations } = await new AxeBuilder({ page }).analyze();
  return violations
    .filter((found) => ['serious', 'critical'].includes(found.impact))
    .map(
      (found) =>
        `${found.id}: ${found.help} -- ${found.nodes
          .map((node) => node.target.join(' '))
          .slice(0, 4)
          .join(' | ')}`,
    );
};

test('project picker, command palette and mobile movement retain keyboard focus', async ({
  page,
  request,
}, info) => {
  const who = await person(request);
  const project = await withDemo(request, who);
  await open(page, who, project, 'work');
  const switcher = page.locator('#project-switch');
  await switcher.click();
  const picker = page.getByRole('dialog', { name: 'Switch workspace' });
  await expect(picker).toBeVisible();
  await expect(picker.locator('.selected')).toBeFocused();
  await picker.getByRole('button', { name: '+ New workspace', exact: true }).focus();
  await page.keyboard.press('Tab');
  await expect(picker.locator('.project-option').first()).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(switcher).toBeFocused();
  await page.locator('#open-palette').click();
  const palette = page.getByRole('dialog', { name: 'Command palette', exact: true });
  await expect(page.locator('#palette-input')).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(palette.locator('button').last()).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator('#open-palette')).toBeFocused();
  await page.setViewportSize({ width: 390, height: 700 });
  const move = page.locator('[data-move-story]').first();
  await move.focus();
  await page.keyboard.press('Enter');
  const sheet = page
    .getByRole('dialog', { name: /./ })
    .filter({ has: page.locator('#move-sheet-title') });
  await expect(sheet).toBeVisible();
  await expect(sheet.locator('[data-move-target]:not([disabled])').first()).toBeFocused();
  await sheet.locator('[data-move-target]:not([disabled])').last().focus();
  await page.keyboard.press('Tab');
  await expect(sheet.locator('#close-move-sheet')).toBeFocused();
  expect(await problems(page)).toEqual([]);
  await page.screenshot({ path: info.outputPath('mobile-move-dialog.png') });
  await page.keyboard.press('Escape');
  await expect(move).toBeFocused();
  await page.locator('.issue-title-open').first().focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#issue-drawer')).toBeVisible();
});

for (const scheme of ['light', 'dark']) {
  test.describe(`${scheme} mode`, () => {
    // Colours as they settle, not halfway through a panel sliding in.
    test.use({ colorScheme: scheme, reducedMotion: 'reduce' });

    test('sign in and sign up', async ({ page }) => {
      await page.goto('/login');
      await expect(page.locator('#auth-form')).toBeVisible();
      expect(await problems(page)).toEqual([]);
      await page.getByRole('button', { name: 'Create an account' }).click();
      expect(await problems(page)).toEqual([]);
    });

    test('every view of the workspace', async ({ page, request }) => {
      // An axe scan of every page: about 20s locally, longer on a shared runner.
      test.setTimeout(120_000);
      const ada = await person(request);
      const project = await withDemo(request, ada);
      await open(page, ada, project);
      await page.keyboard.press('Tab');
      await expect(page.getByRole('link', { name: 'Skip to workspace' })).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(page.locator('#workspace-content')).toBeFocused();
      const found = {};
      for (const view of VIEWS) {
        await page.locator(link(view)).first().click();
        await page.waitForTimeout(250);
        const here = await problems(page);
        if (here.length) found[view] = here;
      }
      expect(found).toEqual({});
    });

    test('a story’s panel, the new-story sheet and the assistant', async ({ page, request }) => {
      const ada = await person(request);
      const project = await withDemo(request, ada);
      await open(page, ada, project, 'work');
      await page.locator('.issue-card').first().click();
      await expect(page.locator('#issue-drawer')).toBeVisible();
      expect(await problems(page)).toEqual([]);
      await page.locator('#close-issue').click();
      await page.locator('#new-issue').click();
      await expect(page.locator('.sheet .modal')).toBeVisible();
      expect(await problems(page)).toEqual([]);
      await page.locator('#close-sheet').click();
      await page.locator('#ask-open').click();
      await expect(page.locator('#assistant')).toBeVisible();
      expect(await problems(page)).toEqual([]);
    });
  });
}
