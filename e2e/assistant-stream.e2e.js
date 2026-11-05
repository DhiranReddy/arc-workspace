import { test, expect } from '@playwright/test';
import { open, person, withDemo } from './helpers.js';

test('a real streamed answer settles with rules and a usable question form', async ({
  page,
  request,
}) => {
  const who = await person(request);
  const project = await withDemo(request, who);
  await open(page, who, project);
  await page.locator('#ask-open').click();
  await page.locator('#ask-text').fill('Who has room this sprint?');
  const response = page.waitForResponse((response) => response.url().endsWith('/assistant/stream'));
  await page.locator('#ask-form [type="submit"]').click();
  expect((await response).ok()).toBe(true);
  await expect(page.locator('.ask-turn:not(.mine) .ask-by')).toHaveText('From your data');
  await expect(page.locator('#ask-stop')).toHaveCount(0);
  await expect(page.locator('#ask-text')).toBeFocused();
  await expect(page.locator('.ask-turn:not(.mine)')).not.toHaveClass(/thinking/);
});

test('Stop and close cancel stalled requests and allow another question', async ({
  page,
  request,
}) => {
  const who = await person(request);
  const project = await withDemo(request, who);
  await page.setViewportSize({ width: 390, height: 600 });
  await open(page, who, project);
  let pending;
  await page.route('**/assistant/stream', (route) => {
    pending = route;
  });
  await page.locator('#ask-open').click();
  await page.locator('#ask-text').fill('Prepare a change');
  await page.locator('#ask-form [type="submit"]').click();
  await expect.poll(() => Boolean(pending)).toBe(true);
  await expect(page.locator('#ask-stop')).toBeInViewport();
  await page.locator('#ask-stop').click();
  await expect(page.locator('.ask-turn:not(.mine)')).toContainText('Generation stopped');
  await expect(page.locator('[data-review-proposal]')).toHaveCount(0);
  await pending.abort().catch(() => {});

  pending = null;
  await page.locator('#ask-text').fill('Try once more');
  await page.locator('#ask-form [type="submit"]').click();
  await expect.poll(() => Boolean(pending)).toBe(true);
  await page.locator('#ask-close').click();
  await expect(page.locator('#assistant')).toHaveCount(0);
  await expect(page.locator('#ask-open')).toBeFocused();
  await pending.abort().catch(() => {});
  await page.unroute('**/assistant/stream');

  await page.locator('#ask-open').click();
  await expect(page.locator('#ask-form [type="submit"]')).toBeVisible();
  await page.locator('#ask-text').fill('What is happening this sprint?');
  await page.locator('#ask-form [type="submit"]').click();
  await expect(page.locator('.ask-turn:not(.mine) .ask-by').last()).toHaveText('From your data');
});
