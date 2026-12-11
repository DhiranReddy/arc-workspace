import { test as base, expect, chromium, webkit } from '@playwright/test';
import { configureCompanyPolicy, open, person, ready } from './helpers.js';

const views = [
  ['overview'],
  ['work'],
  ['backlog'],
  ['analytics'],
  ['sprints'],
  ['team'],
  ['calendar'],
  ['standup'],
  ['memory', 'journal'],
  ['memory', 'reviews'],
  ['memory', 'knowledge'],
  ['settings'],
  ['plan'],
  ['organization'],
  ['operations'],
  ['company'],
];

async function navigate(page, width, view, tab) {
  const selector = `[data-view="${view}"]${tab ? `[data-memory-tab="${tab}"]` : ''}`;
  if (width > 900) await page.locator(`.sidebar ${selector}`).click();
  else {
    if (
      !(await page.locator('.mobile-more').count()) &&
      !(await page.locator(`.mobile-tabbar > ${selector}`).count())
    )
      await page.locator('.mobile-tabbar > [data-view="overview"]').click();
    const primary = page.locator(`.mobile-tabbar > ${selector}`);
    if (await primary.count()) await primary.click();
    else {
      await page.locator('.mobile-more > summary').click();
      // Background sync can replace the navigation between actionability
      // checks. Dispatching on the currently connected button avoids retrying
      // a click after its first delivery has already navigated and closed it.
      await page.locator(`.mobile-more-sheet ${selector}`).evaluate((button) => button.click());
    }
  }
  await ready(page);
}

// Check the actual boxes, not just a page whose overflow may be clipped. Tables
// and the kanban deliberately scroll within their own bounded containers.
async function leaks(page) {
  return page.evaluate(() => {
    const issues = [];
    for (const el of document.querySelectorAll(
      '.topbar, .content, .modal, .sheet-body, .account-section, .drawer-head, .assistant-head, .content :is(.card, .panel, .stat-card, .sprint-focus, .focus-next, .business-entry, .org-form-pair, .page-head, .card-head, .panel-head, .setup, .journal-row)',
    )) {
      if (!el.getClientRects().length) continue;
      // Hero's blurred decorative ::after intentionally extends off its edge.
      if (!el.matches('.stat-card.hero') && el.scrollWidth > el.clientWidth + 2)
        issues.push(`${el.id || el.className}: ${el.scrollWidth} > ${el.clientWidth}`);
      if (el.matches('.stat-card')) {
        const box = el.getBoundingClientRect();
        for (const child of el.children) {
          const rect = child.getBoundingClientRect();
          if (rect.right > box.right + 2 || rect.left < box.left - 2)
            issues.push(`stat content outside card: ${child.className}`);
        }
      }
    }
    for (const grid of document.querySelectorAll('.stat-cards, .org-form-pair')) {
      const widths = [...grid.children]
        .filter((el) => el.getClientRects().length)
        .map((el) => el.getBoundingClientRect().width);
      if (widths.length && Math.max(...widths) - Math.min(...widths) > 2)
        issues.push(`unequal columns: ${grid.className}`);
    }
    if (document.documentElement.scrollWidth > innerWidth + 2) issues.push('page overflow');
    return issues;
  });
}

for (const browserName of ['chromium', 'webkit']) {
  const test = base.extend({
    page: async ({ baseURL }, use) => {
      const browser = await { chromium, webkit }[browserName].launch();
      const page = await browser.newPage({ baseURL, viewport: { width: 1440, height: 900 } });
      try {
        await use(page);
      } finally {
        await browser.close();
      }
    },
  });
  test.describe(browserName, () => {
    for (const theme of ['light', 'dark']) {
      test(`${theme}: cards and controls stay contained while resizing`, async ({
        page,
        request,
      }, info) => {
        // 16 pages at 11 widths; WebKit on a shared runner needs the room.
        test.setTimeout(240_000);
        const who = await person(request);
        const created = await request.post('/projects', {
          headers: { Authorization: `Bearer ${who.access_token}` },
          data: {
            name: `International operations ${'Northstar'.repeat(9)}`,
            key: `F${Date.now().toString(36)}`,
          },
        });
        expect(created.status()).toBe(201);
        const project = await created.json();
        await configureCompanyPolicy(request, who, project.organization_id, {
          timesheet_enabled: true,
          expense_enabled: true,
          leave_requests_enabled: true,
          leave_enabled: true,
        });
        const title = `Cross-team delivery ${'long-reference-'.repeat(12)}`;
        const story = await request.post(`/projects/${project.id}/issues`, {
          headers: { Authorization: `Bearer ${who.access_token}` },
          data: { title },
        });
        expect(story.status()).toBe(201);
        await page.addInitScript(
          (value) => localStorage.setItem('aas_theme', JSON.stringify(value)),
          theme,
        );
        await open(page, who, project);
        const failures = [];
        for (const width of [1920, 1440, 1280, 1100, 1024, 901, 900, 768, 640, 390, 360]) {
          await page.setViewportSize({ width, height: 800 });
          for (const [view, tab] of views) {
            await navigate(page, width, view, tab);
            if (view === 'operations') {
              await expect(page.locator('#business-sheet-form')).toBeVisible();
              await page.locator('.time-interval > summary').first().click();
            }
            if (view === 'company') {
              await expect(page.locator('#company-onboarding')).toBeVisible();
              await page.locator('#company-policies > summary').click();
              await page.locator('.company-person > summary').first().click();
            }
            if (view === 'organization')
              await expect(page.locator('#org-announcement-form')).toBeVisible();
            const found = await leaks(page);
            if (found.length) failures.push({ width, view, tab, found });
            if ([1024, 390].includes(width) && ['overview', 'operations'].includes(view))
              await page.screenshot({
                path: info.outputPath(`${view}-${width}.png`),
                fullPage: true,
              });
            if ([1440, 390].includes(width) && view === 'organization')
              await page.screenshot({ path: info.outputPath(`org-${width}.png`) });
          }
        }
        await navigate(page, 360, 'backlog');
        await page.locator('.backlog-title', { hasText: title }).click();
        await expect(page.locator('#issue-title')).toHaveValue(title);
        for (const width of [360, 640, 901, 1440]) {
          await page.setViewportSize({ width, height: 600 });
          const found = await leaks(page);
          if (found.length) failures.push({ width, view: 'story drawer', found });
        }
        await page.locator('#close-issue').click();
        await page.locator('#account').click();
        await expect(page.locator('.account-modal')).toBeVisible();
        for (const width of [1440, 901, 640, 360]) {
          await page.setViewportSize({ width, height: 600 });
          const found = await leaks(page);
          if (found.length) failures.push({ width, view: 'account dialog', found });
        }
        expect(failures).toEqual([]);
      });
    }
  });
}
