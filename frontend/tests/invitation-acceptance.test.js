import { afterEach, beforeEach, expect, test, vi } from 'vitest';

let state, accept;
const settle = async () => {
  for (let i = 0; i < 8; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};
const reply = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });

beforeEach(async () => {
  localStorage.clear();
  history.replaceState({}, '', '/invitations/inv1/accept');
  localStorage.setItem(
    'aas_user',
    JSON.stringify({ id: 'u1', name: 'Ada', email: 'ada@example.com' }),
  );
  localStorage.setItem('aas_token', 't1');
  accept = vi.fn(async () =>
    reply({ id: 'p1', name: 'Atlas', member_ids: ['u1'], owner_id: 'u1' }),
  );
  vi.spyOn(globalThis, 'fetch').mockImplementation((path, options) => {
    if (path === '/invitations/inv1/accept') return accept(path, options);
    return Promise.resolve(reply(path === '/auth/providers' ? { providers: [] } : []));
  });
  vi.resetModules();
  await import('../product.js');
  ({ state } = await import('../modules/state.js'));
  await settle();
});
afterEach(() => history.replaceState({}, '', '/'));

test('joining is single-flight, authenticated, and clears the invitation after confirmation', async () => {
  let finish;
  accept.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  document.querySelector('#accept-invite').click();
  const pending = document.querySelector('#accept-invite');
  expect(pending.disabled).toBe(true);
  pending.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  expect(accept).toHaveBeenCalledOnce();
  expect(new Headers(accept.mock.calls[0][1].headers).get('Authorization')).toBe('Bearer t1');
  finish(reply({ id: 'p1', name: 'Atlas', member_ids: ['u1'], owner_id: 'u1' }));
  await settle();
  expect(state.project.id).toBe('p1');
  expect(state.inviteId).toBe('');
  expect(location.pathname).toBe('/app');
});

test('a wrong-account error stays visible, focused and retryable on the invitation page', async () => {
  accept.mockResolvedValue(reply({ detail: 'This invitation belongs to another email' }, 403));
  document.querySelector('#accept-invite').click();
  await settle();
  expect(state.inviteId).toBe('inv1');
  expect(document.querySelector('#invitation-error').textContent).toContain('another email');
  expect(document.activeElement.id).toBe('invitation-error');
  expect(document.querySelector('#accept-invite').disabled).toBe(false);
});

test('a network rejection is contained and leaves the invitation available', async () => {
  accept.mockRejectedValue(new TypeError('Failed to fetch'));
  document.querySelector('#accept-invite').click();
  await settle();
  expect(state.inviteId).toBe('inv1');
  expect(state.inviteRequest).toBeNull();
  expect(document.querySelector('#invitation-error').textContent).toContain('Could not confirm');
});

test('declining ignores a late acceptance response and opens setup over the workspace', async () => {
  let finish;
  accept.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  document.querySelector('#accept-invite').click();
  document.querySelector('#decline-invite').click();
  expect(document.querySelector('#accept-invite')).toBeNull();
  expect(document.querySelector('.app')).not.toBeNull();
  expect(document.querySelector('#modal')).not.toBeNull();
  finish(reply({ id: 'old', name: 'Late result', member_ids: ['u1'] }));
  await settle();
  expect(state.project).toBeNull();
});

test('account switching keeps the invitation but rejects the old account response', async () => {
  let finish;
  accept.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  document.querySelector('#accept-invite').click();
  document.querySelector('#invitation-switch-account').click();
  finish(reply({ id: 'old', member_ids: ['u1'] }));
  await settle();
  expect(state.token).toBe('');
  expect(state.project).toBeNull();
  expect(state.inviteId).toBe('inv1');
  expect(document.querySelector('#auth-form')).not.toBeNull();
});
