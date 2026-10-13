import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { assertArcIdentity } from './packaging.mjs';

const native = fileURLToPath(new URL('../src-tauri/', import.meta.url));
const config = JSON.parse(readFileSync(join(native, 'tauri.conf.json'), 'utf8'));
assertArcIdentity(config, readFileSync(join(native, 'Cargo.toml'), 'utf8'));
const app = resolve(process.argv[2] || join(native, 'target/release/bundle/macos/Arc.app'));
if (basename(app) !== 'Arc.app') throw new Error('Verify an Arc.app bundle, not a retired app.');
const parsed = spawnSync(
  '/usr/bin/plutil',
  ['-convert', 'json', '-o', '-', join(app, 'Contents/Info.plist')],
  { encoding: 'utf8' },
);
if (parsed.status !== 0) throw new Error('Could not read the built app bundle metadata.');
const info = JSON.parse(parsed.stdout);
for (const [key, expected] of Object.entries({
  CFBundleName: 'Arc',
  CFBundleDisplayName: 'Arc',
  CFBundleExecutable: 'Arc',
  CFBundleIdentifier: config.identifier,
  CFBundleShortVersionString: config.version,
  CFBundleVersion: config.version,
})) {
  if (info[key] !== expected) throw new Error(`Built bundle ${key} is not ${expected}.`);
}
const executables = readdirSync(join(app, 'Contents/MacOS'));
if (executables.length !== 1 || executables[0] !== 'Arc')
  throw new Error('The bundle must contain only the Arc executable.');
if (!existsSync(join(app, 'Contents/Resources/icon.icns')))
  throw new Error('Arc app icon is missing.');
const signature = spawnSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', app], {
  stdio: 'inherit',
});
if (signature.status !== 0) throw new Error('The app signature did not verify.');
console.log(
  `Verified Arc ${config.version}: one executable, correct bundle identity and valid signature.`,
);
