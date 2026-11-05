import { test, expect } from '@playwright/test';
import { open, person, withDemo } from './helpers.js';

test('a pasted image saved before a lost response can be retried and posted once', async ({
  page,
  request,
}) => {
  const who = await person(request);
  const project = await withDemo(request, who);
  await open(page, who, project, 'work');
  const card = page.locator('.issue-card').first();
  const id = await card.getAttribute('data-issue');
  await card.click();
  await page.locator('#comment-text').fill('Keep this unsaved explanation. ');
  const sends = [];
  let saved,
    comments = 0;
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/comments')) comments++;
  });
  await page.route(`**/projects/${project.id}/attachments`, async (route) => {
    sends.push(route.request().postDataBuffer());
    if (sends.length === 1) {
      const response = await route.fetch();
      expect(response.status()).toBe(201);
      saved = await response.json();
      return route.fulfill({ status: 503, json: { detail: 'Simulated response loss after save' } });
    }
    return route.continue();
  });
  await page.locator('#comment-text').evaluate(async (field) => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 4;
    canvas.getContext('2d').fillRect(0, 0, 4, 4);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    const clipboard = new DataTransfer();
    clipboard.items.add(new File([blob], 'screenshot.png', { type: 'image/png' }));
    field.setSelectionRange(field.value.length, field.value.length);
    field.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData: clipboard, bubbles: true, cancelable: true }),
    );
  });
  const retry = page.getByRole('button', { name: 'Retry same image', exact: true });
  await expect(retry).toBeVisible();
  await page.locator('#post-comment').click();
  expect(comments).toBe(0);
  await expect(page.locator('#comment-text')).toHaveValue('Keep this unsaved explanation. ');
  await retry.click();
  await expect(retry).toHaveCount(0);
  await expect(page.locator('#comment-text')).toHaveValue(
    `Keep this unsaved explanation. ![image](${saved.url})`,
  );
  expect(sends).toHaveLength(2);
  expect(sends[0].equals(sends[1])).toBe(true);
  const posted = page.waitForResponse(
    (response) => response.request().method() === 'POST' && response.url().endsWith('/comments'),
  );
  await page.locator('#post-comment').click();
  expect((await posted).status()).toBe(201);
  const response = await request.get(`/projects/${project.id}/issues/${id}/comments`, {
    headers: { Authorization: `Bearer ${who.access_token}` },
  });
  const stored = (await response.json()).filter((comment) => comment.text.includes(saved.url));
  expect(stored).toHaveLength(1);
  expect(comments).toBe(1);
});
