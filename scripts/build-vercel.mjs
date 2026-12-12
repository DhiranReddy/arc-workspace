import { cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(new URL('../package.json', import.meta.url)));
const frontend = join(root, 'frontend');
const output = join(frontend, 'dist');

const origin = (value, label, { allowLocal = false } = {}) => {
  let url;
  try {
    url = new URL(value.includes('://') ? value : `https://${value}`);
  } catch {
    throw new Error(`${label} must be a credential-free HTTPS origin.`);
  }
  const localHttp =
    allowLocal &&
    url.protocol === 'http:' &&
    ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (
    (url.protocol !== 'https:' && !localHttp) ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  ) {
    throw new Error(`${label} must be a credential-free HTTPS origin without a path.`);
  }
  return url.origin;
};

const apiOrigin = origin(process.env.ARC_API_ORIGIN || '', 'ARC_API_ORIGIN', {
  allowLocal: true,
});
const siteAddress =
  process.env.ARC_SITE_ORIGIN ||
  process.env.VERCEL_PROJECT_PRODUCTION_URL ||
  process.env.VERCEL_URL ||
  '';
const siteOrigin = origin(siteAddress, 'ARC_SITE_ORIGIN');
const csp = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "form-action 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  `connect-src 'self' ${apiOrigin}`,
  "manifest-src 'self'",
  "worker-src 'self' blob:",
].join('; ');
const cspMeta = `<meta http-equiv="Content-Security-Policy" content="${csp.replaceAll('&', '&amp;').replaceAll('"', '&quot;')}" />`;

await rm(output, { recursive: true, force: true });
await mkdir(join(output, 'static'), { recursive: true });
for (const name of await readdir(frontend)) {
  if (
    ['dist', 'downloads.html', 'index.html', 'landing.html', 'privacy.html', 'terms.html', 'node_modules', 'tests'].includes(name)
  ) {
    continue;
  }
  await cp(join(frontend, name), join(output, 'static', name), { recursive: true });
}

const pages = [
  { source: 'landing.html', output: ['index.html', 'landing.html'] },
  { source: 'index.html', output: ['workspace.html'] },
  { source: 'downloads.html', output: ['downloads.html'] },
  { source: 'privacy.html', output: ['privacy.html'] },
  { source: 'terms.html', output: ['terms.html'] },
];

for (const { source, output: outputPages } of pages) {
  let html = await readFile(join(frontend, source), 'utf8');
  const canonicalPath = {
    'landing.html': '/',
    'downloads.html': '/download',
    'privacy.html': '/privacy',
    'terms.html': '/terms',
  }[source] ?? '';
  html = html
    .replaceAll('{{PUBLIC_ORIGIN}}', siteOrigin)
    .replaceAll('{{CANONICAL_URL}}', `${siteOrigin}${canonicalPath}`);
  html = html.replace('</head>', `${cspMeta}\n</head>`);
  if (source === 'index.html') html = html.replace('href="/docs"', `href="${apiOrigin}/docs"`);
  await Promise.all(outputPages.map((page) => writeFile(join(output, page), html, 'utf8')));
}

await writeFile(
  join(output, 'static/runtime-config.js'),
  `globalThis.ARC_CONFIG = Object.freeze(${JSON.stringify({ apiOrigin })});\n`,
  'utf8',
);
await writeFile(
  join(output, 'robots.txt'),
  `User-agent: *\nDisallow: /auth/\nDisallow: /projects/\nDisallow: /organizations/\nDisallow: /stories/\nSitemap: ${siteOrigin}/sitemap.xml\n`,
  'utf8',
);
await writeFile(
  join(output, 'sitemap.xml'),
  `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${siteOrigin}/</loc></url><url><loc>${siteOrigin}/download</loc></url><url><loc>${siteOrigin}/privacy</loc></url><url><loc>${siteOrigin}/terms</loc></url></urlset>`,
  'utf8',
);
console.log(`Built static Arc frontend for ${siteOrigin} with API ${apiOrigin}.`);
