import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { open, person, teamMember } from './helpers.js';

for (const theme of ['light', 'dark']) {
  test(`${theme}: company policies, invitations, finance, leave and safe offboarding`, async ({
    page,
    request,
    browser,
  }, info) => {
    test.setTimeout(60_000);
    const admin = await person(request),
      employee = await teamMember(request);
    const headers = { Authorization: `Bearer ${admin.access_token}` },
      employeeHeaders = { Authorization: `Bearer ${employee.access_token}` };
    const created = await request.post('/projects', {
      headers,
      data: { name: 'Company hub pilot', key: `C${Date.now().toString(36)}` },
    });
    expect(created.status()).toBe(201);
    const project = await created.json(),
      base = `/organizations/${project.organization_id}`;
    await page.addInitScript(
      (theme) => localStorage.setItem('aas_theme', JSON.stringify(theme)),
      theme,
    );
    await open(page, admin, project, 'company');
    await expect(page.locator('#company-invite')).toBeVisible();
    await page.locator('#company-invite [name="email"]').fill(employee.email);
    await page.locator('#company-invite [type="submit"]').click();
    await page.locator('#confirmation-accept').click();
    await expect
      .poll(
        async () =>
          (await (await request.get('/company-invitations', { headers: employeeHeaders })).json())
            .length,
      )
      .toBeGreaterThan(0);
    const context = await browser.newContext({
        baseURL: new URL(page.url()).origin,
        viewport: { width: 390, height: 844 },
      }),
      memberPage = await context.newPage();
    await memberPage.addInitScript(
      (theme) => localStorage.setItem('aas_theme', JSON.stringify(theme)),
      theme,
    );
    await open(memberPage, employee, null, 'company');
    await memberPage.locator('[data-company-accept]').first().click();
    await expect
      .poll(
        async () =>
          (await (await request.get(base, { headers: employeeHeaders })).json()).member_ids,
      )
      .toContain(employee.user.id);
    await expect(memberPage.locator('#company-onboarding')).toBeVisible();
    expect(
      (await (await request.get('/projects', { headers: employeeHeaders })).json()).some(
        (p) => p.id === project.id,
      ),
    ).toBe(false);
    const workspaceInvite = await request.post(`/projects/${project.id}/invitations`, {
      headers,
      data: { email: employee.email },
    });
    expect(workspaceInvite.status()).toBe(201);
    const joined = await request.post(`/invitations/${(await workspaceInvite.json()).id}/accept`, {
      headers: employeeHeaders,
    });
    expect(joined.status()).toBe(200);
    await page.locator('[data-company-refresh]').first().click();
    await page.locator('#company-policies > summary').click();
    await page.locator('#company-policy-form [name="timesheet_enabled"]').check();
    await page.locator('#company-policy-form [name="leave_requests_enabled"]').check();
    await page.locator('#company-policy-form [name="leave_enabled"]').check();
    await page.locator('#company-policy-form [name="annual_leave_days"]').fill('24');
    await page.locator('#company-policy-form [name="expense_enabled"]').check();
    await page.locator('#company-cost-centres').fill('Engineering');
    await page.locator('#company-policy-form [name="cost_centre_required"]').check();
    await page.locator('#company-policy-form [name="limit-amount-0"]').fill('200');
    await page.locator('#company-policy-form [type="submit"]').click();
    await page.locator('#confirmation-accept').click();
    await expect
      .poll(
        async () =>
          (await (await request.get(base + '/company', { headers })).json()).policy
            .annual_leave_days,
      )
      .toBe('24');
    await page.locator(`#company-person-${employee.user.id} > summary`).click();
    await page.locator(`[data-company-finance="${employee.user.id}"]`).check();
    await page.locator('#confirmation-accept').click();
    await expect
      .poll(
        async () =>
          (await (await request.get(base + '/company', { headers: employeeHeaders })).json())
            .finance,
      )
      .toBe(true);
    const profileForm = page.locator(`[data-company-form="employee:${employee.user.id}"]`);
    await profileForm.locator('[name="department"]').fill('Engineering');
    await profileForm.locator('[type="submit"]').click();
    await page.locator('#confirmation-accept').click();
    await expect
      .poll(
        async () =>
          (await (await request.get(base + '/company', { headers: employeeHeaders })).json())
            .employee.department,
      )
      .toBe('Engineering');
    await memberPage.locator('[data-company-refresh]').first().click();
    await expect(memberPage.locator('#company-policy-form')).toHaveCount(0);
    await memberPage.locator('#company-onboarding [value="security"]').check();
    await memberPage.locator('#company-onboarding [type="submit"]').click();
    await memberPage.locator('#confirmation-accept').click();
    await expect
      .poll(
        async () =>
          (await (await request.get(base + '/company', { headers: employeeHeaders })).json())
            .employee.completed_tasks,
      )
      .toContain('security');
    const now = new Date(),
      monday = new Date(now);
    monday.setUTCDate(now.getUTCDate() - ((now.getUTCDay() + 6) % 7));
    const currentWeek = monday.toISOString().slice(0, 10),
      previous = new Date(monday);
    previous.setUTCDate(previous.getUTCDate() - 7);
    const priorWeek = previous.toISOString().slice(0, 10);
    const leave = await request.post(`/projects/${project.id}/leave-requests`, {
      headers: employeeHeaders,
      data: {
        member_id: employee.user.id,
        start_date: priorWeek,
        end_date: priorWeek,
        half_day: true,
        reason: 'Company pilot leave',
      },
    });
    expect(leave.status()).toBe(201);
    await page.locator('[data-company-refresh]').first().click();
    await expect(page.locator('[data-company-leave][data-decision="approve"]')).toBeVisible();
    await page.locator('[data-company-leave][data-decision="approve"]').click();
    await page.locator('#confirmation-accept').click();
    await expect
      .poll(
        async () =>
          (
            await (
              await request.get(base + `/leave-balance?year=${priorWeek.slice(0, 4)}`, {
                headers: employeeHeaders,
              })
            ).json()
          ).used,
      )
      .toBe(0.5);
    const claimId = crypto.randomUUID();
    const claim = await request.put(base + `/expenses/${claimId}`, {
      headers,
      data: {
        id: claimId,
        operation_id: crypto.randomUUID(),
        expected_version: 0,
        title: 'Workshop equipment',
        expense_date: priorWeek,
        amount: '50.00',
        currency: 'INR',
        category: 'other',
        cost_centre: 'Engineering',
      },
    });
    expect(claim.status()).toBe(200);
    const receipt = await request.post(base + `/expenses/${claimId}/receipt?expected_version=1`, {
      headers,
      data: Buffer.from(`%PDF-company-${theme}`),
    });
    expect(receipt.status()).toBe(200);
    const submitted = await request.post(base + `/expenses/${claimId}/submit`, {
      headers,
      data: {
        operation_id: crypto.randomUUID(),
        expected_version: 2,
        reviewer_id: employee.user.id,
      },
    });
    expect(submitted.status()).toBe(200);
    await memberPage.locator('[data-company-refresh]').first().click();
    await memberPage.locator('[data-company-review]').click();
    await memberPage.locator(`[data-business-review="${claimId}"] [value="approve"]`).click();
    await memberPage.locator('#confirmation-accept').click();
    await memberPage
      .locator(`#business-payment-reference-${claimId}`)
      .fill('External-company-pilot');
    await memberPage.getByRole('button', { name: 'Record reimbursement', exact: true }).click();
    await memberPage.locator('#confirmation-accept').click();
    await expect
      .poll(
        async () =>
          (await (await request.get(base + `/operations?week=${priorWeek}`, { headers })).json())
            .expenses[0].status,
      )
      .toBe('paid');
    const seeded = await request.put(base + `/timesheets/${priorWeek}`, {
      headers,
      data: {
        operation_id: crypto.randomUUID(),
        expected_version: 0,
        entries: [{ day: priorWeek, minutes: 480, note: 'Prior delivery' }],
      },
    });
    expect(seeded.status()).toBe(200);
    await page.getByRole('button', { name: 'Time & expenses', exact: true }).click();
    await page.locator('#business-week').fill(currentWeek);
    await page.getByRole('button', { name: 'Copy previous week', exact: true }).click();
    await page.locator('#confirmation-accept').click();
    await expect(page.locator('#time-hours-0')).toHaveValue('8');
    const beforeSave = (
      await (await request.get(base + `/operations?week=${currentWeek}`, { headers })).json()
    ).sheets;
    expect(beforeSave).toHaveLength(0);
    await page.getByRole('button', { name: 'Save week', exact: true }).click();
    await expect
      .poll(
        async () =>
          (await (await request.get(base + `/operations?week=${currentWeek}`, { headers })).json())
            .sheets[0]?.entries[0]?.minutes,
      )
      .toBe(480);
    await page.getByRole('button', { name: 'Company hub', exact: true }).click();
    await expect(page.locator('#company-approvals')).toBeVisible();
    await memberPage.locator('.mobile-more > summary').click();
    await memberPage
      .locator('.mobile-more-sheet')
      .getByRole('button', { name: 'Company hub', exact: true })
      .click();
    await expect(memberPage.locator('#company-onboarding')).toBeVisible();
    for (const target of [page, memberPage]) {
      const audit = await new AxeBuilder({ page: target }).analyze();
      expect(audit.violations.filter((v) => ['serious', 'critical'].includes(v.impact))).toEqual(
        [],
      );
    }
    expect(
      await memberPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    ).toBe(true);
    await page.screenshot({ path: info.outputPath(`company-hub-${theme}.png`), fullPage: true });
    await memberPage.screenshot({
      path: info.outputPath(`company-hub-${theme}-mobile.png`),
      fullPage: true,
    });
    await page.locator(`#company-person-${employee.user.id} > summary`).click();
    await page.locator(`#company-offboard-${employee.user.id} > summary`).click();
    const offboard = page.locator(`[data-company-form="offboard:${employee.user.id}"]`);
    for (const task of ['handover', 'equipment', 'external_access', 'approvals'])
      await offboard.locator(`[value="${task}"]`).check();
    await offboard.locator('[name="confirm_name"]').fill(employee.user.name);
    await offboard.locator('[type="submit"]').click();
    await page.locator('#confirmation-accept').click();
    await expect
      .poll(async () => (await request.get('/auth/me', { headers: employeeHeaders })).status())
      .toBe(401);
    expect(
      (await (await request.get(base + `/operations?week=${priorWeek}`, { headers })).json())
        .expenses[0].status,
    ).toBe('paid');
    await context.close();
    // The fixture employee also belongs to other independent test organizations.
    // Refresh its token after this deliberate sign-out-everywhere test.
    const login = await request.post('/auth/login', {
      data: { email: employee.email, password: 'correct horse battery' },
    });
    expect(login.status()).toBe(200);
    employee.access_token = (await login.json()).access_token;
  });
}
