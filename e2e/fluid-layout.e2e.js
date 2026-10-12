import { test, expect } from '@playwright/test';
import { open, person, ready, withDemo } from './helpers.js';

const views = [
  ['overview'], ['work'], ['backlog'], ['analytics'], ['sprints'], ['team'],
  ['calendar'], ['standup'], ['memory', 'journal'], ['memory', 'reviews'],
  ['memory', 'knowledge'], ['settings'], ['plan'], ['organization'],
  ['operations'], ['company'],
];

async function navigate(page, width, view, tab) {
  const selector = `[data-view="${view}"]${tab ? `[data-memory-tab="${tab}"]` : ''}`;
  if (width > 900) await page.locator(`.sidebar ${selector}`).click();
  else {
    const primary = page.locator(`.mobile-tabbar > ${selector}`);
    if (await primary.count()) await primary.click();
    else {
      await page.locator('.mobile-more > summary').click();
      await page.locator(`.mobile-more-sheet ${selector}`).click();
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
      '.topbar, .content, .content :is(.card, .panel, .stat-card, .sprint-focus, .focus-next, .business-entry, .org-form-pair, .page-head, .card-head, .panel-head, .setup, .journal-row)',
    )) {
      if (!el.getClientRects().length) continue;
      if (el.scrollWidth > el.clientWidth + 2)
        issues.push(`${el.className}: ${el.scrollWidth} > ${el.clientWidth}`);
    }
    if (document.documentElement.scrollWidth > innerWidth + 2) issues.push('page overflow');
    return issues;
  });
}

for (const theme of ['light', 'dark']) {
  test(`${theme}: cards and controls stay contained while resizing`, async ({ page, request }, info) => {
    test.setTimeout(90_000);
    const who = await person(request), project = await withDemo(request, who);
    await page.addInitScript(value => localStorage.setItem('aas_theme', JSON.stringify(value)), theme);
    await open(page, who, project);
    const failures = [];
    for (const width of [1440, 1280, 1100, 1024, 901, 900, 768, 640, 390, 360]) {
      await page.setViewportSize({ width, height: 800 });
      for (const [view, tab] of views) {
        await navigate(page, width, view, tab);
        const found = await leaks(page);
        if (found.length) failures.push({ width, view, tab, found });
        if ([1024, 390].includes(width) && ['overview', 'operations'].includes(view))
          await page.screenshot({ path: info.outputPath(`${view}-${width}.png`), fullPage: true });
      }
    }
    expect(failures).toEqual([]);
  });
}
