import { expect, test } from '@playwright/test';
import { open, person, withDemo } from './helpers.js';

test('an expired session-list request clears local authentication', async ({ page, request }) => {
  const who = await person(request);
  const project = await withDemo(request, who);
  await open(page, who, project, 'settings');
  await expect(page.locator('#settings-sessions')).toContainText('Current session');
  await page.route('**/auth/me/sessions', (route) =>
    route.fulfill({ status: 401, json: { detail: 'Session expired' } }),
  );
  await page.getByRole('button', { name: 'Refresh sessions' }).click();
  await expect(page.locator('#auth-form')).toBeVisible();
  await expect(page.locator('.entry-description')).toContainText('session has expired');
  expect(await page.evaluate(() => localStorage.getItem('aas_token'))).toBeNull();
});

test('active sessions report load failure, retry successfully, and preserve a stale list on refresh failure', async ({
  page,
  request,
}) => {
  const who = await person(request);
  const project = await withDemo(request, who);
  let failure = true;
  let reads = 0;
  await page.route('**/auth/me/sessions', (route) => {
    reads++;
    return failure
      ? route.fulfill({ status: 503, json: { detail: 'Sessions temporarily unavailable' } })
      : route.continue();
  });
  await open(page, who, project, 'settings');
  const card = page.locator('#settings-sessions');
  await expect(card.getByRole('alert')).toContainText('signed-in devices could not be checked');
  await expect(card).not.toContainText('No active device records');
  await expect(card.getByRole('button', { name: 'Sign out all other devices' })).toBeDisabled();
  const failedReads = reads;
  await page.getByRole('button', { name: 'Retry sessions', exact: true }).focus();
  expect(reads).toBe(failedReads);

  failure = false;
  await card.getByRole('button', { name: 'Retry sessions' }).click();
  await expect(card).toContainText('Current session');
  await expect(card.getByRole('alert')).toHaveCount(0);

  failure = true;
  await card.getByRole('button', { name: 'Refresh sessions' }).click();
  await expect(card.getByRole('alert')).toContainText('Showing the last loaded list');
  await expect(card).toContainText('Current session');
});
