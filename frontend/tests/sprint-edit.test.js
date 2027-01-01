import { beforeEach, expect, test, vi } from 'vitest';

const settle = async () => {
  for (let step = 0; step < 10; step++) await new Promise((resolve) => setTimeout(resolve, 0));
};
let sprint, rejectRead;
const writes = () => fetch.mock.calls.filter(([, options]) => options?.method === 'PATCH');
const save = () =>
  document
    .querySelector('#modal-form')
    .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));

beforeEach(async () => {
  localStorage.clear();
  document.body.innerHTML = '';
  localStorage.setItem('aas_user', JSON.stringify({ id: 'u1', name: 'Ada' }));
  localStorage.setItem('aas_token', 'token');
  localStorage.setItem(
    'aas_project',
    JSON.stringify({ id: 'p1', name: 'Atlas', key: 'ATL', owner_id: 'u1' }),
  );
  localStorage.setItem('aas_view', JSON.stringify('sprints'));
  sprint = {
    id: 's1',
    project_id: 'p1',
    name: 'Sprint',
    goal: 'Original',
    start_date: '2026-10-05',
    end_date: '2026-10-16',
    committed_story_points: 20,
    version: 1,
  };
  rejectRead = false;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, options) => {
    let body = [],
      status = 200;
    if (String(url) === '/projects/p1/sprints/s1') {
      if (options?.method === 'PATCH') {
        const { expected_version, ...changes } = JSON.parse(options.body);
        if (expected_version !== sprint.version || sprint.closed_at) {
          status = 409;
          body = { detail: 'The sprint changed' };
        } else {
          sprint = { ...sprint, ...changes, version: sprint.version + 1 };
          body = sprint;
        }
      } else if (rejectRead) {
        status = 503;
        body = { detail: 'Unavailable' };
      } else body = sprint;
    } else if (String(url).endsWith('/sprints')) body = [sprint];
    else if (/summary|narrative|standup|history/.test(String(url))) body = null;
    return { ok: status < 400, status, json: async () => body };
  });
  vi.resetModules();
  (await import('../modules/state.js')).state.year = 2026; // the year of this file's sprints
  await import('../product.js');
  await settle();
  document.querySelector('[data-edit-sprint="s1"]').click();
});

test('a conflict preserves the draft and requires an explicit reviewed version before saving', async () => {
  document.querySelector('[name="goal"]').value = 'My draft';
  sprint = { ...sprint, goal: 'Teammate goal', version: 2 };
  save();
  await settle();
  expect(JSON.parse(writes()[0][1].body).expected_version).toBe(1);
  expect(document.querySelector('[name="goal"]').value).toBe('My draft');
  expect(document.querySelector('#sprint-edit-conflict').textContent).toContain('Teammate goal');
  save();
  await settle();
  expect(sprint.goal).toBe('Teammate goal');
  document.querySelector('#sprint-keep-draft').click();
  save();
  await settle();
  expect(JSON.parse(writes().at(-1)[1].body).expected_version).toBe(2);
  expect(sprint.goal).toBe('My draft');
  expect(document.querySelector('#modal-form')).toBeNull();
});

test('a failed conflict read leaves the original version and draft safe for retry', async () => {
  document.querySelector('[name="goal"]').value = 'My draft';
  sprint = { ...sprint, version: 2 };
  rejectRead = true;
  save();
  await settle();
  expect(document.querySelector('#modal-error').textContent).toContain('could not be loaded');
  expect(document.querySelector('[name="goal"]').value).toBe('My draft');
  rejectRead = false;
  save();
  await settle();
  expect(writes().every(([, options]) => JSON.parse(options.body).expected_version === 1)).toBe(
    true,
  );
  expect(document.querySelector('#sprint-keep-draft')).not.toBeNull();
});

test('a sprint closed during editing has no overwrite control', async () => {
  sprint = { ...sprint, version: 2, closed_at: '2026-10-16T12:00:00Z' };
  save();
  await settle();
  expect(document.querySelector('#sprint-edit-conflict').textContent).toContain('closed');
  expect(document.querySelector('#sprint-keep-draft')).toBeNull();
});

test('another change after review conflicts again without overwriting it', async () => {
  document.querySelector('[name="goal"]').value = 'My draft';
  sprint = { ...sprint, goal: 'First update', version: 2 };
  save();
  await settle();
  document.querySelector('#sprint-keep-draft').click();
  expect(document.activeElement.type).toBe('submit');
  sprint = { ...sprint, goal: 'Second update', version: 3 };
  save();
  await settle();
  expect(document.querySelector('#sprint-edit-conflict').textContent).toContain('Second update');
  expect(document.querySelector('[name="goal"]').value).toBe('My draft');
  expect(sprint.goal).toBe('Second update');
});
