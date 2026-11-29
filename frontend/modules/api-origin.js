export const apiUrl = (path) => {
  const origin = globalThis.ARC_CONFIG?.apiOrigin || '';
  if (!origin) return path;
  const base = new URL(origin);
  const target = new URL(path, base);
  if (target.origin !== base.origin)
    throw new TypeError('API paths must stay on the configured origin.');
  return target.href;
};
