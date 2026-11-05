import { beforeEach, expect, test, vi } from 'vitest';

const settle = async () => {
  for (let turn = 0; turn < 10; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

beforeEach(async () => {
  localStorage.clear();
  document.body.innerHTML = '';
  localStorage.setItem('aas_user', JSON.stringify({ id: 'u1', name: 'Ada' }));
  localStorage.setItem('aas_token', 'token');
  localStorage.setItem(
    'aas_project',
    JSON.stringify({ id: 'p1', name: 'Atlas', key: 'ATL', owner_id: 'u1' }),
  );
  localStorage.setItem('aas_view', JSON.stringify('overview'));
  let lostResponse = true;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (path, options) => {
    const url = String(path);
    if (url.endsWith('/projects/p1/sprints') && options?.method === 'POST') {
      if (lostResponse) {
        lostResponse = false;
        throw new TypeError('connection lost after commit');
      }
      return {
        ok: true,
        status: 201,
        headers: { get: () => null },
        json: async () => ({ id: 's1', ...JSON.parse(options.body) }),
      };
    }
    let body = [];
    if (url === '/auth/me') body = { id: 'u1', name: 'Ada' };
    else if (url.endsWith('/projects/p1')) body = { id: 'p1', name: 'Atlas', owner_id: 'u1' };
    else if (url.endsWith('/access')) body = { project_id: 'p1', roles: ['delivery_lead'] };
    else if (/summary|narrative|standup|history|notifications|inbox/.test(url)) body = null;
    return {
      ok: true,
      status: 200,
      headers: { get: () => null },
      json: async () => body,
    };
  });
  vi.resetModules();
  await import('../product.js');
  await settle();
});

test('sprint creation retries the frozen request after an uncertain network result', async () => {
  document.querySelector('#new-sprint').click();
  const form = document.querySelector('#modal-form');
  form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await settle();

  const button = document.querySelector('#modal-form [type="submit"]');
  expect(button.textContent).toContain('Check saved result / retry');
  expect(document.querySelector('[name="name"]').disabled).toBe(true);

  document.querySelector('#close-modal').click();
  expect(document.querySelector('#confirmation-description').textContent).toContain(
    'server may already have saved',
  );
  document.querySelector('#confirmation-cancel').click();
  expect(document.querySelector('#modal-form')).not.toBeNull();

  form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await settle();

  const writes = fetch.mock.calls.filter(([, options]) => options?.method === 'POST');
  expect(writes).toHaveLength(2);
  const [first, second] = writes.map(([, options]) => JSON.parse(options.body));
  expect(second).toEqual(first);
  expect(first.operation_id).toMatch(/^[0-9a-f-]{36}$/);
  expect(document.querySelector('#modal-form')).toBeNull();
});
