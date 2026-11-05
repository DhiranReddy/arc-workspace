import { test, expect } from '@playwright/test';
import { open, person, withDemo } from './helpers.js';

test('a photo save can recover after failure without losing the title draft', async ({
  page,
  request,
}) => {
  const who = await person(request);
  const project = await withDemo(request, who);
  await open(page, who, project, 'settings');
  await page.locator('#title-text').fill('My unsaved title');
  let saves = 0;
  await page.route(`**/projects/${project.id}/members/${who.user.id}`, async (route) => {
    if (route.request().method() !== 'PATCH') return route.continue();
    saves += 1;
    if (saves === 1)
      return route.fulfill({
        status: 503,
        json: { detail: 'Photo service unavailable. Refresh before retrying.' },
      });
    return route.continue();
  });
  await page.locator('#avatar-file').setInputFiles({
    name: 'broken.png',
    mimeType: 'image/png',
    buffer: Buffer.from('Unreadable photo'),
  });
  await expect(page.locator('#profile-save-status')).toContainText('could not be read');
  expect(saves).toBe(0);
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 4;
    const context = canvas.getContext('2d');
    context.fillStyle = '#136a47';
    context.fillRect(0, 0, 4, 4);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  const photo = {
    name: 'photo.png',
    mimeType: 'image/png',
    buffer: Buffer.from(png, 'base64'),
  };
  await page.locator('#avatar-file').setInputFiles(photo);
  await expect(page.locator('#profile-save-status')).toContainText('Photo service unavailable');
  await expect(page.locator('#title-text')).toHaveValue('My unsaved title');
  await expect(page.locator('#avatar-file')).toBeEnabled();
  await page.locator('#avatar-file').setInputFiles(photo);
  await expect(page.locator('#avatar-remove')).toBeVisible();
  await expect(page.locator('#profile-save-status')).toBeEmpty();
  await expect(page.locator('#title-text')).toHaveValue('My unsaved title');
  expect(saves).toBe(2);
  const response = await request.get(`/projects/${project.id}/members`, {
    headers: { Authorization: `Bearer ${who.access_token}` },
  });
  const member = (await response.json()).find((member) => member.id === who.user.id);
  expect(member.avatar).toMatch(/^data:image\/(webp|jpeg);base64,/);
  expect(member.title).not.toBe('My unsaved title');
});
