import { expect, test } from '@playwright/test';
import { person, teamMember, withDemo } from './helpers.js';

test('an invitation survives a network failure and joins once after review', async ({
  page,
  request,
}, info) => {
  const owner = await person(request);
  const invited = await teamMember(request);
  const project = await withDemo(request, owner);
  const response = await request.post(`/projects/${project.id}/invitations`, {
    headers: { Authorization: `Bearer ${owner.access_token}` },
    data: { email: invited.email },
  });
  expect(response.status()).toBe(201);
  const invitation = await response.json();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/login');
  await page.evaluate((who) => {
    localStorage.clear();
    localStorage.setItem('aas_user', JSON.stringify(who.user));
    localStorage.setItem('aas_token', who.access_token);
  }, invited);
  let attempts = 0,
    release;
  await page.route(`**/invitations/${invitation.id}/accept`, async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    attempts += 1;
    if (attempts === 1) return route.abort('failed');
    await new Promise((resolve) => {
      release = resolve;
    });
    await route.continue();
  });
  await page.goto(invitation.acceptance_path);
  await expect(page.getByRole('heading', { name: "You're invited." })).toBeVisible();
  await expect(page.getByText(`Signed in as ${invited.email}.`, { exact: false })).toBeVisible();
  await page.locator('#accept-invite').click();
  await expect(page.locator('#invitation-error')).toContainText('Could not confirm');
  await expect(page.locator('#invitation-error')).toBeFocused();
  await expect(page.locator('#accept-invite')).toBeEnabled();
  await page.screenshot({ path: info.outputPath('invitation-error-mobile.png') });
  await page.locator('#accept-invite').click();
  await expect(page.locator('#accept-invite')).toBeDisabled();
  await expect(page.locator('#accept-invite')).toHaveText('Joining project…');
  await expect.poll(() => attempts).toBe(2);
  release();
  await expect(page).toHaveURL(/\/app(#[a-z-]+)?$/);
  await expect(page.locator('.app')).toBeVisible();
  const projects = await request.get('/projects', {
    headers: { Authorization: `Bearer ${invited.access_token}` },
  });
  expect((await projects.json()).some((item) => item.id === project.id)).toBe(true);
  expect(attempts).toBe(2);
});
