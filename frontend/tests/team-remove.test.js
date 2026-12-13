/**
 * Taking someone off the project needs a button.
 *
 * The endpoint was there and careful -- it unassigns their open work and drops
 * their lead role -- but nothing in the product called it, so when a person
 * actually left they kept counting toward sprint capacity and kept being
 * emailed work. The owner alone gets the button; the owner cannot remove
 * themselves, which is what handing the project over is for.
 */
import { beforeEach, expect, test, vi } from 'vitest';

const settle = async () => {
  for (let turn = 0; turn < 6; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

const MEMBERS = [
  { id: 'u1', name: 'Ada', capacity_hours_per_day: 8, skills: 'API' },
  { id: 'u2', name: 'Grace', capacity_hours_per_day: 8, skills: 'iOS' },
];

const open = async (project) => {
  localStorage.clear();
  document.body.innerHTML = '';
  localStorage.setItem('aas_user', JSON.stringify({ id: 'u1', name: 'Ada' }));
  localStorage.setItem('aas_token', 'token');
  localStorage.setItem('aas_project', JSON.stringify(project));
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (path) => ({
    ok: true,
    status: 200,
    json: async () => {
      if (String(path).endsWith('/members')) return MEMBERS;
      if (String(path).includes('/summary') || String(path).includes('/narrative')) return null;
      return [];
    },
  }));
  vi.resetModules();
  await import('../product.js');
  await settle();
  document.querySelector('[data-view="team"]').click();
  await settle();
};

beforeEach(() => open({ id: 'p1', name: 'Atlas', key: 'ATL', owner_id: 'u1', lead_ids: [] }));

test('the owner can remove a teammate, but never themselves', () => {
  const removable = [...document.querySelectorAll('[data-remove-member]')].map(
    (button) => button.dataset.removeMember,
  );

  expect(removable).toEqual(['u2']);
});

test('a lead who is not the owner gets no remove button', async () => {
  await open({ id: 'p1', name: 'Atlas', key: 'ATL', owner_id: 'u9', lead_ids: ['u1'] });

  expect(document.querySelectorAll('[data-remove-member]')).toHaveLength(0);
});

test('removing asks first, and does nothing if the answer is no', async () => {
  document.querySelector('[data-remove-member="u2"]').click();
  await settle();

  expect(document.querySelector('#confirmation-title').textContent).toContain('Take');
  document.querySelector('#confirmation-cancel').click();
  await settle();
  expect(globalThis.fetch.mock.calls.filter(([, init]) => init?.method === 'DELETE')).toEqual([]);
});

test('confirming sends the delete for that person', async () => {
  document.querySelector('[data-remove-member="u2"]').click();
  await settle();
  document.querySelector('#confirmation-accept').click();
  await settle();

  const deletes = globalThis.fetch.mock.calls.filter(([, init]) => init?.method === 'DELETE');
  expect(deletes.map(([url]) => url)).toEqual(['/projects/p1/members/u2']);
});

test('a teammate’s open profile editor stays open through a background refresh', async () => {
  const editor = document.querySelector('details.team-edit');
  editor.open = true;
  document.dispatchEvent(new CustomEvent('aas:synced'));
  await settle();
  expect(document.getElementById(editor.id)?.open).toBe(true);
});

test('skills typed into a teammate’s editor survive a background refresh', async () => {
  const editor = document.querySelector('details.team-edit');
  editor.open = true;
  const skills = editor.querySelector('[data-field="skills"]');
  skills.value = 'Payments, receipts';
  document.dispatchEvent(new CustomEvent('aas:synced'));
  await settle();
  expect(document.getElementById(skills.id)?.value).toBe('Payments, receipts');
});
