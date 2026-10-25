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
      const ada = await person(request);
      const project = await withDemo(request, ada);
      await open(page, ada, project);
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
