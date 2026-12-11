import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { open, person, ready, withDemo } from './helpers.js';

const storySetup = async (page, request, theme = 'light') => {
  const who = await person(request);
  const project = await withDemo(request, who);
  await page.addInitScript(
    (theme) => localStorage.setItem('aas_theme', JSON.stringify(theme)),
    theme,
  );
  await open(page, who, project, 'work');
  const card = page.locator('.issue-card').first();
  const id = await card.getAttribute('data-issue');
  await card.click();
  await expect(page.locator('#post-comment')).toBeEnabled();
  return { who, project, id };
};
const openStory = async (page, id) => {
  await ready(page);
  await page.locator(`.issue-card[data-issue="${id}"]`).click();
  await expect(page.locator('#post-comment')).toBeEnabled();
};
const accessible = async (page) => {
  const result = await new AxeBuilder({ page }).include('.discussion').analyze();
  expect(
    result.violations.filter(({ impact }) => ['serious', 'critical'].includes(impact)),
  ).toEqual([]);
};

for (const theme of ['light', 'dark']) {
  test(`${theme}: discussion drafts recover on reload and comment deletion asks first`, async ({
    page,
    request,
  }, testInfo) => {
    const { id } = await storySetup(page, request, theme);
    const text = 'A decision in progress — do not post it yet.';
    await page.locator('#comment-text').fill(text);
    await expect(page.locator('#comment-device-status')).toContainText('Draft saved');
    await expect(page.locator('#comment-device-status')).toContainText('expires after 7 days');
    await page.locator('#close-issue').click();
    await openStory(page, id);
    await expect(page.locator('#comment-text')).toHaveValue(text);
    await page.reload();
    await openStory(page, id);
    await expect(page.locator('#comment-text')).toHaveValue(text);
    // Scroll synchronously on the current node: background account refreshes
    // may replace the drawer during Playwright's asynchronous stability check.
    await page
      .locator('.comment-actions')
      .evaluate((node) => node.scrollIntoView({ block: 'nearest' }));
    await accessible(page);
    await page.screenshot({ path: testInfo.outputPath('discussion-desktop.png') });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator('.comment-actions').scrollIntoViewIfNeeded();
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      .toBe(true);
    await page.screenshot({ path: testInfo.outputPath('discussion-mobile.png') });
    await page.locator('#post-comment').click();
    await expect(page.locator('.comment-text').filter({ hasText: text })).toHaveCount(1);
    await expect(page.locator('#comment-text')).toHaveValue('');
    const mine = page.locator('.comment').filter({ hasText: text });
    await mine.locator('[data-delete-comment]').click();
    await expect(page.locator('#confirmation-cancel')).toBeFocused();
    await page.locator('#confirmation-cancel').click();
    await expect(mine).toHaveCount(1);
    await mine.locator('[data-delete-comment]').click();
    await page.locator('#confirmation-accept').click();
    await expect(mine).toHaveCount(0);
    await page.reload();
    await openStory(page, id);
    await expect(page.locator('#comment-text')).toHaveValue('');
  });

  test(`${theme}: an actually saved comment with a lost response is never silently sent twice`, async ({
    page,
    request,
  }, testInfo) => {
    const { who, project, id } = await storySetup(page, request, theme);
    let writes = 0;
    await page.route(/\/comments(\?.*)?$/, async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      writes += 1;
      const saved = await route.fetch();
      expect(saved.ok()).toBe(true);
      await route.abort('failed');
    });
    const text = 'Saved on the server, but this response was lost.';
    await page.locator('#comment-text').fill(text);
    await page.locator('#post-comment').click();
    await expect(page.locator('.comment-pending')).toContainText('wasn’t confirmed');
    await page.reload();
    await openStory(page, id);
    await expect(page.locator('.comment-text').filter({ hasText: text })).toHaveCount(1);
    await expect(page.locator('.comment-pending')).toContainText('wasn’t confirmed');
    expect(writes).toBe(1);
    await page.locator('.comment-pending summary').click();
    await expect(page.locator('.comment-pending pre')).toHaveText(text);
    await page.locator('.comment-actions').scrollIntoViewIfNeeded();
    await accessible(page);
    await page.screenshot({ path: testInfo.outputPath('unconfirmed-comment.png') });
    await page.locator('#post-comment').click();
    await expect(page.locator('#confirmation')).toContainText('cannot create a duplicate comment');
    await page.locator('#confirmation-cancel').click();
    expect(writes).toBe(1);
    await page.locator('#comment-discard').click();
    await expect(page.locator('#confirmation')).toContainText('does not delete');
    await page.locator('#confirmation-accept').click();
    await expect(page.locator('#comment-text')).toHaveValue('');
    await expect(page.locator('.comment-pending')).toHaveCount(0);
    const saved = await request.get(`/projects/${project.id}/issues/${id}/comments`, {
      headers: { Authorization: `Bearer ${who.access_token}` },
    });
    expect((await saved.json()).filter((comment) => comment.text === text)).toHaveLength(1);
  });
}

test('an unavailable discussion can be retried without pretending it is empty or losing a draft', async ({
  page,
  request,
}) => {
  const { id } = await storySetup(page, request);
  await page.locator('#comment-text').fill('Keep these words during the outage');
  await page.locator('#close-issue').click();
  await page.route(/\/comments(\?.*)?$/, (route) =>
    route.fulfill({ status: 503, json: { detail: 'Discussion temporarily unavailable' } }),
  );
  await page.locator(`.issue-card[data-issue="${id}"]`).click();
  await expect(page.locator('.discussion')).toContainText('Discussion temporarily unavailable');
  await expect(page.locator('.discussion')).not.toContainText('Nothing said yet');
  await expect(page.locator('#post-comment')).toBeDisabled();
  await expect(page.locator('#comment-text')).toHaveValue('Keep these words during the outage');
  await page.unroute(/\/comments(\?.*)?$/);
  await page.locator('#discussion-retry').click();
  await expect(page.locator('#post-comment')).toBeEnabled();
  await expect(page.locator('#comment-text')).toHaveValue('Keep these words during the outage');
});
