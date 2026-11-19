import { expect, test } from 'vitest';

import { safeAuthenticatorUrl } from '../modules/format.js';

const valid = 'otpauth://totp/Arc%3Aada%40example.com?secret=JBSWY3DPEHPK3PXP&issuer=Arc';

test('authenticator handoff accepts the generated Arc TOTP URI', () => {
  expect(safeAuthenticatorUrl(valid)).toBe(valid);
});

test.each([
  'javascript:alert(document.domain)',
  'https://example.com/collect?secret=JBSWY3DPEHPK3PXP&issuer=Arc',
  'otpauth://hotp/Arc%3Aada%40example.com?secret=JBSWY3DPEHPK3PXP&issuer=Arc',
  'otpauth://totp/Arc%3Aada%40example.com?secret=bad&issuer=Arc',
  'otpauth://totp/Arc%3Aada%40example.com?secret=JBSWY3DPEHPK3PXP&issuer=Other',
  'otpauth://totp/Arc%3Aada%40example.com?secret=JBSWY3DPEHPK3PXP&issuer=Arc&redirect=https://example.com',
  'otpauth://totp/Arc%3Aada%40example.com?secret=JBSWY3DPEHPK3PXP&secret=AAAAAAAAAAAAAAAA&issuer=Arc',
  'otpauth://totp/Arc%3Aada%40example.com?secret=JBSWY3DPEHPK3PXP&issuer=Arc&algorithm=MD5',
  'otpauth://totp:secret@Arc%3Aada%40example.com?secret=JBSWY3DPEHPK3PXP&issuer=Arc',
])('rejects an unsafe or malformed authenticator URI: %s', (url) => {
  expect(safeAuthenticatorUrl(url)).toBe('');
});
