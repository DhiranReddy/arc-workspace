/**
 * The story drawer must send only what changed.
 *
 * It used to send every field, so two people on one story -- one renaming it,
 * one repointing it -- lost the rename with no warning.
 */
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const settle = async () => {
  for (let turn = 0; turn < 6; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

const patched = () =>
  globalThis.fetch.mock.calls
    .filter(([, init]) => init?.method === 'PATCH')
    .map(([, init]) => JSON.parse(init.body));

let failNextIssueSave = false;

// Each test boots a fresh copy of the app, but toasts share one #toasts element.
// A previous copy's 7-second toast timer could repaint it mid-test and erase the
// newer message, so the clocks are faked (still moving) and drained between tests.
afterEach(() => {
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
});

beforeEach(async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  localStorage.clear();
  document.body.innerHTML = '';
  localStorage.setItem('aas_user', JSON.stringify({ id: 'u1', name: 'Ada' }));
  localStorage.setItem('aas_token', 'token');
  localStorage.setItem('aas_project', JSON.stringify({ id: 'p1', name: 'Atlas', key: 'ATL' }));
  localStorage.setItem(
    'aas_sprints',
    JSON.stringify([
      {
        id: 's1',
        name: 'S6',
        commitment: 20,
        status: 'Current',
        start: '2026-09-07',
        end: '2026-09-18',
      },
    ]),
  );
  failNextIssueSave = false;
  localStorage.setItem('aas_members', JSON.stringify([{ id: 'u1', name: 'Ada', focus: 'API' }]));
  localStorage.setItem(
    'aas_issues',
    JSON.stringify([
      {
        id: 'i1',
        sprintId: 's1',
        title: 'Shared story',
        description: 'As written',
        type: 'story',
        points: 5,
        status: 'todo',
        assignee: 'u1',
      },
    ]),
  );
  // The sync overwrites state from these replies, so /issues has to answer with
  // the story under test or it is gone before the drawer opens.
  const apiIssue = {
    id: 'i1',
    sprint_id: 's1',
    title: 'Shared story',
    description: 'As written',
    issue_type: 'story',
    story_points: 5,
    status: 'todo',
    assignee_id: 'u1',
    version: 3,
  };
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (path, init) => {
    const issueSaveFails = init?.method === 'PATCH' && failNextIssueSave;
    if (issueSaveFails) failNextIssueSave = false;
    return {
      ok: !issueSaveFails,
      status: issueSaveFails ? 503 : 200,
      json: async () => {
        if (issueSaveFails) return { detail: 'Story write unavailable' };
        if (init?.method === 'PATCH') return { ...apiIssue, version: 4 };
        if (String(path).endsWith('/issues')) return [apiIssue];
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
    };
  });
  // Without this the module is only booted once and later tests see a dead page.
  vi.resetModules();
  await import('../product.js');
  await settle();
  document.querySelector('[data-view="work"]').click();
  await settle();
  document.querySelector('.issue-card').click();
  await settle();
});

test('renaming a story sends the title and nothing else', async () => {
  document.querySelector('#issue-title').value = 'Renamed by the lead';
  document.querySelector('#save-issue').click();
  await settle();

  expect(patched()).toEqual([{ title: 'Renamed by the lead', expected_version: 3 }]);
});

test('a failed story save keeps the draft visible and the same edit can be retried', async () => {
  const title = document.querySelector('#issue-title');
  title.value = 'Draft survives a failed save';
  title.dispatchEvent(new Event('input', { bubbles: true }));
  failNextIssueSave = true;
  document.querySelector('#save-issue').click();
  await settle();

  expect(document.querySelector('#issue-title').value).toBe('Draft survives a failed save');
  expect(document.querySelector('#issue-drawer [role="alert"]').textContent).toContain(
    'Story write unavailable',
  );
  expect(document.querySelector('#save-issue').disabled).toBe(false);

  document.querySelector('#save-issue').click();
  await settle();

  expect(document.querySelector('#issue-drawer')).toBeNull();
  expect(patched()).toEqual([
    { title: 'Draft survives a failed save', expected_version: 3 },
    { title: 'Draft survives a failed save', expected_version: 3 },
  ]);
});

test('a saved story edit can be undone without overwriting a newer change', async () => {
  document.querySelector('#issue-title').value = 'Renamed by the lead';
  document.querySelector('#save-issue').click();
  await settle();
  document.querySelector('[data-undo]').click();
  await settle();

  expect(patched()).toEqual([
    { title: 'Renamed by the lead', expected_version: 3 },
    { title: 'Shared story', expected_version: 4 },
  ]);
  expect(document.body.textContent).toContain('Story changes undone.');
});

test('repointing sends only the points, leaving a concurrent rename alone', async () => {
  document.querySelector('#issue-points').value = '13';
  document.querySelector('#save-issue').click();
  await settle();

  expect(patched()).toEqual([{ story_points: 13, expected_version: 3 }]);
});

test('several edits at once are sent together', async () => {
  // A description is shown as read until someone chooses to edit it.
  expect(document.querySelector('.description-view').textContent).toContain('As written');
  document.querySelector('#edit-description').click();
  document.querySelector('#issue-description').value = 'Rewritten';
  document.querySelector('#issue-state').value = 'in_progress';
  document.querySelector('#save-issue').click();
  await settle();

  expect(patched()).toEqual([
    { description: 'Rewritten', column: 'in_progress', expected_version: 3 },
  ]);
});

test('saving without changing anything makes no request at all', async () => {
  document.querySelector('#save-issue').click();
  await settle();

  expect(patched()).toEqual([]);
  expect(document.querySelector('#issue-drawer')).toBeNull();
});

test('clearing the owner is sent, not treated as no change', async () => {
  document.querySelector('#issue-owner').value = '';
  document.querySelector('#save-issue').click();
  await settle();

  expect(patched()).toEqual([{ assignee_id: null, expected_version: 3 }]);
});

test('closing warns before discarding unsaved story edits', async () => {
  const title = document.querySelector('#issue-title');
  title.value = 'Still drafting';
  title.dispatchEvent(new Event('input', { bubbles: true }));

  expect(document.querySelector('.drawer-save-state').textContent).toBe('Unsaved changes');
  document.querySelector('#close-issue').click();
  await settle();
  expect(document.querySelector('#confirmation-title').textContent).toBe('Discard your changes?');
  document.querySelector('#confirmation-cancel').click();
  await settle();
  expect(document.querySelector('#issue-drawer')).not.toBeNull();

  document.querySelector('#close-issue').click();
  await settle();
  document.querySelector('#confirmation-accept').click();
  await settle();
  expect(document.querySelector('#issue-drawer')).toBeNull();
});
