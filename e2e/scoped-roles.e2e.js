import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { configureCompanyPolicy, open, person, ready, teamMember } from './helpers.js';
// Keep the multi-user scenarios in one worker, sharing a real employee account.
import './organization-flow.js';
import './business-flow.js';
import './workspace-flow.js';
import './company-flow.js';

for (const theme of ['light', 'dark']) {
  test(`${theme}: scoped roles, private feedback, leave approval and recipient-controlled recognition`, async ({
    page,
    request,
    browser,
  }, info) => {
    const admin = await person(request),
      employee = await teamMember(request);
    const headers = { Authorization: `Bearer ${admin.access_token}` };
    const employeeHeaders = { Authorization: `Bearer ${employee.access_token}` };
    const created = await request.post('/projects', {
      headers,
      data: { name: 'People-first workspace', key: `R${Date.now().toString(36)}` },
    });
    expect(created.status()).toBe(201);
    const project = await created.json(),
      base = `/projects/${project.id}`;
    await configureCompanyPolicy(request, admin, project.organization_id, {
      leave_requests_enabled: true,
      leave_enabled: true,
      annual_leave_days: '24',
    });
    const invitation = await request.post(`${base}/invitations`, {
      headers,
      data: { email: employee.email },
    });
    const accepted = await request.post(`/invitations/${(await invitation.json()).id}/accept`, {
      headers: employeeHeaders,
    });
    expect(accepted.status()).toBe(200);
    const updated = await accepted.json();
    await page.addInitScript(
      (theme) => localStorage.setItem('aas_theme', JSON.stringify(theme)),
      theme,
    );
    await open(page, admin, updated, 'team');
    const access = page.locator(`[data-member-access="${employee.user.id}"]`);
    await access.locator('..').locator('summary').click();
    await access.locator('[name="lead"]').check();
    await page.evaluate(() => document.dispatchEvent(new Event('aas:synced')));
    await expect(access.locator('[name="lead"]')).toBeChecked();
    await expect(access.locator('..')).toHaveAttribute('open', '');
    await access.getByRole('button', { name: 'Save access' }).click();
    await expect
      .poll(
        async () =>
          (await (await request.get('/projects', { headers })).json()).find(
            (item) => item.id === project.id,
          ).lead_ids,
      )
      .toContain(employee.user.id);
    const ownAccess = await request.get(base + '/access', { headers: employeeHeaders });
    expect((await ownAccess.json()).roles).not.toContain('manager');
    const otherReview = await request.get(`${base}/members/${admin.user.id}/review?period=2026`, {
      headers: employeeHeaders,
    });
    expect(otherReview.status()).toBe(403);

    const leave = await request.post(base + '/leave-requests', {
      headers: employeeHeaders,
      data: {
        member_id: employee.user.id,
        start_date: '2026-11-02',
        end_date: '2026-11-03',
        reason: 'Annual leave',
      },
    });
    expect(leave.status()).toBe(201);
    await page.reload();
    await ready(page);
    await page.locator('[data-leave-decision="approve"]').click();
    await page.locator('#confirmation-accept').click();
    await expect
      .poll(
        async () =>
          (
            await (await request.get(base + '/leave-requests', { headers: employeeHeaders })).json()
          )[0].status,
      )
      .toBe('approved');

    await page.locator(`.side-nav [data-memory-tab="reviews"]`).click();
    await page.locator('#review-member').selectOption(employee.user.id);
    await page.locator('#review-period').selectOption('2026');
    await page.locator('#write-review').click();
    await expect(page.locator('#save-review')).toBeVisible();
    await page.locator('#save-review').click();
    await expect(page.locator('#lead-comment')).toBeVisible();
    await page.locator('#lead-comment').fill('You made onboarding easier for the whole team.');
    await page.locator('#save-review-notes').click();
    await expect(page.locator('#publish-feedback')).toBeVisible();
    const reviewsPath = `${base}/members/${employee.user.id}/reviews`;
    const privateReview = (
      await (await request.get(reviewsPath, { headers: employeeHeaders })).json()
    )[0];
    expect(privateReview.lead_comment).toBe('');
    expect(privateReview.manager_draft).toBe('');
    await page.locator('#publish-feedback').click();
    await page.locator('#confirmation-accept').click();
    await expect
      .poll(
        async () =>
          (await (await request.get(reviewsPath, { headers: employeeHeaders })).json())[0]
            .lead_comment,
      )
      .toContain('onboarding easier');
    await page.screenshot({ path: info.outputPath('manager-feedback.png'), fullPage: true });

    await page.locator('.side-nav [data-view="team"]').click();
    await page.locator(`[data-appreciate="${employee.user.id}"]`).click();
    await page.locator('#modal-form [name="message"]').fill('Thoughtful mentoring on the launch.');
    await page.getByRole('button', { name: 'Send appreciation', exact: true }).click();
    await expect(page.locator('#modal-form')).toHaveCount(0);
    const context = await browser.newContext({
      baseURL: new URL(page.url()).origin,
      viewport: { width: 390, height: 844 },
    });
    const employeePage = await context.newPage();
    await employeePage.addInitScript(
      (theme) => localStorage.setItem('aas_theme', JSON.stringify(theme)),
      theme,
    );
    await open(employeePage, employee, updated, 'team');
    await expect(employeePage.locator('.people-inbox')).toContainText('Thoughtful mentoring');
    await employeePage.locator('[data-share-recognition]').click();
    await employeePage.locator('#confirmation-accept').click();
    await expect(employeePage.locator('.people-inbox')).toContainText('Shared with the team');
    expect(
      await employeePage.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    ).toBe(true);
    const { violations } = await new AxeBuilder({ page: employeePage }).analyze();
    expect(violations.filter((item) => ['serious', 'critical'].includes(item.impact))).toEqual([]);
    await employeePage.screenshot({
      path: info.outputPath('member-people-mobile.png'),
      fullPage: true,
    });
    await context.close();
  });
}
