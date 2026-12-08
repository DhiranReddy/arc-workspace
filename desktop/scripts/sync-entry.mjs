import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

// Generate, never hand-maintain, native copies of the web design system.
const source = new URL('../../frontend/', import.meta.url);
const target = new URL('../connect/', import.meta.url);
const check = process.argv.includes('--check');
if (!check) mkdirSync(new URL('fonts/', target), { recursive: true });
const sync = (name, contents) => {
  const output = new URL(name, target);
  const current = existsSync(output) && readFileSync(output).equals(Buffer.from(contents));
  if (check) {
    if (!current)
      throw new Error(`Native design is stale: ${name}. Run npm run sync:design in desktop/.`);
  } else if (!current) writeFileSync(output, contents);
};
for (const [from, to] of [
  ['entry.css', 'entry.css'],
  ['modules/entry.js', 'entry.js'],
  ['arc-mark.svg', 'arc-mark.svg'],
  ['fonts/PlusJakartaSans-Variable-latin.woff2', 'fonts/PlusJakartaSans-Variable-latin.woff2'],
  ['fonts/PlusJakartaSans-OFL.txt', 'fonts/PlusJakartaSans-OFL.txt'],
])
  sync(to, readFileSync(new URL(from, source)));
// Windows checkouts may convert line endings to CRLF.
const css = readFileSync(new URL('portal.css', source), 'utf8').replace(/\r\n/g, '\n');
const end = css.indexOf('\n*,\n*::before,');
if (end < 0) throw new Error('Could not locate the shared design tokens in portal.css');
sync('design-tokens.css', css.slice(0, end));

const directory = JSON.parse(readFileSync(new URL('../workspaces.json', import.meta.url), 'utf8'));
for (const address of [directory.default, ...Object.values(directory.domains || {})].filter(
  Boolean,
)) {
  const url = new URL(address);
  if (
    url.username ||
    url.password ||
    (url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))
  )
    throw new Error(
      'Configured workspaces must use HTTPS (HTTP is allowed only for local installations) and cannot contain credentials.',
    );
}
