import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { configureCompanyPolicy, open, person, teamMember, ready } from './helpers.js';

for (const theme of ['light', 'dark']) {
  test(`${theme}: organization roles, weekly company time and private reimbursement workflow`, async ({
    page,
    request,
    browser,
  }, info) => {
    // Two people, two browsers and a full approval round trip.
    test.setTimeout(120_000);
    const admin = await person(request),
      employee = await teamMember(request);
    const headers = { Authorization: `Bearer ${admin.access_token}` },
      employeeHeaders = { Authorization: `Bearer ${employee.access_token}` };
    const created = await request.post('/projects', {
      headers,
      data: { name: 'Company operations', key: `B${Date.now().toString(36)}` },
    });
    expect(created.status()).toBe(201);
    const project = await created.json();
    await configureCompanyPolicy(request, admin, project.organization_id, {
      timesheet_enabled: true,
      expense_enabled: true,
      leave_requests_enabled: true,
      leave_enabled: true,
    });
    const invitation = await request.post(`/projects/${project.id}/invitations`, {
      headers,
      data: { email: employee.email },
    });
    expect(invitation.status()).toBe(201);
    const accepted = await request.post(`/invitations/${(await invitation.json()).id}/accept`, {
      headers: employeeHeaders,
    });
    expect(accepted.status()).toBe(200);
    const joined = await accepted.json(),
      base = `/organizations/${project.organization_id}`;
    await page.addInitScript(
      (theme) => localStorage.setItem('aas_theme', JSON.stringify(theme)),
      theme,
    );
    await open(page, admin, project, 'organization');
    await page.locator('#org-person-search').fill('Rowan');
    await page.evaluate(() => document.dispatchEvent(new Event('aas:synced')));
    await expect(page.locator('[data-org-person]:visible')).toHaveCount(1);
    await page.locator(`#org-person-${employee.user.id} > summary`).click();
    await page.locator(`#org-role-${employee.user.id}-${project.id} > summary`).click();
    await page.locator(`#org-manager-${employee.user.id}-${project.id}`).check();
    await page.getByRole('button', { name: 'Save workspace roles', exact: true }).click();
    await page.locator('#confirmation-accept').click();
    await expect
      .poll(
        async () =>
          (await (await request.get('/projects', { headers })).json()).find(
            (row) => row.id === project.id,
          )?.manager_ids,
      )
      .toContain(employee.user.id);

    const date = new Date();
    date.setUTCDate(date.getUTCDate() - 7 - ((date.getUTCDay() + 6) % 7));
    const week = date.toISOString().slice(0, 10);
    const context = await browser.newContext({
      baseURL: new URL(page.url()).origin,
      viewport: { width: 390, height: 844 },
    });
    const employeePage = await context.newPage();
    await employeePage.addInitScript(
      (theme) => localStorage.setItem('aas_theme', JSON.stringify(theme)),
      theme,
    );
    await open(employeePage, employee, joined, 'operations');
    await expect(employeePage.locator('#business-week')).toBeVisible();
    await employeePage.locator('#business-week').fill(week);
    await expect(employeePage.locator('#time-hours-0')).toBeVisible();
    await employeePage.locator('#time-hours-0').fill('8');
    await employeePage.locator('#time-note-0').fill('Client delivery');
    await employeePage.getByRole('button', { name: 'Save week', exact: true }).click();
    const mySheet = async () =>
      (
        await (
          await request.get(base + `/operations?week=${week}`, { headers: employeeHeaders })
        ).json()
      ).sheets[0];
    await expect.poll(async () => (await mySheet())?.entries[0]?.minutes).toBe(480);
    const sheet = await mySheet();
    await employeePage.locator(`#business-reviewer-${sheet.id}`).selectOption(admin.user.id);
    await employeePage.getByRole('button', { name: 'Submit week', exact: true }).click();
    await employeePage.locator('#confirmation-accept').click();
    await expect.poll(async () => (await mySheet()).status).toBe('submitted');
    await expect(employeePage.locator('#business-sheet-form')).toHaveCount(0);

    await employeePage.locator('#expense-title').fill('Client train ticket');
    await employeePage.locator('#expense-date').fill(week);
    await employeePage.locator('#expense-amount').fill('42.10');
    await employeePage.locator('#expense-note').fill('Customer workshop');
    await employeePage.getByRole('button', { name: 'Save expense draft', exact: true }).click();
    const myClaim = async () =>
      (
        await (
          await request.get(base + `/operations?week=${week}`, { headers: employeeHeaders })
        ).json()
      ).expenses[0];
    await expect.poll(async () => (await myClaim())?.title).toBe('Client train ticket');
    await expect(employeePage.locator('#expense-title')).toHaveValue('');
    const claim = await myClaim();
    await employeePage.locator(`[data-receipt-upload="${claim.id}"]`).setInputFiles({
      name: 'receipt.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from('%PDF-1.4\nSynthetic expense receipt'),
    });
    await expect(employeePage.locator(`[data-receipt-download="${claim.id}"]`)).toBeVisible();
    await employeePage.locator(`#business-reviewer-${claim.id}`).selectOption(admin.user.id);
    await employeePage.getByRole('button', { name: 'Submit claim', exact: true }).click();
    await employeePage.locator('#confirmation-accept').click();
    await expect.poll(async () => (await myClaim()).status).toBe('submitted');
    await expect(employeePage.locator('[data-business-review]')).toHaveCount(0);

    await page.getByRole('button', { name: 'Time & expenses', exact: true }).click();
    await page.locator('#business-week').fill(week);
    await expect(page.locator('.business-table-scroll')).toContainText('8h');
    await expect(page.locator(`[data-business-review="${sheet.id}"]`)).toBeVisible();
    await page
      .locator(`[data-business-review="${sheet.id}"]`)
      .getByRole('button', { name: 'Approve', exact: true })
      .click();
    await page.locator('#confirmation-accept').click();
    await expect.poll(async () => (await mySheet()).status).toBe('approved');
    await page
      .locator(`[data-business-review="${claim.id}"]`)
      .getByRole('button', { name: 'Approve', exact: true })
      .click();
    await page.locator('#confirmation-accept').click();
    await expect(page.locator(`[data-business-paid="${claim.id}"]`)).toBeVisible();
    await page.locator(`#business-payment-reference-${claim.id}`).fill('External-transfer-123');
    await page.getByRole('button', { name: 'Record reimbursement', exact: true }).click();
    await page.locator('#confirmation-accept').click();
    await expect.poll(async () => (await myClaim()).status).toBe('paid');
    await employeePage.locator('[data-business-refresh]').click();
    await expect(employeePage.locator('#expense-claims')).toContainText('Reimbursed');
    const receiptDownload = employeePage.waitForEvent('download');
    await employeePage.locator(`[data-receipt-download="${claim.id}"]`).click();
    expect((await receiptDownload).suggestedFilename()).toContain('arc-receipt');
    const csv = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download time CSV', exact: true }).click();
    expect((await csv).suggestedFilename()).toBe(`arc-timesheets-${week}.csv`);
    await ready(page);
    await ready(employeePage);
    for (const target of [page, employeePage]) {
      const audit = await new AxeBuilder({ page: target }).analyze();
      expect(
        audit.violations.filter((item) => ['serious', 'critical'].includes(item.impact)),
      ).toEqual([]);
    }
    expect(
      await employeePage.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    ).toBe(true);
    await page.screenshot({
      path: info.outputPath(`company-operations-${theme}.png`),
      fullPage: true,
    });
    await employeePage.screenshot({
      path: info.outputPath(`employee-operations-${theme}-mobile.png`),
      fullPage: true,
    });
    await context.close();
  });
}
