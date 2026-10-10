import { beforeEach, expect, test, vi } from 'vitest';

const settle = async () => {
  for (let turn = 0; turn < 12; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};
let current, result, fail, hold, release, state;
const requests = () =>
  fetch.mock.calls
    .filter(([path, init]) => init?.method === 'POST' && String(path).includes('/timer'))
    .map(([path, init]) => ({ path, body: JSON.parse(init.body) }));
const reply = (body, status = 200) => ({
  ok: status < 400,
  status,
  headers: new Headers(),
  json: async () => body,
});

beforeEach(async () => {
  localStorage.clear();
  document.body.innerHTML = '';
  localStorage.setItem('aas_user', JSON.stringify({ id: 'u1', name: 'Ada' }));
  localStorage.setItem('aas_token', 'token');
  localStorage.setItem('aas_project', JSON.stringify({ id: 'p1', name: 'Atlas', key: 'ATL' }));
  localStorage.setItem('aas_view', JSON.stringify('overview'));
  current = {
    project_id: 'p1',
    issue_id: 'i1',
    run_id: 'run-1',
    version: 1,
    label: 'ATL-1 Recovery',
    running: true,
    elapsed_seconds: 3600,
  };
  result = { logged_hours: 1, label: current.label };
  fail = hold = false;
  release = null;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (path, init) => {
    if (init?.method === 'POST' && String(path).includes('/timer')) {
      if (hold)
        await new Promise((resolve) => {
          release = resolve;
        });
      if (fail === 'conflict') {
        fail = false;
        current = { ...current, running: false, version: 2 };
        return reply({ detail: 'Your timer changed. Refresh and try again.' }, 409);
      }
      const response = String(path).endsWith('/stop')
        ? result
        : { ...current, running: false, version: current.version + 1 };
      current = String(path).endsWith('/stop') ? null : response;
      if (fail) {
        fail = false;
        throw new TypeError('Response lost after commit');
      }
      return reply(response);
    }
    if (String(path).endsWith('/timer')) return reply(current);
    if (String(path).endsWith('/sprints'))
      return reply([
        {
          id: 's1',
          name: 'S1',
          start_date: '2020-01-01',
          end_date: '2099-12-31',
          committed_story_points: 20,
        },
      ]);
    if (String(path).endsWith('/sprints/s1/issues'))
      return reply([
        {
          id: 'i1',
          sprint_id: 's1',
          title: 'Recovery',
          story_points: 3,
          status: 'todo',
          version: 1,
        },
      ]);
    if (/summary|narrative|standup|history|forecast/.test(String(path))) return reply(null);
    return reply([]);
  });
  vi.resetModules();
  await import('../product.js');
  ({ state } = await import('../modules/state.js'));
  await settle();
});

test('lost stop response freezes an exact retry and blocks duplicate pending clicks', async () => {
  fail = true;
  const button = document.querySelector('#timer-stop');
  button.click();
  button.click();
  await settle();
  expect(requests()).toHaveLength(1);
  expect(document.querySelector('#timer-stop').disabled).toBe(true);
  const saved = JSON.parse(localStorage.getItem('aas_timerRequest'));
  expect(saved.body).toEqual(requests()[0].body);
  expect(document.querySelector('#timer-retry').disabled).toBe(false);
  document.querySelector('#timer-retry').click();
  await settle();
  expect(requests()).toHaveLength(2);
  expect(requests()[1].body).toEqual(requests()[0].body);
  expect(state.timer).toBeNull();
  expect(state.timerRequest).toBeNull();
});

test('a known version conflict refreshes the timer and allows a fresh action', async () => {
  fail = 'conflict';
  document.querySelector('#timer-stop').click();
  await settle();
  expect(state.timer.version).toBe(2);
  expect(document.querySelector('#timer-toggle').getAttribute('aria-label')).toBe('Resume');
  expect(state.timerRequest).toBeNull();
  document.querySelector('#timer-stop').click();
  await settle();
  expect(requests()[1].body.expected_version).toBe(2);
  expect(requests()[1].body.operation_id).not.toBe(requests()[0].body.operation_id);
});

test('a delayed timer response cannot overwrite the workspace switched to meanwhile', async () => {
  hold = true;
  document.querySelector('#timer-toggle').click();
  await settle();
  expect(release).toBeTypeOf('function');
  const { resetWorkspace } = await import('../modules/state.js');
  resetWorkspace();
  state.project = { id: 'p2' };
  state.timer = { issue_id: 'other', run_id: 'other-run', version: 7 };
  release();
  await settle();
  expect(state.timer.run_id).toBe('other-run');
  expect(state.timerBusy).toBe(false);
  expect(state.timerRequest).toBeNull();
});
