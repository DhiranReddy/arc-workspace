import { expect, test } from '@playwright/test';
import { open, person } from './helpers.js';

test('large-workspace first render and backlog interaction stay within mobile budgets', async ({
  page,
  request,
}) => {
  test.setTimeout(60_000);
  const who = await person(request);
  const headers = { Authorization: `Bearer ${who.access_token}` };
  const created = await request.post('/projects', {
    headers,
    data: {
      name: 'Performance workspace',
      key: `P${Date.now().toString(36).slice(-5)}`,
      timezone: 'UTC',
    },
  });
  expect(created.status()).toBe(201);
  const project = await created.json();
  const rows = Array.from(
    { length: 500 },
    (_, index) =>
      `"Scale story ${index + 1}","Bounded browser workload",Story,3,Backlog,,performance`,
  );
  const imported = await request.post(`/projects/${project.id}/import`, {
    headers,
    data: {
      dry_run: false,
      csv: `Summary,Description,Issue Type,Story Points,Status,Assignee,Labels\n${rows.join('\n')}`,
    },
  });
  expect(imported.status()).toBe(200);
  expect((await imported.json()).imported).toBe(500);

  await page.setViewportSize({ width: 390, height: 844 });
  const session = await page.context().newCDPSession(page);
  await session.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  const assetBodies = [];
  page.on('response', (response) => {
    if (/\/static\/.*\.(?:js|css)(?:\?|$)/.test(response.url())) {
      assetBodies.push(
        response
          .body()
          .then((body) => body.byteLength)
          .catch(() => 0),
      );
    }
  });
  try {
    await open(page, who, project);
    const metrics = await page.evaluate(() => {
      const navigation = performance.getEntriesByType('navigation')[0];
      const firstPaint = performance.getEntriesByName('first-contentful-paint')[0];
      return {
        domContentLoaded: navigation?.domContentLoadedEventEnd || 0,
        firstContentfulPaint: firstPaint?.startTime || 0,
      };
    });
    metrics.assetBytes = (await Promise.all(assetBodies)).reduce((sum, bytes) => sum + bytes, 0);
    expect(metrics.domContentLoaded).toBeGreaterThan(0);
    expect(metrics.firstContentfulPaint).toBeLessThan(8_000);
    expect(metrics.assetBytes).toBeGreaterThan(0);
    expect(metrics.assetBytes).toBeLessThan(2_500_000);

    const started = await page.evaluate(() => performance.now());
    await page
      .getByRole('navigation', { name: 'Primary navigation' })
      .getByRole('button', { name: 'Backlog' })
      .click();
    await expect(page.locator('.backlog-table')).toBeVisible();
    await expect(page.locator('.backlog-foot')).toContainText('500');
    const interactionMs = await page.evaluate((at) => performance.now() - at, started);
    expect(interactionMs).toBeLessThan(2_500);
    await expect(page.locator('.backlog-row')).toHaveCount(5);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
    expect(overflow).toBe(false);
    console.log(JSON.stringify({ ...metrics, interactionMs, stories: 500, cpuThrottle: 4 }));
  } finally {
    await session.detach().catch(() => {});
  }
});
