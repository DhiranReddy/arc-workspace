import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { expect, test } from 'vitest';
import { icon } from '../modules/views.js';

const root = process.cwd();
const web = join(root, 'frontend');
const native = join(root, 'desktop/connect');
const read = (file) => readFileSync(file, 'utf8');
const runtimeFiles = (directory) =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) =>
    entry.name === 'tests'
      ? []
      : entry.isDirectory()
        ? runtimeFiles(join(directory, entry.name))
        : /\.(js|css|html|webmanifest)$/.test(entry.name)
          ? [join(directory, entry.name)]
          : [],
  );
const assetPath = (file, address) =>
  address.startsWith('/static/')
    ? join(web, address.slice('/static/'.length))
    : resolve(dirname(file), address);

test('retired branding and duplicate native font copies are not shipped', () => {
  for (const file of [
    'frontend/brand-logo.webp',
    'desktop/connect/logo.webp',
    'desktop/connect/PlusJakartaSans-Variable-latin.woff2',
    'desktop/connect/PlusJakartaSans-OFL.txt',
  ])
    expect(existsSync(join(root, file)), file).toBe(false);
});

test('web and native entry assets, stylesheet fonts and module imports resolve', () => {
  for (const file of [...runtimeFiles(web), ...runtimeFiles(native)]) {
    const source = read(file);
    const addresses = file.endsWith('.html')
      ? [...source.matchAll(/(?:src|href)="([^"#]+\.(?:css|js|png|svg|webmanifest))"/g)]
      : file.endsWith('.css')
        ? [...source.matchAll(/url\(['"]?([^'"\s)]+)['"]?\)/g)]
        : file.endsWith('.js')
          ? [...source.matchAll(/\bfrom\s+['"](\.[^'"]+\.js)['"]/g)]
          : [];
    for (const [, address] of addresses)
      expect(existsSync(assetPath(file, address)), `${file}: ${address}`).toBe(true);
  }
  for (const directory of [web, native]) {
    expect(existsSync(join(directory, 'arc-mark.svg'))).toBe(true);
    expect(existsSync(join(directory, 'fonts/PlusJakartaSans-OFL.txt'))).toBe(true);
  }
});

test('browser installation and desktop packaging keep all declared icons', () => {
  for (const { src } of JSON.parse(read(join(web, 'manifest.webmanifest'))).icons)
    expect(existsSync(assetPath(join(web, 'manifest.webmanifest'), src)), src).toBe(true);
  const config = JSON.parse(read(join(root, 'desktop/src-tauri/tauri.conf.json')));
  for (const image of config.bundle.icon)
    expect(existsSync(join(root, 'desktop/src-tauri', image)), image).toBe(true);
});

test('all literal runtime icon names still resolve after removing unused glyphs', () => {
  for (const file of runtimeFiles(web).filter((file) => file.endsWith('.js'))) {
    for (const [, name] of read(file).matchAll(/\bicon\(['"]([^'"]+)['"]/g))
      expect(icon(name), `${file}: ${name}`).not.toContain('d=""');
  }
});
