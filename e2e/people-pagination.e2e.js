import { expect, test } from '@playwright/test';
import { open, person, teamMember } from './helpers.js';

test('people history reaches older records and retries a failed page without an empty-state claim', async ({
  page,
  request,
}) => {
  const lead = await person(request);
  const member = await teamMember(request);
  const headers = { Authorization: `Bearer ${lead.access_token}` };
  const created = await request.post('/projects', {
    headers,
    data: { name: 'People history', key: `H${Date.now().toString(36)}` },
  });
  expect(created.status()).toBe(201);
  const project = await created.json();
  const base = `/projects/${project.id}`;
  const invited = await request.post(`${base}/invitations`, {
    headers,
    data: { email: member.email },
  });
  expect(invited.status()).toBe(201);
  const joined = await request.post(`/invitations/${(await invited.json()).id}/accept`, {
    headers: { Authorization: `Bearer ${member.access_token}` },
  });
  expect(joined.status()).toBe(200);
  for (let i = 0; i < 12; i++) {
    const saved = await request.post(`${base}/recognitions`, {
      headers,
      data: { member_id: member.user.id, message: `Appreciation item ${i}`, kind: 'craft' },
    });
    expect(saved.status()).toBe(201);
  }
  await open(page, member, await joined.json(), 'team');
  const feed = page.locator('.people-inbox-grid > div').filter({
    has: page.getByRole('heading', { name: 'Recognition', exact: true }),
  });
  await expect(feed.locator('.people-inbox-row')).toHaveCount(10);
  await expect(feed).toContainText('Page 1 · 12 records');

  let fail = true;
  await page.route(`**${base}/recognitions?limit=10&offset=10`, (route) =>
    fail ? route.abort() : route.continue(),
  );
  await feed.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(feed.getByRole('alert')).toContainText('Could not refresh this page');
  await expect(feed).not.toContainText('Meaningful appreciation appears here');
  fail = false;
  await feed.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(feed.locator('.people-inbox-row')).toHaveCount(2);
  await expect(feed).toContainText('Appreciation item 0');
  await expect(feed).toContainText('Page 2 · 12 records');
  await expect(feed.getByRole('button', { name: 'Next', exact: true })).toBeDisabled();
  await feed.getByRole('button', { name: 'Previous', exact: true }).click();
  await expect(feed.locator('.people-inbox-row')).toHaveCount(10);
  await expect(feed).toContainText('Appreciation item 11');
});
