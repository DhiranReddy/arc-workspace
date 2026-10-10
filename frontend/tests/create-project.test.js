import { expect, test, vi } from 'vitest';

const settle = async () => {
  for (let turn = 0; turn < 10; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

test('creating the first project commits its deliberate workspace change', async () => {
  localStorage.clear();
  document.body.innerHTML = '';
  let projects = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, options = {}) => {
    const path = String(url);
    let body = [];
    if (path === '/auth/login')
      body = { access_token: 'token', user: { id: 'u1', name: 'Ada', email: 'ada@example.com' } };
    else if (path === '/projects' && options.method === 'POST') {
      body = { id: 'p1', owner_id: 'u1', member_ids: ['u1'], ...JSON.parse(options.body) };
      projects = [body];
    } else if (path === '/projects') body = projects;
    else if (/summary|narrative|standup|history|forecast/.test(path)) body = null;
    return { ok: true, status: 200, headers: new Headers(), json: async () => body };
  });
  vi.resetModules();
  await import('../product.js');
  await settle();
  document.querySelector('[name="email"]').value = 'ada@example.com';
  document.querySelector('#auth-form').dispatchEvent(new Event('submit', { cancelable: true }));
  document.querySelector('[name="password"]').value = 'correct horse battery';
  document.querySelector('#auth-form').dispatchEvent(new Event('submit', { cancelable: true }));
  await settle();
  const form = document.querySelector('#modal-form');
  form.elements.name.value = 'A deliberate workspace';
  form.elements.key.value = 'ARC';
  form.dispatchEvent(new Event('submit', { cancelable: true }));
  await settle();
  expect(JSON.parse(localStorage.getItem('aas_project'))).toMatchObject({
    id: 'p1',
    name: 'A deliberate workspace',
  });
  expect(document.querySelector('#modal')).toBeNull();
  expect(document.querySelector('.project-name b').textContent).toBe('A deliberate workspace');
});
