import { execFileSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';

const sourceRoot = process.cwd();
let fixtureRoot;

afterEach(async () => {
  if (fixtureRoot) await rm(fixtureRoot, { recursive: true, force: true });
});

test('Vercel build emits an API-configured static site with origin-scoped CSP', async () => {
  fixtureRoot = await mkdtemp(join(tmpdir(), 'arc-vercel-build-'));
  const output = join(fixtureRoot, 'frontend', 'dist');
  await mkdir(join(fixtureRoot, 'scripts'), { recursive: true });
  await mkdir(join(fixtureRoot, 'frontend'), { recursive: true });
  await cp(
    join(sourceRoot, 'scripts', 'build-vercel.mjs'),
    join(fixtureRoot, 'scripts', 'build-vercel.mjs'),
  );
  await writeFile(join(fixtureRoot, 'package.json'), '{}');
  await writeFile(
    join(fixtureRoot, 'frontend', 'index.html'),
    '<head><a href="/docs">API</a></head>',
  );
  await writeFile(
    join(fixtureRoot, 'frontend', 'landing.html'),
    '<head><h1>Arc marketing homepage</h1></head>',
  );
  await writeFile(join(fixtureRoot, 'frontend', 'downloads.html'), '<head></head>');
  await writeFile(join(fixtureRoot, 'frontend', 'privacy.html'), '<head></head>');
  await writeFile(join(fixtureRoot, 'frontend', 'terms.html'), '<head></head>');
  await writeFile(join(fixtureRoot, 'frontend', 'product.js'), 'export {};');

  execFileSync(process.execPath, ['scripts/build-vercel.mjs'], {
    cwd: fixtureRoot,
    env: {
      ...process.env,
      ARC_API_ORIGIN: 'https://api.arc.example.com',
      ARC_SITE_ORIGIN: 'https://arc.example.com',
    },
  });

  const [index, landing, workspace, downloads, runtime, product, robots, sitemap, vercel] =
    await Promise.all([
      readFile(join(output, 'index.html'), 'utf8'),
      readFile(join(output, 'landing.html'), 'utf8'),
      readFile(join(output, 'workspace.html'), 'utf8'),
      readFile(join(output, 'downloads.html'), 'utf8'),
      readFile(join(output, 'static', 'runtime-config.js'), 'utf8'),
      readFile(join(output, 'static', 'product.js'), 'utf8'),
      readFile(join(output, 'robots.txt'), 'utf8'),
      readFile(join(output, 'sitemap.xml'), 'utf8'),
      readFile(join(sourceRoot, 'vercel.json'), 'utf8'),
    ]);
  expect(index).toContain('<h1>Arc marketing homepage</h1>');
  expect(landing).toContain('<h1>Arc marketing homepage</h1>');
  expect(workspace).toContain('href="https://api.arc.example.com/docs"');
  expect(index).toContain("connect-src 'self' https://api.arc.example.com");
  expect(downloads).toContain("connect-src 'self' https://api.arc.example.com");
  expect(runtime).toContain('"apiOrigin":"https://api.arc.example.com"');
  expect(product).toBe('export {};');
  expect(robots).toContain('Sitemap: https://arc.example.com/sitemap.xml');
  expect(sitemap).toContain('<loc>https://arc.example.com/download</loc>');
  const config = JSON.parse(vercel);
  expect(config.rewrites).toContainEqual({ source: '/login', destination: '/workspace.html' });
  expect(config.rewrites).toContainEqual({
    source: '/invitations/:invitation_id/accept',
    destination: '/workspace.html',
  });
  expect(config.rewrites).not.toContainEqual({ source: '/', destination: '/landing.html' });
});
