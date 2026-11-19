import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const desktop = dirname(fileURLToPath(new URL('../package.json', import.meta.url)));
const target = process.env.ARC_WORKSPACE_FILE || join(desktop, 'workspaces.json');
const release = process.argv.includes('--release');
const defaultWorkspace = process.env.ARC_WORKSPACE_URL || '';
const rawDomains = process.env.ARC_WORKSPACE_DOMAINS || '{}';

const validWorkspace = (value) => {
  const url = new URL(value);
  return url.protocol === 'https:' && !url.username && !url.password && url.pathname === '/';
};

if (!defaultWorkspace && !release) process.exit(0);
if (!defaultWorkspace) {
  throw new Error('ARC_WORKSPACE_URL is required when preparing a tagged desktop release.');
}
if (!validWorkspace(defaultWorkspace)) {
  throw new Error('ARC_WORKSPACE_URL must be one credential-free HTTPS origin with no path.');
}

let domains;
try {
  domains = JSON.parse(rawDomains);
} catch {
  throw new Error('ARC_WORKSPACE_DOMAINS must be a JSON object of exact email domains to HTTPS origins.');
}
if (!domains || Array.isArray(domains) || typeof domains !== 'object') {
  throw new Error('ARC_WORKSPACE_DOMAINS must be a JSON object.');
}
for (const [domain, address] of Object.entries(domains)) {
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9-]+)+$/i.test(domain)) {
    throw new Error(`Invalid workspace email domain: ${domain}`);
  }
  if (typeof address !== 'string' || !validWorkspace(address)) {
    throw new Error(`Workspace for ${domain} must be one credential-free HTTPS origin with no path.`);
  }
}

writeFileSync(
  target,
  `${JSON.stringify({ default: defaultWorkspace, domains }, null, 2)}\n`,
  'utf8',
);
console.log(`Configured desktop discovery for ${Object.keys(domains).length + 1} workspace origin(s).`);
