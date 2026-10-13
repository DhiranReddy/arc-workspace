import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { assertArcIdentity, retireBundles } from './packaging.mjs';

const native = fileURLToPath(new URL('../src-tauri/', import.meta.url));
const config = JSON.parse(readFileSync(join(native, 'tauri.conf.json'), 'utf8'));
assertArcIdentity(config, readFileSync(join(native, 'Cargo.toml'), 'utf8'));
const synced = spawnSync(
  process.execPath,
  [fileURLToPath(new URL('sync-entry.mjs', import.meta.url))],
  { stdio: 'inherit' },
);
if (synced.status !== 0) process.exit(synced.status || 1);
const roots = ['', 'aarch64-apple-darwin', 'x86_64-apple-darwin', 'universal-apple-darwin'].flatMap(
  (target) =>
    ['macos', 'dmg'].map((kind) => join(native, 'target', target, 'release/bundle', kind)),
);
const retired = retireBundles(roots, join(native, 'target/retired-bundles'));
if (retired.moved.length)
  console.log(
    `Retired ${retired.moved.length} old build artifacts to ${retired.archive}. Installed apps are untouched.`,
  );
