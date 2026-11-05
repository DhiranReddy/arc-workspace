import { test, expect } from '@playwright/test';
import { open, person, withDemo } from './helpers.js';

test('private image retry recovers without disturbing an unsaved comment', async ({
  page,
  request,
}) => {
  const who = await person(request);
  const project = await withDemo(request, who);
  const headers = { Authorization: `Bearer ${who.access_token}` };
  const image = await request.post(`/projects/${project.id}/attachments`, {
    headers: { ...headers, 'Content-Type': 'image/png' },
    data: Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAEUlEQVR4nGP8z4AATEhsPBwAM9EBBzDn4UwAAAAASUVORK5CYII=',
      'base64',
    ),
  });
  expect(image.status()).toBe(201);
  const saved = await image.json();
  await open(page, who, project, 'work');
  const card = page.locator('.issue-card').first();
  const id = await card.getAttribute('data-issue');
  const comment = await request.post(`/projects/${project.id}/issues/${id}/comments`, {
    headers,
    data: { text: `Keep the release notes.\n\n![Release diagram](${saved.url})` },
  });
  expect(comment.status()).toBe(201);
  let attempts = 0;
  await page.route(`**${saved.url}`, async (route) => {
    attempts += 1;
    if (attempts === 1) return route.fulfill({ status: 503 });
    return route.continue();
  });
  await card.click();
  await page.locator('#comment-text').fill('My unsaved follow-up');
  const retry = page.getByRole('button', { name: 'Retry image: Release diagram', exact: true });
  await expect(retry).toBeVisible();
  await retry.click();
  const rendered = page.locator('img[data-private-attachment]');
  await expect(rendered).toHaveAttribute('data-loaded', 'true');
  await expect
    .poll(() => rendered.evaluate((node) => node.complete && node.naturalWidth > 0))
    .toBe(true);
  await expect(retry).toHaveCount(0);
  await expect(page.locator('#comment-text')).toHaveValue('My unsaved follow-up');
  await expect(page.locator('.discussion')).toContainText('Keep the release notes.');
  expect(attempts).toBe(2);
});
