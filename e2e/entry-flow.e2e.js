import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const desktopFiles = new URL('../desktop/connect/', import.meta.url);
const mountDesktop = async (page, scenario = {}) => {
  await page.route('**/__desktop/**', async (route) => {
    const name = new URL(route.request().url()).pathname.replace('/__desktop/', '');
    const types = {
      html: 'text/html',
      js: 'text/javascript',
      css: 'text/css',
      svg: 'image/svg+xml',
      woff2: 'font/woff2',
    };
    await route.fulfill({
      body: await readFile(new URL(name, desktopFiles)),
      contentType: types[name.split('.').pop()],
    });
  });
  await page.addInitScript((options) => {
    window.__TAURI__ = {
      core: {
        invoke: async (command, args) => {
          (window.nativeCalls ||= []).push({ command, args });
          if (command === 'saved_server') {
            if (options.readError) throw new Error('Storage unavailable');
            return options.saved || null;
          }
          if (command === 'reachable_server') {
            if (options.pending)
              return new Promise((resolve) => {
                window.finishConnection = resolve;
              });
            throw new Error('Network unavailable');
          }
          if (command === 'connect') {
            if (options.connectError) throw new Error('Could not reach this workspace.');
            return location.origin + '/';
          }
          if (command === 'discover_workspace') {
            if (options.discoveryPending)
              return new Promise((resolve) => {
                window.finishDiscovery = resolve;
              });
            if (options.discoveryError) throw new Error('Workspace discovery is unavailable.');
            return options.notFound ? null : location.origin + '/';
          }
        },
      },
    };
  }, scenario);
};

const accessible = async (page) => {
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations.filter((item) => ['serious', 'critical'].includes(item.impact))).toEqual([]);
};

test('reduced-motion walkthrough starts paused and plays only after explicit opt-in', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.clock.install();
  await page.goto('/');
  const firstStory = page.locator('.demo-story.active h3');
  const rotation = page.getByRole('button', { name: /Play rotation/ });
  await expect(rotation).toHaveAttribute('aria-pressed', 'false');
  await expect(firstStory).toHaveText('Harden checkout recovery');
  await rotation.click();
  await expect(page.getByRole('button', { name: /Pause rotation/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await page.clock.fastForward(3001);
  await expect(page.locator('.demo-story.active h3')).toHaveText('Improve onboarding analytics');
  await expect(page.locator('.demo-story.active')).toBeVisible();
  await page.getByRole('button', { name: /Pause rotation/ }).click();
  await page.clock.fastForward(6000);
  await expect(page.locator('.demo-story.active h3')).toHaveText('Improve onboarding analytics');

  const film = page.locator('.film-player');
  const toggle = page.getByRole('button', { name: 'Play walkthrough' });
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await expect(film).toHaveAttribute('data-film-scene', '0');

  await toggle.click();
  await expect(page.getByRole('button', { name: 'Pause walkthrough' })).toHaveAttribute(
    'aria-pressed',
    'false',
  );
  await page.clock.fastForward(4801);
  await expect(film).toHaveAttribute('data-film-scene', '1');

  await page.getByRole('button', { name: 'Pause walkthrough' }).click();
  await page.clock.fastForward(9600);
  await expect(film).toHaveAttribute('data-film-scene', '1');
});

test('the public story leads into a separate product sign-up', async ({ page }) => {
  await page.goto('/');
  await expect(
    page.getByRole('heading', { name: 'Know the work. Know who should own it.' }),
  ).toBeVisible();
  await expect(page.getByText('Watch a decision move from signal to action.')).toBeVisible();
  await expect(
    page.getByText('Product illustrations across this page use sample names, stories and metrics.'),
  ).toBeVisible();
  await expect(page.getByText('ILLUSTRATIVE SAMPLE DATA')).toBeVisible();
  const aiSteps = page.locator('.ai-flow article');
  await expect(aiSteps).toHaveCount(4);
  const desktopStepWidths = await aiSteps.evaluateAll((steps) =>
    steps.map((step) => Math.round(step.getBoundingClientRect().width)),
  );
  expect(Math.min(...desktopStepWidths)).toBeGreaterThan(180);
  expect(Math.max(...desktopStepWidths) - Math.min(...desktopStepWidths)).toBeLessThan(3);
  const featureGroups = page.locator('.feature-group');
  await expect(featureGroups).toHaveCount(3);
  await expect(featureGroups.locator('li')).toHaveCount(30);
  expect(await featureGroups.locator('li').allTextContents()).toHaveLength(30);
  for (const group of await featureGroups.all()) await expect(group.locator('li')).toHaveCount(10);
  const filmTablist = page.getByRole('tablist', { name: 'Product walkthrough scenes' });
  const filmExplain = filmTablist.getByRole('tab', { name: /Explain/ });
  await filmTablist.getByRole('tab', { name: /Detect/ }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(filmExplain).toBeFocused();
  await expect(filmExplain).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#film-panel')).toBeVisible();
  await page.getByRole('button', { name: 'Deliver', exact: true }).click();
  const showcaseTablist = page.getByRole('tablist', { name: 'Product walkthroughs' });
  const rescueTab = showcaseTablist.getByRole('tab', { name: 'Rescue plans' });
  await showcaseTablist.getByRole('tab', { name: 'Risk forecast' }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(rescueTab).toBeFocused();
  await expect(rescueTab).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#showcase-heading')).toHaveText(
    'Compare recovery paths before changing the sprint.',
  );
  await expect(page.locator('#film-panel > header')).toContainText('SAMPLE DATA');
  await expect(page.locator('.walkthrough header')).toContainText('sample data');
  await page.getByRole('button', { name: 'Plan', exact: true }).click();
  await showcaseTablist.getByRole('tab', { name: 'AI planning', exact: true }).click();
  await expect(page.locator('.walkthrough .secondary h4')).toHaveText('Grace · good skill match');
  await expect(page.locator('.walkthrough')).not.toContainText('81% match');
  await accessible(page);
  await page.getByRole('link', { name: 'Start free' }).click();
  await expect(page).toHaveURL(/\/login\?mode=signup/);
  await expect(page.getByRole('heading', { name: 'Create your account.' })).toBeVisible();

  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 1280, height: 820 },
    { width: 1101, height: 800 },
    { width: 1024, height: 768 },
    { width: 900, height: 700 },
    { width: 768, height: 900 },
    { width: 390, height: 844 },
    { width: 360, height: 780 },
    { width: 320, height: 700 },
  ]) {
    await page.setViewportSize(viewport);
    await page.goto('/');
    const pageFits = await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
    if (!pageFits) {
      const overflowers = await page.evaluate(() =>
        [...document.body.querySelectorAll('*')]
          .map((element) => {
            const rect = element.getBoundingClientRect();
            return {
              tag: element.tagName,
              id: element.id,
              className: element.className?.baseVal || element.className || '',
              left: Math.round(rect.left),
              right: Math.round(rect.right),
              width: Math.round(rect.width),
            };
          })
          .filter(({ left, right }) => left < -1 || right > innerWidth + 1)
          .slice(0, 12),
      );
      expect(overflowers, `overflow at ${viewport.width}px`).toEqual([]);
    }
    expect(pageFits, `landing page should not scroll horizontally at ${viewport.width}px`).toBe(
      true,
    );
    const stepWidths = await page
      .locator('.ai-flow article')
      .evaluateAll((steps) => steps.map((step) => Math.round(step.getBoundingClientRect().width)));
    expect(Math.min(...stepWidths)).toBeGreaterThan(
      viewport.width < 700 ? viewport.width - 40 : 180,
    );
    expect(Math.max(...stepWidths) - Math.min(...stepWidths)).toBeLessThan(3);
    const stepRects = await page.locator('.ai-flow article').evaluateAll((steps) =>
      steps.map((step) => {
        const { left, right, top, bottom } = step.getBoundingClientRect();
        return { left, right, top, bottom };
      }),
    );
    expect(stepRects.every(({ left, right }) => left >= 0 && right <= viewport.width)).toBe(true);
    for (const [index, first] of stepRects.entries())
      for (const second of stepRects.slice(index + 1))
        expect(
          first.right <= second.left ||
            second.right <= first.left ||
            first.bottom <= second.top ||
            second.bottom <= first.top,
        ).toBe(true);
    if (viewport.width <= 700) {
      const introGeometry = await page.locator('.feature-index-intro').evaluate((intro) => {
        const heading = intro.querySelector('h2').getBoundingClientRect();
        const copy = intro.querySelector('p:last-child').getBoundingClientRect();
        return { headingBottom: heading.bottom, copyTop: copy.top };
      });
      expect(introGeometry.copyTop).toBeGreaterThanOrEqual(introGeometry.headingBottom);
    }
    if (viewport.width <= 1140) {
      const menu = page.locator('.menu-toggle');
      await expect(menu).toHaveAccessibleName('Open navigation');
      await menu.click();
      await expect(menu).toHaveAttribute('aria-expanded', 'true');
      await expect(menu).toHaveAccessibleName('Close navigation');
      await expect(
        page.getByRole('navigation').getByRole('link', { name: 'AI intelligence' }),
      ).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(menu).toHaveAttribute('aria-expanded', 'false');
      await expect(menu).toBeFocused();
    }
  }
});

test('landing anchors preserve keyboard focus and a linkable destination on tablet and desktop', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  for (const width of [1024, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto('/');
    if (width <= 1140) await page.getByRole('button', { name: 'Open navigation' }).click();
    const link = page.getByRole('navigation').getByRole('link', { name: 'AI intelligence' });
    await link.focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/#ai$/);
    await expect(page.locator('#ai')).toBeFocused();
    if (width <= 1140)
      await expect(page.getByRole('button', { name: 'Open navigation' })).toHaveAttribute(
        'aria-expanded',
        'false',
      );
    const bounds = await page.locator('#ai').boundingBox();
    expect(bounds.y).toBeGreaterThanOrEqual(0);
    expect(bounds.y).toBeLessThan(200);
  }
});

test('landing sections and every showcase fit short mobile, tablet and desktop viewports', async ({
  page,
}, info) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  for (const viewport of [
    { width: 320, height: 480 },
    { width: 768, height: 500 },
    { width: 1440, height: 600 },
  ]) {
    await page.setViewportSize(viewport);
    await page.goto('/');
    await page.evaluate(() => document.fonts.ready);
    const sections = await page.locator('#main > section').evaluateAll((items) =>
      items.map((item) => ({
        top: item.getBoundingClientRect().top,
        bottom: item.getBoundingClientRect().bottom,
      })),
    );
    for (let i = 1; i < sections.length; i++)
      expect(sections[i].top).toBeGreaterThanOrEqual(sections[i - 1].bottom - 1);
    for (const group of await page.locator('[data-showcase-group]').all()) {
      await group.click();
      for (const tab of await page.locator('[data-showcase]:visible').all()) {
        await tab.click();
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        );
        expect(
          await page
            .locator('.walkthrough')
            .evaluate((element) => element.scrollWidth <= element.clientWidth + 1),
        ).toBe(true);
      }
    }
    for (const [name, selector] of [
      ['ai', '#ai'],
      ['features', '.feature-index'],
    ]) {
      await page.locator(selector).screenshot({
        path: info.outputPath(`${name}-${viewport.width}.png`),
        // Tall element captures otherwise paint the sticky header mid-section.
        style: '.site-header, .skip-link { opacity: 0 !important; }',
      });
    }
  }
});

test('unpublished desktop installers are shown honestly', async ({ page }) => {
  await page.goto('/download');

  const mac = page.locator('[data-download="macos"]');
  const windows = page.locator('[data-download="windows"]');
  await expect(mac).toHaveText('Coming soon');
  await expect(windows).toHaveText('Coming soon');
  await expect(mac).toHaveAttribute('aria-disabled', 'true');
  await expect(windows).toHaveAttribute('aria-disabled', 'true');
  await expect(page.getByText('Signed installer has not been published yet')).toHaveCount(2);
  await accessible(page);

  await mac.click({ force: true });
  await expect(page).toHaveURL(/\/download$/);
});

for (const colorScheme of ['light', 'dark']) {
  test.describe(`${colorScheme} entry`, () => {
    test.use({ colorScheme, viewport: { width: 1280, height: 820 } });

    test('workspace connection leads to sign-in, and recovery keeps the email', async ({
      page,
    }, info) => {
      await mountDesktop(page);
      await page.route('**/auth/providers', (route) => route.fulfill({ json: { providers: [] } }));
      await page.goto('/__desktop/index.html');
      await expect(page.getByRole('heading', { name: 'Start with your email.' })).toBeVisible();
      await expect(page.getByLabel('Workspace address')).toBeHidden();
      await accessible(page);
      await page.screenshot({ path: info.outputPath('connect.png') });
      await page.getByLabel('Email address').fill('ada@gmail.com');
      await expect(page.locator('#email-hint')).toContainText('Personal email');
      await page.getByRole('button', { name: 'Continue with email', exact: true }).click();
      await expect(page.getByRole('heading', { name: 'Welcome back.' })).toBeVisible();
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
      await accessible(page);
      await page.screenshot({ path: info.outputPath('signin.png') });
      await expect(page.locator('.entry-email-identity')).toContainText('ada@gmail.com');
      await expect(page).not.toHaveURL(/arc-email/);
      await page.getByLabel('Password', { exact: true }).fill('my test password');
      await page.getByRole('button', { name: 'Show password' }).click();
      await expect(page.getByLabel('Password', { exact: true })).toHaveAttribute('type', 'text');
      await page.getByRole('button', { name: 'Forgot password?' }).click();
      await expect(page.getByLabel('Email address')).toHaveValue('ada@gmail.com');
      await expect(page.locator('#auth-form')).toHaveAttribute('data-mode', 'forgot');
      await page.getByRole('button', { name: 'Sign in', exact: true }).click();
      await expect(page.locator('.entry-email-identity')).toContainText('ada@gmail.com');
      await expect(page.getByLabel('Password', { exact: true })).toHaveValue('');
      await page.route('**/auth/login', (route) =>
        route.fulfill({ status: 401, json: { detail: 'Email or password is incorrect.' } }),
      );
      await page.getByLabel('Password', { exact: true }).fill('incorrect password');
      await page.getByRole('button', { name: 'Sign in', exact: true }).click();
      await expect(page.getByRole('status')).toHaveText('Email or password is incorrect.');
      await expect(page.locator('#auth-error')).toBeFocused();
      await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeEnabled();
      for (const viewport of [
        { width: 900, height: 600 },
        { width: 390, height: 844 },
      ]) {
        await page.setViewportSize(viewport);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        );
        await page.screenshot({
          path: info.outputPath(`signin-${viewport.width}.png`),
          fullPage: true,
        });
      }
    });
  });
}

test('native connection failures offer retry without asking people to set a server', async ({
  page,
}) => {
  await mountDesktop(page, { saved: 'https://arc.example.com/', connectError: true });
  await page.goto('/__desktop/index.html');
  await expect(page.getByRole('heading', { name: 'We couldn’t connect.' })).toBeVisible();
  await page.getByRole('button', { name: 'Try again', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'We couldn’t connect.' })).toBeVisible();
  await page.getByRole('button', { name: 'Use another email', exact: true }).click();
  await expect(page.getByLabel('Email address')).toBeVisible();
  await expect(page.getByLabel('Workspace address')).toHaveCount(0);
  await expect(page.getByText('arc.example.com')).toHaveCount(0);
});

test('changing email during a pending check ignores the stale response', async ({ page }) => {
  await mountDesktop(page, { saved: 'https://arc.example.com/', pending: true });
  await page.goto('/__desktop/index.html');
  await page.getByRole('button', { name: 'Use another email' }).click();
  await page.getByLabel('Email address').fill('new@company.com');
  await page.evaluate(() => window.finishConnection(true));
  await expect(page.getByLabel('Email address')).toHaveValue('new@company.com');
  await expect(page).toHaveURL(/__desktop/);
});

test('a saved-address read error falls back to setup', async ({ page }) => {
  await mountDesktop(page, { readError: true });
  await page.goto('/__desktop/index.html');
  await expect(page.getByLabel('Email address')).toBeVisible();
  await expect(page.getByLabel('Workspace address')).toBeHidden();
});

test('late provider discovery does not reset the current form or typed email', async ({ page }) => {
  let release;
  const ready = new Promise((resolve) => {
    release = resolve;
  });
  await page.route('**/auth/providers', async (route) => {
    await ready;
    await route.fulfill({ json: { providers: ['github'] } });
  });
  await page.goto('/login', { waitUntil: 'domcontentloaded' });
  await page.getByLabel('Email address').fill('ada@example.com');
  await page.getByRole('button', { name: 'Continue with email' }).click();
  await page.getByRole('button', { name: 'Forgot password?' }).click();
  release();
  await page.waitForResponse('**/auth/providers');
  await expect(page.locator('#auth-form')).toHaveAttribute('data-mode', 'forgot');
  await expect(page.getByLabel('Email address')).toHaveValue('ada@example.com');
});

test('company email discovery fails clearly without guessing a server or losing the email', async ({
  page,
}) => {
  await mountDesktop(page, { notFound: true });
  await page.goto('/__desktop/index.html');
  await page.getByLabel('Email address').fill('ada@company.com');
  await expect(page.locator('#email-hint')).toContainText('Work email · company.com');
  await page.getByRole('button', { name: 'Continue with email' }).click();
  await expect(page.locator('#email-error')).toContainText('Ask your Arc administrator');
  await expect(page.getByLabel('Workspace address')).toHaveCount(0);
  await expect(page.getByLabel('Email address')).toHaveValue('ada@company.com');
  expect(
    await page.evaluate(() => window.nativeCalls.filter((c) => c.command === 'connect')),
  ).toEqual([]);
  await accessible(page);
});

test('a timed-out discovery cannot navigate when its native response arrives later', async ({
  page,
}) => {
  await page.clock.install();
  await mountDesktop(page, { discoveryPending: true });
  await page.goto('/__desktop/index.html');
  await page.getByLabel('Email address').fill('ada@gmail.com');
  await page.getByRole('button', { name: 'Continue with email' }).click();
  await expect(page.getByRole('button', { name: 'Finding your workspace…' })).toBeDisabled();
  await page.clock.fastForward(10001);
  await expect(page.locator('#email-error')).toContainText('connection took too long');
  await page.evaluate(() => window.finishDiscovery(location.origin + '/'));
  await expect(page).toHaveURL(/__desktop/);
  await expect(page.getByRole('button', { name: 'Continue with email' })).toBeEnabled();
  expect(
    await page.evaluate(() => window.nativeCalls.filter((c) => c.command === 'connect')),
  ).toEqual([]);
});

test('web email step does not query accounts and change-email clears credentials', async ({
  page,
}) => {
  const logins = [];
  page.on('request', (req) => {
    if (req.url().endsWith('/auth/login')) logins.push(req);
  });
  await page.goto('/login');
  await expect(page.getByLabel('Password', { exact: true })).toHaveCount(0);
  await page.getByLabel('Email address').fill('ada@company.com');
  await page.getByRole('button', { name: 'Continue with email' }).click();
  await expect(page.getByLabel('Password', { exact: true })).toBeFocused();
  await page.getByLabel('Password', { exact: true }).fill('unsaved password');
  await page.getByRole('button', { name: 'Change email' }).click();
  await expect(page.getByLabel('Email address')).toHaveValue('ada@company.com');
  await page.getByLabel('Email address').fill('ada@gmail.com');
  await page.getByRole('button', { name: 'Continue with email' }).click();
  await expect(page.getByLabel('Password', { exact: true })).toHaveValue('');
  await expect(page.locator('.entry-email-hint')).toContainText('Personal email');
  expect(logins).toEqual([]);
});

for (const colorScheme of ['light', 'dark']) {
  test(`web and native entry share their visual system in ${colorScheme}`, async ({
    page,
  }, info) => {
    await page.emulateMedia({ colorScheme });
    const appearance = () =>
      page.evaluate(() => {
        const styles = (selector) => {
          const css = getComputedStyle(document.querySelector(selector));
          return ['backgroundColor', 'color', 'fontFamily', 'borderRadius'].map((k) => css[k]);
        };
        return [
          '.entry',
          '.entry-layout',
          '.entry-story',
          '.entry-card',
          '.entry-primary, .auth-submit',
        ].map(styles);
      });
    await page.goto('/login');
    await expect(page.getByRole('heading', { name: 'Start with your email.' })).toBeVisible();
    const web = await appearance();
    await page.screenshot({ path: info.outputPath('web-entry.png') });
    await accessible(page);
    await mountDesktop(page);
    await page.goto('/__desktop/index.html');
    await expect(page.getByRole('heading', { name: 'Start with your email.' })).toBeVisible();
    expect(await appearance()).toEqual(web);
    await accessible(page);
    await page.screenshot({ path: info.outputPath('native-entry.png') });
    for (const viewport of [
      { width: 900, height: 600 },
      { width: 390, height: 844 },
    ]) {
      await page.setViewportSize(viewport);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      await page.screenshot({
        path: info.outputPath(`native-${viewport.width}.png`),
        fullPage: true,
      });
    }
  });
}
