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
  // Commented before the page opens: a comment made while it is open sets off a
  // live re-read whose repaint can land mid-download on a slow runner.
  const sprints = await (await request.get(`/projects/${project.id}/sprints`, { headers })).json();
  const active = sprints.find((sprint) => !sprint.closed_at);
  const stories = await (
    await request.get(`/projects/${project.id}/sprints/${active.id}/issues`, { headers })
  ).json();
  const id = stories[0].id;
  const comment = await request.post(`/projects/${project.id}/issues/${id}/comments`, {
    headers,
    data: { text: `Keep the release notes.\n\n![Release diagram](${saved.url})` },
  });
  expect(comment.status()).toBe(201);
  await open(page, who, project, 'work');
  const card = page.locator(`.issue-card[data-issue="${id}"]`);
  // Fail every read until Retry is pressed: a slow runner can repaint the
  // drawer mid-read, aborting the first request and issuing a second one.
  let failing = true;
  let served = 0;
  await page.route(`**${saved.url}`, async (route) => {
    if (failing) return route.fulfill({ status: 503 });
    served += 1;
    return route.continue();
  });
  await card.click();
  await page.locator('#comment-text').fill('My unsaved follow-up');
  const retry = page.getByRole('button', { name: 'Retry image: Release diagram', exact: true });
  await expect(retry).toBeVisible();
  failing = false;
  await retry.click();
  const rendered = page.locator('img[data-private-attachment]');
  await expect(rendered).toHaveAttribute('data-loaded', 'true');
  await expect
    .poll(() => rendered.evaluate((node) => node.complete && node.naturalWidth > 0))
    .toBe(true);
  await expect(retry).toHaveCount(0);
  await expect(page.locator('#comment-text')).toHaveValue('My unsaved follow-up');
  await expect(page.locator('.discussion')).toContainText('Keep the release notes.');
  expect(served).toBe(1);
});
