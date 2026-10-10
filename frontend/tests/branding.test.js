import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

const read = (path) => readFileSync(path, 'utf8');
const json = (path) => JSON.parse(read(path));
const oldName = /ai[ _-]?auto[ _-]?scrum/i;

test('web and native installation metadata use Arc', () => {
  const manifest = json('frontend/manifest.webmanifest');
  expect(manifest.name).toBe('Arc');
  expect(manifest.short_name).toBe('Arc');
  expect(json('desktop/src-tauri/tauri.conf.json').productName).toBe('Arc');
  expect(read('frontend/index.html')).toMatch(/<title>Arc\b/);
  expect(read('desktop/connect/index.html')).toMatch(/<title>Arc\b/);
});

test('deployment template and backend defaults do not restore the old brand', () => {
  expect(read('.env.example')).toMatch(/^APP_NAME=Arc$/m);
  expect(read('.env.example')).toMatch(/^EMAIL_FROM=Arc </m);
  expect(read('app/config.py')).toContain('app_name: str = "Arc"');
  expect(read('app/config.py')).toContain('email_from: str = "Arc <');
});

test('frontend downloads and rendered copy use the current product name', () => {
  const product = read('frontend/product.js');
  expect(product).not.toMatch(oldName);
  expect(product).toContain('link.download = `arc-${localDay()}.json`');
  expect(product).toContain('download="arc-recovery-codes.txt"');
  expect(read('frontend/modules/views.js')).not.toMatch(oldName);
  expect(read('frontend/modules/entry.js')).not.toMatch(oldName);
});

test('project metadata and documentation carry the Arc name', () => {
  expect(json('package.json').name).toBe('arc-frontend');
  expect(json('package-lock.json').name).toBe('arc-frontend');
  expect(json('package-lock.json').packages[''].name).toBe('arc-frontend');
  expect(read('pyproject.toml')).toMatch(/^name = "arc-workspace"$/m);
  expect(read('README.md')).toMatch(/^# Arc\n/);
  expect(read('PROJECT_REVIEW.md')).toMatch(/^# Arc project review\n/);
});

test('branding cleanup preserves database and calendar compatibility identifiers', () => {
  expect(read('app/config.py')).toContain('mongodb_database: str = "ai_auto_scrum"');
  expect(read('.env.example')).toMatch(/^MONGODB_DATABASE=ai_auto_scrum$/m);
  expect(read('app/routers/calendar.py')).toContain('UID:{uid}@ai-auto-scrum');
});
