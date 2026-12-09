/**
 * Pending invitations have to come from the server.
 *
 * They were pushed into this browser's state when an invite was sent and never
 * read back, so the count only ever went up: a lead on a second machine saw
 * none, an accepted invitation stayed "pending" for good, and the API's cancel
 * had nothing calling it. The first-run checklist ticked "Invite your team"
 * off the same local fiction.
 */
import { beforeEach, expect, test, vi } from 'vitest';

const settle = async () => {
  for (let turn = 0; turn < 6; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

const day = (offset) => new Date(Date.now() + offset * 86400000).toISOString();

const INVITATIONS = [
  { id: 'v1', email: 'new@example.com', status: 'pending', expires_at: day(5) },
  { id: 'v2', email: 'joined@example.com', status: 'accepted', expires_at: day(5) },
  { id: 'v3', email: 'stale@example.com', status: 'pending', expires_at: day(-2) },
];

beforeEach(async () => {
  localStorage.clear();
  document.body.innerHTML = '';
  localStorage.setItem('aas_user', JSON.stringify({ id: 'u1', name: 'Ada' }));
  localStorage.setItem('aas_token', 'token');
  // The lead is the owner here: only a lead may read or cancel invitations.
  localStorage.setItem(
    'aas_project',
    JSON.stringify({ id: 'p1', name: 'Atlas', key: 'ATL', owner_id: 'u1', lead_ids: [] }),
  );
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (path) => ({
    ok: true,
    status: 200,
    json: async () => {
      if (String(path).endsWith('/invitations')) return INVITATIONS;
      if (String(path).endsWith('/members')) {
        return [{ id: 'u1', name: 'Ada', capacity_hours_per_day: 8, skills: 'API' }];
      }
      if (String(path).includes('/summary') || String(path).includes('/narrative')) return null;
      return [];
    },
  }));
  vi.resetModules();
  await import('../product.js');
  await settle();
  document.querySelector('[data-view="team"]').click();
  await settle();
});

test('only the invitations still worth chasing are listed', () => {
  const listed = [...document.querySelectorAll('[data-cancel-invite]')].map(
    (button) => button.dataset.cancelInvite,
  );

  expect(listed).toEqual(['v1']);
  expect(document.body.textContent).toContain('new@example.com');
  expect(document.body.textContent).not.toContain('joined@example.com');
  expect(document.body.textContent).not.toContain('stale@example.com');
  expect(document.body.textContent).toContain('1 pending invitation');
});

test('cancelling one asks the server to delete it, once confirmed', async () => {
  document.querySelector('[data-cancel-invite="v1"]').click();
  await settle();
  const pending = globalThis.fetch.mock.calls.filter(([, init]) => init?.method === 'DELETE');
  expect(pending).toEqual([]);
  document.querySelector('#confirmation-accept').click();
  await settle();

  const deletes = globalThis.fetch.mock.calls.filter(([, init]) => init?.method === 'DELETE');
  expect(deletes.map(([url]) => url)).toEqual(['/projects/p1/invitations/v1']);
});
