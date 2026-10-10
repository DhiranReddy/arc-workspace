import { createHmac } from 'node:crypto';
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { open, person } from './helpers.js';

const workspace = async (request) => {
  const who = await person(request);
  const headers = { Authorization: `Bearer ${who.access_token}` };
  const project = await (
    await request.post('/projects', {
      headers,
      data: { name: 'Focused work', key: `F${Date.now().toString(36)}`, timezone: 'UTC' },
    })
  ).json();
  const base = `/projects/${project.id}`;
  const today = new Date().toISOString().slice(0, 10);
  const end = new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10);
  const sprint = await (
    await request.post(`${base}/sprints`, {
      headers,
      data: { name: 'Steady sprint', start_date: today, end_date: end, committed_story_points: 20 },
    })
  ).json();
  const story = await (
    await request.post(`${base}/issues`, {
      headers,
      data: { title: 'Payment recovery', sprint_id: sprint.id, story_points: 3 },
    })
  ).json();
  return { who, headers, project, base, sprint, story };
};

const incomingReport = async (request, context) => {
  const integration = await (
    await request.post(`${context.base}/integrations/github`, { headers: context.headers })
  ).json();
  const data = JSON.stringify({
    action: 'opened',
    issue: {
      id: 991,
      number: 77,
      title: 'Refund fails',
      body: 'Keep the original report context.',
      html_url: 'https://github.com/acme/app/issues/77',
    },
  });
  const signature = `sha256=${createHmac('sha256', integration.secret).update(data).digest('hex')}`;
  const response = await request.post(`/integrations/github/${context.project.id}`, {
    data,
    headers: {
      'Content-Type': 'application/json',
      'X-GitHub-Event': 'issues',
      'X-Hub-Signature-256': signature,
    },
  });
  expect(response.ok()).toBe(true);
  const reports = await (
    await request.get(`${context.base}/triage`, { headers: context.headers })
  ).json();
  expect(reports).toHaveLength(1);
  return reports[0];
};

for (const theme of ['light', 'dark']) {
  test(`${theme}: edit an incoming report and recover acceptance after response loss`, async ({
    page,
    request,
  }, testInfo) => {
    const context = await workspace(request);
    const report = await incomingReport(request, context);
    await page.addInitScript(
      (theme) => localStorage.setItem('aas_theme', JSON.stringify(theme)),
      theme,
    );
    let lost = false;
    const submitted = [];
    await page.route(`**/triage/${report.id}/accept`, async (route) => {
      submitted.push(route.request().postDataJSON());
      const response = await route.fetch();
      expect(response.ok()).toBe(true);
      if (!lost) {
        lost = true;
        await route.abort('failed');
      } else await route.fulfill({ response });
    });
    await open(page, context.who, context.project, 'backlog');
    await page.locator(`[data-triage-accept="${report.id}"]`).click();
    const form = page.locator('#modal-form');
    await form.locator('[name="title"]').fill('Recover partial refunds');
    await form
      .locator('[name="description"]')
      .fill('Keep support informed without duplicate refunds.');
    await form.locator('[name="story_points"]').fill('2');
    await form.locator('[name="issue_type"]').selectOption('bug');
    await form.locator('[name="acceptance"]').fill('Retry once\nPreserve the audit trail');
    await expect(page.locator('#modal .modal')).toHaveCSS('opacity', '1');
    const accessibility = await new AxeBuilder({ page }).include('#modal').analyze();
    expect(
      accessibility.violations.filter(({ impact }) => ['serious', 'critical'].includes(impact)),
    ).toEqual([]);
    await page.screenshot({ path: testInfo.outputPath('triage-review.png') });
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(
      false,
    );
    await page.screenshot({ path: testInfo.outputPath('triage-review-mobile.png') });
    await form.locator('[type="submit"]').click();
    await expect(page.locator('#modal-error')).toContainText('Retry this exact review');
    await expect(form.locator('[name="title"]')).toHaveValue('Recover partial refunds');
    await expect(form.locator('[name="title"]')).toBeDisabled();
    await page.reload();
    await expect(page.locator(`[data-triage-accept="${report.id}"]`)).toHaveCount(0);
    await page.locator(`[data-resume-review="${report.id}"]`).click();
    await expect(page.locator('#modal')).toContainText('Recover partial refunds');
    await expect(page.locator('#modal')).toContainText('Preserve the audit trail');
    await expect(page.locator('#modal .modal')).toHaveCSS('opacity', '1');
    expect(submitted).toHaveLength(1);
    const recoveredAccessibility = await new AxeBuilder({ page }).include('#modal').analyze();
    expect(
      recoveredAccessibility.violations.filter(({ impact }) =>
        ['serious', 'critical'].includes(impact),
      ),
    ).toEqual([]);
    await page.screenshot({ path: testInfo.outputPath('triage-recovered-mobile.png') });
    await form.locator('[type="submit"]').click();
    await expect(page.locator('#modal')).toHaveCount(0);
    expect(submitted).toHaveLength(2);
    expect(submitted[1]).toEqual(submitted[0]);
    const stories = await (
      await request.get(`${context.base}/backlog`, { headers: context.headers })
    ).json();
    expect(stories).toHaveLength(1);
    expect(stories[0]).toMatchObject({
      title: 'Recover partial refunds',
      story_points: 2,
      issue_type: 'bug',
    });
    expect(stories[0].description).toContain('https://github.com/acme/app/issues/77');
    expect(stories[0].checklist.map((item) => item.text)).toEqual([
      'Retry once',
      'Preserve the audit trail',
    ]);
  });
}

test('timer stop survives a lost response and reload without reviving an old run', async ({
  page,
  request,
}) => {
  const context = await workspace(request);
  await open(page, context.who, context.project, 'overview');
  await page.locator('#timer-start').click();
  await expect(page.locator('#timer-stop')).toBeVisible();
  let lost = false;
  const submitted = [];
  await page.route(`**/projects/${context.project.id}/timer/stop`, async (route) => {
    submitted.push(route.request().postDataJSON());
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    if (!lost) {
      lost = true;
      await route.abort('failed');
    } else await route.fulfill({ response });
  });
  await page.locator('#timer-stop').click();
  await expect(page.locator('#timer-retry')).toBeEnabled();
  await page.reload();
  await expect(page.locator('#timer-retry')).toBeVisible();
  await expect(page.locator('#timer-start')).toBeDisabled();
  await page.locator('#timer-retry').click();
  await expect(page.locator('#timer-retry')).toHaveCount(0);
  await expect(page.locator('#timer-start')).toBeEnabled();
  expect(submitted).toHaveLength(2);
  expect(submitted[1]).toEqual(submitted[0]);
  expect(
    await (await request.get(`${context.base}/timer`, { headers: context.headers })).json(),
  ).toBeNull();
});

test('a stale timer action refreshes the latest run version before retrying', async ({
  page,
  request,
}) => {
  const context = await workspace(request);
  await open(page, context.who, context.project, 'overview');
  await page.locator('#timer-start').click();
  await expect(page.locator('#timer-stop')).toBeVisible();
  // Hold the automatic refresh so this window deliberately keeps the old version.
  const old = await (
    await request.get(`${context.base}/timer`, { headers: context.headers })
  ).json();
  let attempted = false;
  await page.route(`**/projects/${context.project.id}/timer`, (route) =>
    attempted ? route.continue() : route.fulfill({ json: old }),
  );
  await page.route(`**/projects/${context.project.id}/timer/stop`, (route) => {
    attempted = true;
    return route.continue();
  });
  await request.post(`${context.base}/timer/pause`, { headers: context.headers });
  const rejected = page.waitForResponse((response) => response.url().endsWith('/timer/stop'));
  await page.locator('#timer-stop').click();
  expect((await rejected).status()).toBe(409);
  await expect(page.locator('#timer-toggle')).toHaveAttribute('aria-label', 'Resume');
  await expect(page.locator('#timer-stop')).toBeEnabled();
  await page.locator('#timer-stop').click();
  await expect(page.locator('#timer-start')).toBeVisible();
});
