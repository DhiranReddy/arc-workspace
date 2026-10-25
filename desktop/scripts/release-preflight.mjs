import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertArcIdentity } from './packaging.mjs';

const desktop = dirname(fileURLToPath(new URL('../package.json', import.meta.url)));
const native = join(desktop, 'src-tauri');
const config = JSON.parse(readFileSync(join(native, 'tauri.conf.json'), 'utf8'));
const cargo = readFileSync(join(native, 'Cargo.toml'), 'utf8');
const workspace = JSON.parse(readFileSync(join(desktop, 'workspaces.json'), 'utf8'));

assertArcIdentity(config, cargo);

const endpoint = config.plugins?.updater?.endpoints?.[0];
if (!endpoint || new URL(endpoint).protocol !== 'https:') {
  throw new Error('The desktop updater must use an HTTPS endpoint.');
}
const publicKey = Buffer.from(config.plugins?.updater?.pubkey || '', 'base64').toString('utf8');
if (!publicKey.includes('minisign public key')) {
  throw new Error('The desktop updater public key is missing or malformed.');
}
if (!config.app?.security?.csp || config.app.security.csp.includes('script-src *')) {
  throw new Error('The bundled desktop page must have a restrictive content security policy.');
}

const tag = process.env.ARC_RELEASE_TAG || process.argv[2] || '';
if (tag) {
  const expected = `desktop-v${config.version}`;
  if (tag !== expected) throw new Error(`Release tag must be ${expected}, not ${tag}.`);
  const addresses = [workspace.default, ...Object.values(workspace.domains || {})].filter(Boolean);
  if (!addresses.some((address) => new URL(address).protocol === 'https:')) {
    throw new Error(
      'Configure an HTTPS production workspace before creating a desktop release tag.',
    );
  }
}

console.log(`Arc ${config.version} desktop release configuration is valid.`);
