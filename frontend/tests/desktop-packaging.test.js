import { mkdtempSync, mkdirSync, existsSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { assertArcIdentity, retireBundles } from '../../desktop/scripts/packaging.mjs';

test('desktop bundle and executable identities and versions stay Arc', () => {
  const config = JSON.parse(readFileSync('desktop/src-tauri/tauri.conf.json', 'utf8'));
  const cargo = readFileSync('desktop/src-tauri/Cargo.toml', 'utf8');
  expect(() => assertArcIdentity(config, cargo)).not.toThrow();
  expect(() => assertArcIdentity({ ...config, productName: 'AI Auto Scrum' }, cargo)).toThrow();
  expect(() => assertArcIdentity({ ...config, mainBinaryName: 'arc-desktop' }, cargo)).toThrow();
  expect(() => assertArcIdentity({ ...config, version: '0.1.0' }, cargo)).toThrow();
});

test('old generated bundles are retired recoverably without touching other files', () => {
  const temp = mkdtempSync(join(tmpdir(), 'arc-packaging-test-'));
  try {
    const bundles = join(temp, 'bundles');
    mkdirSync(join(bundles, 'Arc.app'), { recursive: true });
    writeFileSync(join(bundles, 'AI Auto Scrum.app.tar.gz'), 'old generated archive');
    writeFileSync(join(bundles, 'keep.txt'), 'user file');
    const result = retireBundles([bundles, join(temp, 'missing')], join(temp, 'retired'));
    expect(result.moved).toEqual(['AI Auto Scrum.app.tar.gz', 'Arc.app']);
    expect(existsSync(join(bundles, 'Arc.app'))).toBe(false);
    expect(existsSync(join(result.archive, '1/bundles/Arc.app.retired'))).toBe(true);
    expect(readFileSync(join(result.archive, '0/bundles/AI Auto Scrum.app.tar.gz'), 'utf8')).toBe(
      'old generated archive',
    );
    expect(readFileSync(join(bundles, 'keep.txt'), 'utf8')).toBe('user file');
  } finally {
    // Only this test's freshly created disposable fixture directory.
    rmSync(temp, { recursive: true });
  }
});
