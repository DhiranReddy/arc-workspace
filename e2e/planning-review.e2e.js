import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { open, person } from './helpers.js';

const addDays = (offset) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
const workspace = async (request) => {
  const who = await person(request);
  const headers = { Authorization: `Bearer ${who.access_token}` };
  const created = await request.post('/projects', {
    headers,
    data: { name: 'Deliberate planning', key: `P${Date.now().toString(36)}`, timezone: 'UTC' },
  });
  const project = await created.json();
  const base = `/projects/${project.id}`;
  const profile = await request.patch(`${base}/members/${who.user.id}`, {
    headers,
    data: { skills: 'Payments, receipts' },
  });
  expect(profile.ok()).toBe(true);
  const makeSprint = async (name, offset) => {
    const response = await request.post(`${base}/sprints`, {
      headers,
      data: {
        name,
        start_date: addDays(offset),
        end_date: addDays(offset + 13),
        committed_story_points: 24,
      },
    });
    return response.json();
  };
  const current = await makeSprint('Current focus', 0);
  const next = await makeSprint('Next chapter', 14);
  for (const [title, points] of [
    ['Payment recovery', 3],
    ['Receipt cleanup', 2],
  ]) {
    await request.post(`${base}/issues`, { headers, data: { title, story_points: points } });
  }
  return { who, headers, project, base, current, next };
};

const preview = async (page, context) => {
  await open(page, context.who, context.project, 'plan');
  await expect(page.locator('#planning-sprint')).toBeVisible();
  await page.locator('#planning-sprint').selectOption(context.next.id);
  await page.locator('#planning-backlog').check();
  await page.locator('#make-plan').click();
  await expect(page.locator('.plan-row')).toHaveCount(2);
};

test('rules-only planning leaves unmatched work open until relevant skills are recorded', async ({
  page,
  request,
}) => {
  const context = await workspace(request);
  const cleared = await request.patch(`${context.base}/members/${context.who.user.id}`, {
    headers: context.headers,
    data: { skills: '' },
  });
  expect(cleared.ok()).toBe(true);
  await open(page, context.who, context.project, 'plan');
  await page.locator('#planning-sprint').selectOption(context.next.id);
  await page.locator('#planning-backlog').check();
  await page.locator('#make-plan').click();
  await expect(page.locator('.plan-unplanned')).toContainText(
    'No recorded skills or completed work match',
  );
  await expect(page.locator('.plan-row')).toHaveCount(0);
  await expect(page.locator('#apply-plan')).toHaveCount(0);
  await page.locator('.sidebar [data-view="team"]').click();
  const row = page.locator(`.team-row[data-member="${context.who.user.id}"]`);
  await row.getByText('Hours, skills and GitHub', { exact: true }).click();
  await row.locator('[data-field="skills"]').fill('Payments, receipts');
  const saved = page.waitForResponse(
    (response) =>
      response.request().method() === 'PATCH' &&
      response.url().includes(`/members/${context.who.user.id}`),
  );
  await row.locator('[data-save-member]').click();
  expect((await saved).ok()).toBe(true);
  await page.locator('.sidebar [data-view="plan"]').click();
  await page.locator('#planning-sprint').selectOption(context.next.id);
  await page.locator('#planning-backlog').check();
  await page.locator('#make-plan').click();
  await expect(page.locator('.plan-row')).toHaveCount(2);
  await expect(page.locator('.plan-row').first()).toContainText('Matching recorded skill:');
});

test('stories without an owner match explain the gap and can be opened for review', async ({
  page,
  request,
}) => {
  const context = await workspace(request);
  await page.route(new RegExp(`/sprints/${context.next.id}/plan(?:[?]|$)`), async (route) => {
    const response = await route.fetch();
    const proposal = await response.json();
    proposal.generated_by = 'Synthetic model response';
    proposal.unplanned = proposal.assignments.map((row) => ({
      issue_id: row.issue_id,
      title: row.title,
      story_points: row.story_points,
      expected_version: row.expected_version,
      reason: 'No suitable owner was recommended. Record relevant skills or completed work.',
    }));
    proposal.assignments = [];
    await route.fulfill({ response, json: proposal });
  });
  await open(page, context.who, context.project, 'plan');
  await page.locator('#planning-sprint').selectOption(context.next.id);
  await page.locator('#planning-backlog').check();
  await page.locator('#make-plan').click();
  await expect(page.locator('.plan-unplanned')).toContainText(
    '2 stories need review before planning',
  );
  await expect(page.locator('.plan-unplanned')).toContainText('No suitable owner was recommended');
  await expect(page.locator('#apply-plan')).toHaveCount(0);
  await page.locator('.plan-unplanned [data-open-story]').first().click();
  await expect(page.locator('#issue-drawer')).toBeVisible();
});

test('a delayed preview cannot replace the sprint selected afterwards', async ({
  page,
  request,
}) => {
  const context = await workspace(request);
  let release;
  await page.route(new RegExp(`/sprints/${context.current.id}/plan(?:[?]|$)`), async (route) => {
    const response = await route.fetch();
    await new Promise((resolve) => {
      release = resolve;
    });
    await route.fulfill({ response });
  });
  await open(page, context.who, context.project, 'plan');
  await expect(page.locator('#planning-sprint')).toHaveValue(context.current.id);
  await page.locator('#make-plan').click();
  await expect.poll(() => Boolean(release)).toBe(true);
  await page.locator('#planning-sprint').selectOption(context.next.id);
  await page.locator('#planning-backlog').check();
  await page.locator('#make-plan').click();
  await expect(page.locator('.plan-row')).toHaveCount(2);
  const oldReply = page.waitForResponse((response) =>
    response.url().includes(`/sprints/${context.current.id}/plan`),
  );
  release();
  await (await oldReply).finished();
  await expect(page.locator('#planning-sprint')).toHaveValue(context.next.id);
  await expect(page.locator('.plan-row')).toHaveCount(2);
  const target = await page.evaluate(
    async () => (await import('/static/modules/state.js')).state.plan.sprint_id,
  );
  expect(target).toBe(context.next.id);
});

for (const theme of ['light', 'dark']) {
  test(`${theme}: plan the next sprint, review edited load, and keep the current board unchanged`, async ({
    page,
    request,
  }, testInfo) => {
    const context = await workspace(request);
    await page.addInitScript(
      (value) => localStorage.setItem('aas_theme', JSON.stringify(value)),
      theme,
    );
    await preview(page, context);
    await expect(page.locator('.plan-load')).toContainText('30h of');
    const estimate = page
      .locator('.plan-row', { hasText: 'Payment recovery' })
      .locator('[data-field="points"]');
    await estimate.fill('20');
    await expect(page.locator('.plan-load')).toContainText('132h of');
    await expect(page.locator('#plan-metrics')).toContainText('This draft uses reserved time');
    await expect(page.locator('#apply-plan')).toBeDisabled();
    await page.locator('#plan-overload-override').check();
    await expect(page.locator('#apply-plan')).toBeEnabled();
    // Changing work after acknowledging overload requires reviewing it again.
    await estimate.fill('21');
    await expect(page.locator('#plan-overload-override')).not.toBeChecked();
    await expect(page.locator('#apply-plan')).toBeDisabled();
    await estimate.fill('2');
    await expect(page.locator('.plan-load')).toContainText('24h of');
    await expect(page.locator('#plan-metrics')).toContainText('Buffer remains intact');
    await expect(page.locator('#plan-overload-override')).toHaveCount(0);
    await expect(page.locator('#apply-plan')).toBeEnabled();
    const accessibility = await new AxeBuilder({ page })
      .include('#plan-guard')
      .include('.plan-row')
      .analyze();
    expect(
      accessibility.violations.filter(({ impact }) => ['serious', 'critical'].includes(impact)),
    ).toEqual([]);
    await page.screenshot({ path: testInfo.outputPath('planning-review.png') });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({
      path: testInfo.outputPath('planning-review-mobile.png'),
      fullPage: true,
    });
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(
      false,
    );
    const accepted = page.waitForResponse((response) => response.url().endsWith('/plan/apply'));
    await page.locator('#apply-plan').click();
    expect((await accepted).status()).toBe(200);
    const nextIssues = await request.get(`${context.base}/sprints/${context.next.id}/issues`, {
      headers: context.headers,
    });
    expect((await nextIssues.json()).map((story) => story.story_points).sort()).toEqual([2, 2]);
    const currentIssues = await request.get(
      `${context.base}/sprints/${context.current.id}/issues`,
      { headers: context.headers },
    );
    expect(await currentIssues.json()).toEqual([]);
  });
}

test('leave booked after a preview blocks acceptance and a new preview reflects the lost capacity', async ({
  page,
  request,
}) => {
  const context = await workspace(request);
  await preview(page, context);
  const booked = await request.post(`${context.base}/holidays`, {
    headers: context.headers,
    data: {
      member_id: context.who.user.id,
      start_date: context.next.start_date,
      end_date: context.next.end_date,
    },
  });
  expect(booked.status()).toBe(201);
  const rejected = page.waitForResponse((response) => response.url().endsWith('/plan/apply'));
  await page.locator('#apply-plan').click();
  expect((await rejected).status()).toBe(409);
  await expect(page.locator('.plan-stale')).toContainText('out of date');
  await expect(page.locator('#apply-plan')).toBeDisabled();
  const backlog = await request.get(`${context.base}/backlog`, { headers: context.headers });
  expect(await backlog.json()).toHaveLength(2);
  await page.locator('#make-plan').click();
  await expect(page.locator('.plan-unplanned')).toContainText('2 stories');
  await expect(page.locator('.plan-load')).toContainText('0h of 0h');
  await expect(page.locator('#apply-plan')).toHaveCount(0);
});
