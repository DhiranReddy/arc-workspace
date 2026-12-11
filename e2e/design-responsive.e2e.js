import { expect, test } from '@playwright/test';
import { open, person, withDemo } from './helpers.js';

const columns = async (locator) =>
  locator.evaluate((element) => getComputedStyle(element).gridTemplateColumns.split(' ').length);

const openView = async (page, width, view, tab) => {
  const suffix = tab ? `[data-memory-tab="${tab}"]` : '';
  if (width > 900) {
    await page.locator(`.sidebar [data-view="${view}"]${suffix}`).click();
    return;
  }
  const primary = page.locator(`.mobile-tabbar > [data-view="${view}"]${suffix}`);
  if (await primary.count()) {
    await primary.click();
    return;
  }
  await page.locator('.mobile-more > summary').click();
  await page.locator(`.mobile-more-sheet [data-view="${view}"]${suffix}`).click();
};

test('all workspace designs reflow without page overflow', async ({ page, request }) => {
  test.setTimeout(90_000);
  const ada = await person(request);
  // The worker's account is shared, and its theme now survives between tests.
  expect(
    (
      await request.put('/auth/me/appearance', {
        headers: { Authorization: `Bearer ${ada.access_token}` },
        data: { theme: 'light' },
      })
    ).status(),
  ).toBe(200);
  const project = await withDemo(request, ada);
  await open(page, ada, project);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(244, 245, 239)');
  const themeToggle = page.locator('#theme-toggle');
  await themeToggle.click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(16, 23, 20)');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(16, 23, 20)');
  await themeToggle.click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');

  const views = [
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
  ];
  const sizes = [
    { width: 1440, metricColumns: 4 },
    { width: 1280 },
    { width: 1200, metricColumns: 2 },
    { width: 1024 },
    { width: 900, metricColumns: 2 },
    { width: 768 },
    { width: 390, metricColumns: 1 },
    { width: 360 },
    { width: 320 },
  ];

  for (const size of sizes) {
    await page.setViewportSize({ width: size.width, height: 900 });
    if (size.width === 1440) {
      await expect(page.locator('.page-head h1')).toHaveCSS('font-size', '40px');
      await expect(page.locator('.kbd-hint')).toHaveCSS('width', '440px');
      await expect(page.locator('.stat-card .stat-value strong').first()).toHaveCSS(
        'font-size',
        '40px',
      );
      await expect(page.locator('.card').first()).toHaveCSS('border-top-width', '1px');
      await expect(page.locator('.user-chip')).toHaveCSS('border-radius', '999px');
      await page.locator('.sidebar [data-view="work"]').click();
      const sprintMetrics = page.locator('.board-summary .metrics .metric');
      await expect(sprintMetrics).toHaveCount(4);
      const metricTops = await sprintMetrics.evaluateAll((elements) =>
        elements.map((element) => Math.round(element.getBoundingClientRect().top)),
      );
      expect(new Set(metricTops).size).toBe(1);
      await page.locator('.sidebar [data-view="overview"]').click();
      const setup = page.locator('.setup');
      if (await setup.count()) {
        await expect
          .poll(() =>
            setup.evaluate(
              (element) =>
                element.getBoundingClientRect().bottom <=
                document.querySelector('.stat-cards').getBoundingClientRect().top,
            ),
          )
          .toBe(true);
        await expect
          .poll(() => setup.evaluate((element) => element.getBoundingClientRect().height))
          .toBeLessThan(112);
      }
      await page.locator('.sidebar [data-view="memory"][data-memory-tab="reviews"]').click();
      const reviewsHead = page.locator('.page-head.reviews-head');
      await expect(reviewsHead).toBeVisible();
      await expect
        .poll(() =>
          reviewsHead.evaluate((element) => {
            const title = element.querySelector('.page-title').getBoundingClientRect();
            const actions = element.querySelector('.page-actions').getBoundingClientRect();
            // Beside the title or on its own row below it, never on top of it.
            return actions.left >= title.right - 1 || actions.top >= title.bottom - 1;
          }),
        )
        .toBe(true);
      await expect(page.locator('.stat-cards').first()).toBeVisible();
      await page.locator('.sidebar [data-view="sprints"]').click();
      // A retrospective is offered once the current sprint has ended, and then in
      // both the header and that sprint's card.
      await expect(page.locator('.sprint-card').first()).toBeVisible();
      const headerRetro = await page.locator('.page-head [data-retro]').count();
      expect(await page.locator('.sprint-card.current [data-retro]').count()).toBe(headerRetro);
      await page.locator('.sidebar [data-view="overview"]').click();
    } else if (size.width <= 900) {
      await expect(page.locator('.page-head h1')).toHaveCSS('font-size', '30px');
    }
    for (const [view, tab] of views) {
      await openView(page, size.width, view, tab);
      await expect(page.locator('.page-head h1')).toBeVisible();
      await expect
        .poll(() =>
          page
            .locator('.content')
            .evaluate((element) => element.scrollWidth <= element.clientWidth),
        )
        .toBe(true);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        `${view} at ${size.width}px should not create page-level horizontal scrolling`,
      ).toBe(true);
      const pageMetrics = page.locator('.stat-cards').first();
      if (size.metricColumns && (await pageMetrics.count()))
        await expect.poll(() => columns(pageMetrics)).toBe(size.metricColumns);
    }
  }

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.locator('.sidebar [data-view="overview"]').click();
  await page.locator('#new-issue').click();
  const storySheet = page.locator('.modal-backdrop.sheet .modal');
  await expect(storySheet).toBeVisible();
  await expect(storySheet.getByRole('heading', { name: /create new story/i })).toBeVisible();
  await expect(storySheet.getByLabel('Epic')).toBeVisible();
  await expect(storySheet.locator('#write-story')).toBeVisible();
  await expect(storySheet.locator('[name="checklist"]')).toBeVisible();
  await expect
    .poll(() => storySheet.evaluate((element) => element.getBoundingClientRect().width))
    .toBeGreaterThan(760);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect
    .poll(() => storySheet.evaluate((element) => element.getBoundingClientRect().width))
    .toBe(390);
  await expect
    .poll(() =>
      storySheet
        .locator('.sheet-body')
        .evaluate((element) => element.scrollWidth <= element.clientWidth),
    )
    .toBe(true);
});

test('populated and empty workspace views stay usable at breakpoint edges and 200% effective zoom', async ({
  page,
  request,
}) => {
  test.setTimeout(90_000);
  const who = await person(request);
  const headers = { Authorization: `Bearer ${who.access_token}` };
  const created = await request.post('/projects', {
    headers,
    data: {
      name: `International delivery workspace ${'Northstar '.repeat(7)}`.trim(),
      key: `Z${Date.now().toString(36).slice(-6)}`,
    },
  });
  expect(created.status()).toBe(201);
  const project = await created.json();
  const story = await request.post(`/projects/${project.id}/issues`, {
    headers,
    data: {
      title: `Review accessible rollback and recovery behavior ${'for international checkout '.repeat(2)}`,
    },
  });
  expect(story.status()).toBe(201);
  await open(page, who, project);

  const routes = [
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
  ];
  const check = async (width, height, selected = routes) => {
    await page.setViewportSize({ width, height });
    for (const [view, tab] of selected) {
      await openView(page, width, view, tab);
      await expect(page.locator('.page-head h1')).toBeVisible();
      const overflow = await page.evaluate(() => ({
        page: document.documentElement.scrollWidth > innerWidth,
        content: [...document.querySelectorAll('.content')].some(
          (element) => element.scrollWidth > element.clientWidth,
        ),
      }));
      expect(overflow, `${view} at ${width}×${height}`).toEqual({ page: false, content: false });
    }
  };

  // Long project and story names at the populated workspace's smallest views.
  for (const width of [1440, 390, 320]) await check(width, 844);

  const emptyCreated = await request.post('/projects', {
    headers,
    data: { name: 'Empty workspace', key: `E${Date.now().toString(36).slice(-6)}` },
  });
  expect(emptyCreated.status()).toBe(201);
  const emptyProject = await emptyCreated.json();
  await open(page, who, emptyProject);

  // A 1440×900 desktop at 200% zoom exposes a 720×450 CSS layout viewport.
  await check(720, 450);
  for (const width of [1181, 1180, 901, 900, 861, 860, 701, 700, 481, 480])
    await check(width, 640, [
      ['overview'],
      ['work'],
      ['backlog'],
      ['company'],
      ['operations'],
      ['plan'],
    ]);
  for (const width of [1440, 390, 320]) await check(width, 844);
});
