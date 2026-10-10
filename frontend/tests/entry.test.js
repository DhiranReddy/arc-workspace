import { afterEach, expect, test } from 'vitest';
import { consumeEntryEmail, emailProfile, entryShell } from '../modules/entry.js';

afterEach(() => history.replaceState({}, '', '/'));

test('recognizes personal and work email without treating either as membership', () => {
  expect(emailProfile(' Ada@GMAIL.com ')).toEqual({
    email: 'ada@gmail.com',
    domain: 'gmail.com',
    personal: true,
  });
  expect(emailProfile('ada+arc@company.com')).toEqual({
    email: 'ada+arc@company.com',
    domain: 'company.com',
    personal: false,
  });
  expect(emailProfile('ada@company.com.attacker.net').domain).toBe('company.com.attacker.net');
  for (const value of [
    '',
    'gmail.com',
    'a@@gmail.com',
    'a@-bad.com',
    'a@bad-.com',
    'a b@gmail.com',
    'a@company.com/path',
  ])
    expect(emailProfile(value)).toBeNull();
});

test('consumes a one-time desktop email without leaking it to the server query', () => {
  history.replaceState({}, '', '/?keep=1#arc-email=ada%2Barc%40gmail.com');
  expect(consumeEntryEmail()).toBe('ada+arc@gmail.com');
  expect(location.hash).toBe('');
  expect(location.search).toBe('?keep=1');
  expect(consumeEntryEmail()).toBe('');
});

test('invalid email handoffs are erased, unrelated fragments are preserved', () => {
  history.replaceState({}, '', '/#arc-email=not-an-email');
  expect(consumeEntryEmail()).toBe('');
  expect(location.hash).toBe('');
  history.replaceState({}, '', '/#some-link');
  expect(consumeEntryEmail()).toBe('');
  expect(location.hash).toBe('#some-link');
});

test('native and web use the same entry frame with correctly resolved brand assets', () => {
  const web = entryShell('<h1>Welcome</h1>');
  const native = entryShell('<h1>Welcome</h1>', { native: true });
  expect(web).toContain('src="/static/arc-mark.svg"');
  expect(native).toContain('src="arc-mark.svg"');
  expect(native).toContain('Desktop');
  expect(
    web
      .replace('/static/arc-mark.svg', 'arc-mark.svg')
      .replace('href="/"', 'href="index.html"')
      .replace('Workspace', 'Desktop'),
  ).toBe(native);
});
