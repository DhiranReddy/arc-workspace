/**
 * A teammate's change repaints the page. It must not take away what someone
 * is in the middle of: the form they have open, or what they have typed into
 * a story and not yet saved.
 */
import { expect, test, vi } from 'vitest';

const settle = async () => {
  for (let turn = 0; turn < 8; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

test('a sync keeps an open form and unsaved typing', async () => {
  localStorage.setItem('aas_user', JSON.stringify({ id: 'u1', name: 'Ada' }));
  localStorage.setItem('aas_token', 'token');
  localStorage.setItem('aas_project', JSON.stringify({ id: 'p1', name: 'Atlas', key: 'ATL' }));
  localStorage.setItem('aas_view', JSON.stringify('backlog'));
  const story = {
    id: 'b1',
    sprint_id: null,
    title: 'Dispute handling',
    description: '',
    issue_type: 'story',
    story_points: 3,
    status: 'todo',
    assignee_id: null,
    blocked_by: [],
    version: 1,
    number: 1,
  };
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => ({
    ok: true,
    status: 200,
    headers: new Headers(),
    json: async () =>
      String(url).includes('/backlog')
        ? [story]
        : /summary|narrative|standup|history/.test(String(url))
          ? null
          : [],
  }));
  vi.resetModules();
  await import('../product.js');
  await settle();

  document.querySelector('[data-open-issue="b1"]').click();
  await settle();
  document.querySelector('#issue-description').value = 'Half written';
  document.querySelector('#new-backlog-issue').click();
  document.querySelector('#modal-form').elements.title.value = 'Also half written';

  document.dispatchEvent(new CustomEvent('aas:synced'));

  expect(document.querySelector('#issue-description').value).toBe('Half written');
  expect(document.querySelector('#modal-form').elements.title.value).toBe('Also half written');
  // Dismissing an edited form needs explicit approval and can be cancelled.
  document.querySelector('#close-modal').click();
  expect(document.querySelector('#confirmation')).not.toBeNull();
  document.querySelector('#confirmation-cancel').click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(document.querySelector('#modal-form').elements.title.value).toBe('Also half written');
  document.querySelector('#close-modal').click();
  document.querySelector('#confirmation-accept').click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(document.querySelector('#modal')).toBeNull();
});
