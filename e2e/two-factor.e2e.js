import { createHmac } from 'node:crypto';
import { expect, test } from '@playwright/test';

/** A code as an authenticator app computes it (RFC 6238). */
const code = (secret, at = Date.now()) => {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const char of secret.replace(/=+$/, ''))
    bits += alphabet.indexOf(char).toString(2).padStart(5, '0');
  const key = Buffer.from(bits.match(/.{8}/g).map((byte) => parseInt(byte, 2)));
  const step = Buffer.alloc(8);
  step.writeBigUInt64BE(BigInt(Math.floor(at / 30000)));
  const digest = createHmac('sha1', key).update(step).digest();
  const offset = digest[digest.length - 1] & 15;
  return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1e6).padStart(6, '0');
};

test('with two-step sign-in on, the password leads to the code, and the code signs in', async ({
  page,
  request,
}) => {
  const email = `grace-${Date.now()}@example.com`;
  const signup = await (
    await request.post('/auth/signup', {
      data: { name: 'Grace Hopper', email, password: 'correct horse battery' },
    })
  ).json();
  const auth = { Authorization: `Bearer ${signup.access_token}` };
  const { secret } = await (await request.post('/auth/2fa/setup', { headers: auth })).json();
  await request.post('/auth/2fa/enable', {
    headers: auth,
    data: { code: code(secret, Date.now() - 30000), password: 'correct horse battery' },
  });

  await page.goto('/login');
  await page.getByLabel('Email address').fill(email);
  await page.getByRole('button', { name: 'Continue with email' }).click();
  await page.getByLabel('Password', { exact: true }).fill('correct horse battery');
  await page.locator('.auth-submit').click();
  await expect(page.getByRole('heading', { name: 'Enter your code.' })).toBeVisible();
  await page.getByLabel('Verification code', { exact: true }).fill('000000');
  await page.locator('.auth-submit').click();
  await expect(page.locator('#auth-error')).toContainText('not right');
  await page.getByLabel('Verification code', { exact: true }).fill(code(secret));
  await page.locator('.auth-submit').click();
  await expect(page.locator('#auth-form')).toHaveCount(0);
});
