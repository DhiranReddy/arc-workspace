/**
 * Text colours must clear WCAG AA against the surfaces they sit on.
 *
 * Read out of portal.css rather than hardcoded here, so changing a token is
 * what this checks. Every one of these was failing before: the muted greys at
 * 2.89:1 and the dark accent at 3.89:1, against a 4.5:1 requirement.
 */
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

// Read from the project root: vitest's transform does not give this module a
// file: URL, so import.meta.url cannot be resolved against.
const css = readFileSync('frontend/portal.css', 'utf8');

/** Tokens from `:root` (light) or from the prefers-color-scheme block (dark). */
const tokens = (theme) => {
  const start = theme === 'dark' ? css.indexOf('@media (prefers-color-scheme: dark)') : 0;
  const end = theme === 'dark' ? css.length : css.indexOf('@media (prefers-color-scheme: dark)');
  const found = {};
  for (const [, name, value] of css.slice(start, end).matchAll(/(--[\w-]+):\s*(#[0-9a-f]{6})/gi)) {
    found[name] = value;
  }
  return found;
};

const luminance = (hex) => {
  const channels = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const [r, g, b] = channels.map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

const contrast = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

// Which text token has to be readable on which surfaces.
const PAIRS = [
  ['--text', ['--bg', '--surface', '--surface-2', '--surface-3', '--surface-4']],
  ['--text-2', ['--bg', '--surface', '--surface-2', '--surface-3', '--surface-4']],
  ['--text-3', ['--bg', '--surface', '--surface-2', '--surface-3']],
  ['--accent', ['--surface', '--accent-soft']],
  ['--accent-text', ['--accent']],
  ['--risk', ['--surface', '--risk-soft']],
  ['--watch', ['--surface', '--watch-soft']],
  ['--good', ['--surface', '--good-soft']],
  ['--nav-text', ['--nav-bg', '--nav-hover']],
  ['--nav-text-2', ['--nav-bg', '--nav-hover']],
  ['--nav-active-text', ['--nav-active']],
  ['--mint-text', ['--mint-soft']],
  ['--accent-2', ['--surface', '--surface-2']],
  ['--ai', ['--surface', '--ai-soft', '--bg']],
  ['--ink-text', ['--ink']],
  ['--hero-text', ['--hero-bg', '--hero-bg-2']],
  ['--hero-text-2', ['--hero-bg', '--hero-bg-2']],
  ['--hero-accent', ['--hero-bg', '--hero-bg-2']],
];

for (const theme of ['light', 'dark']) {
  test(`${theme} text clears 4.5:1 on every surface it is used on`, () => {
    const t = { ...tokens('light'), ...(theme === 'dark' ? tokens('dark') : {}) };
    const failures = [];
    for (const [fg, backgrounds] of PAIRS) {
      for (const bg of backgrounds) {
        expect(t[fg], `${fg} is missing`).toBeDefined();
        expect(t[bg], `${bg} is missing`).toBeDefined();
        const ratio = contrast(t[fg], t[bg]);
        if (ratio < 4.5)
          failures.push(`${fg} (${t[fg]}) on ${bg} (${t[bg]}) = ${ratio.toFixed(2)}:1`);
      }
    }
    expect(failures).toEqual([]);
  });
}

test('the dark theme overrides the accent ink, since a light accent needs dark text', () => {
  const dark = tokens('dark');
  expect(dark['--accent-text']).toBeDefined();
  expect(contrast(dark['--accent-text'], dark['--accent'])).toBeGreaterThanOrEqual(4.5);
});
