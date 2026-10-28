/**
 * A backlog story has to be editable where it sits.
 *
 * It was not: the backlog offered "To sprint" and "Delete" and nothing else, so
 * fixing a title or an estimate meant scheduling the story first -- and fifty
 * rows arriving from a CSV import could not be corrected at all. The drawer
 * already knew how to render one; nothing opened it.
 */
import { beforeEach, expect, test, vi } from 'vitest';

const settle = async () => {
  for (let turn = 0; turn < 6; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

const patched = () =>
  globalThis.fetch.mock.calls
    .filter(([, init]) => init?.method === 'PATCH')
    .map(([, init]) => JSON.parse(init.body));

beforeEach(async () => {
  localStorage.clear();
  document.body.innerHTML = '';
  localStorage.setItem('aas_user', JSON.stringify({ id: 'u1', name: 'Ada' }));
  localStorage.setItem('aas_token', 'token');
  localStorage.setItem('aas_project', JSON.stringify({ id: 'p1', name: 'Atlas', key: 'ATL' }));
  const waiting = {
    id: 'b1',
    sprint_id: null,
    title: 'Dispute handling',
    description: 'Imported, and the title is wrong',
    issue_type: 'story',
    story_points: 0,
    status: 'todo',
    assignee_id: null,
    checklist: [],
    version: 7,
  };
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (path, init) => ({
    ok: true,
    status: 200,
    json: async () => {
      if (init?.method === 'PATCH') {
        const body = JSON.parse(init.body);
        return { ...waiting, ...body, version: 8 };
      }
      if (init?.method === 'POST' && String(path).endsWith('/stories/draft'))
        return {
          acceptance: [
            'Returns a stable error after three retries',
            'Duplicate requests remain idempotent',
          ],
          generated_by: 'local-model',
        };
      if (String(path).includes('/backlog')) return [waiting];
      if (String(path).endsWith('/members')) {
        return [{ id: 'u1', name: 'Ada', capacity_hours_per_day: 8, skills: 'API' }];
      }
      if (String(path).endsWith('/sprints')) {
        return [
          {
            id: 's1',
            project_id: 'p1',
            name: 'S6',
            goal: '',
            start_date: '2026-09-07',
            end_date: '2026-09-18',
            committed_story_points: 20,
            closed_at: null,
          },
        ];
      }
      if (String(path).includes('/summary') || String(path).includes('/narrative')) return null;
      return [];
    },
  }));
  vi.resetModules();
  await import('../product.js');
  await settle();
  document.querySelector('[data-view="backlog"]').click();
  await settle();
});

test('a backlog story opens in the drawer', async () => {
  document.querySelector('[data-open-issue="b1"]').click();
  await settle();

  expect(document.querySelector('#issue-drawer')).not.toBeNull();
  expect(document.querySelector('#issue-title').value).toBe('Dispute handling');
});

test('editing one carries the version it was read at, so a concurrent edit is caught', async () => {
  document.querySelector('[data-open-issue="b1"]').click();
  await settle();
  document.querySelector('#issue-points').value = '5';
  document.querySelector('#save-issue').click();
  await settle();

  expect(patched()).toEqual([{ story_points: 5, expected_version: 7 }]);
});

test('its priority shows in the table, and a changed one is sent on its own', async () => {
  expect(document.querySelector('[data-issue="b1"] .priority').textContent).toBe('Medium');
  document.querySelector('[data-open-issue="b1"]').click();
  await settle();
  document.querySelector('#issue-priority').value = 'high';
  document.querySelector('#save-issue').click();
  await settle();

  expect(patched().at(-1)).toEqual({ priority: 'high', expected_version: 7 });
});

test('acceptance criteria are proposed first and saved only after explicit selection', async () => {
  document.querySelector('[data-open-issue="b1"]').click();
  await settle();
  document.querySelector('#acceptance-review').click();
  await settle();

  expect(patched()).toEqual([]);
  const proposal = document.querySelector('.acceptance-proposal');
  expect(proposal.textContent).toContain('Returns a stable error after three retries');
  expect(document.querySelector('.acceptance-quality').textContent).toContain(
    'does not silently rewrite scope',
  );
  document.querySelector('[data-acceptance-proposal="1"]').checked = false;
  document.querySelector('#acceptance-add').click();
  await settle();

  expect(patched()).toEqual([
    {
      checklist: [{ text: 'Returns a stable error after three retries' }],
      expected_version: 7,
    },
  ]);
});
