import { beforeEach, expect, test, vi } from 'vitest';

const settle = async () => {
  for (let turn = 0; turn < 8; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

beforeEach(async () => {
  localStorage.clear();
  document.body.innerHTML = '';
  localStorage.setItem('aas_user', JSON.stringify({ id: 'u1', name: 'Ada' }));
  localStorage.setItem('aas_token', 'token');
  localStorage.setItem('aas_project', JSON.stringify({ id: 'p1', name: 'Atlas', key: 'ATL' }));
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (path) => {
    const url = String(path);
    const body = url.endsWith('/auth/2fa/setup')
      ? { secret: 'JBSWY3DPEHPK3PXP', link: 'javascript:alert(1)' }
      : url.endsWith('/auth/me')
        ? { id: 'u1', name: 'Ada', email_notifications: true }
        : [];
    return { ok: true, status: 200, json: async () => body };
  });
  vi.resetModules();
  await import('../product.js');
  await settle();
});

test('unsafe authenticator setup links never become clickable in account settings', async () => {
  document.querySelector('#account').click();
  document.querySelector('#two-factor-on').click();
  await settle();

  expect(document.querySelector('.two-factor-key')?.textContent).toBe('JBSW Y3DP EHPK 3PXP');
  expect(document.querySelector('#two-factor-area a')).toBeNull();
  expect(
    [...document.querySelectorAll('#two-factor-area a')].some((link) =>
      link.href.startsWith('javascript:'),
    ),
  ).toBe(false);
});
