import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const settle = async () => {
  for (let turn = 0; turn < 10; turn++) await new Promise((resolve) => setTimeout(resolve, 0));
};
const choosePhoto = () => {
  const input = document.querySelector('#avatar-file');
  Object.defineProperty(input, 'files', {
    value: [new File(['photo'], 'photo.png', { type: 'image/png' })],
  });
  input.dispatchEvent(new Event('change', { bubbles: true }));
};
const writes = () => fetch.mock.calls.filter(([, options]) => options?.method === 'PATCH');
let state, resetWorkspace, bitmap;

beforeEach(async () => {
  localStorage.clear();
  document.body.innerHTML = '';
  localStorage.setItem('aas_user', JSON.stringify({ id: 'u1', name: 'Ada' }));
  localStorage.setItem('aas_token', 'first-token');
  localStorage.setItem(
    'aas_project',
    JSON.stringify({ id: 'p1', name: 'Atlas', key: 'ATL', owner_id: 'u1' }),
  );
  localStorage.setItem('aas_view', JSON.stringify('settings'));
  const member = {
    id: 'u1',
    name: 'Ada',
    title: 'Engineer',
    avatar: '',
    capacity_hours_per_day: 8,
  };
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, options) => {
    let body = [];
    if (String(url).endsWith('/members')) body = [member];
    else if (options?.method === 'PATCH') body = { ...member, ...JSON.parse(options.body) };
    else if (/summary|narrative|standup|history|sprints$/.test(String(url))) body = null;
    return { ok: true, status: 200, json: async () => body };
  });
  bitmap = { width: 400, height: 400, close: vi.fn() };
  vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue(bitmap));
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: vi.fn() });
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/webp;base64,YQ==');
  vi.resetModules();
  await import('../product.js');
  ({ state, resetWorkspace } = await import('../modules/state.js'));
  await settle();
});
afterEach(() => {
  resetWorkspace();
  vi.unstubAllGlobals();
});

test('photo preparation cannot cross account or workspace boundaries', async () => {
  let finish;
  createImageBitmap.mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  choosePhoto();
  expect(document.querySelector('#avatar-file').disabled).toBe(true);
  resetWorkspace();
  state.user = { id: 'u2', name: 'Grace' };
  state.token = 'second-token';
  state.project = { id: 'p2', name: 'Next' };
  finish(bitmap);
  await settle();
  expect(writes()).toEqual([]);
  expect(bitmap.close).toHaveBeenCalledTimes(1);
  expect(state.profileError).toBe('');
});

test('a failed save preserves a title draft and allows selecting the same photo again', async () => {
  document.querySelector('#title-text').value = 'My unsaved title';
  document.querySelector('#title-text').dispatchEvent(new Event('input', { bubbles: true }));
  const original = fetch.getMockImplementation();
  fetch.mockImplementation(async (url, options) => {
    if (options?.method === 'PATCH') throw new TypeError('offline');
    return original(url, options);
  });
  choosePhoto();
  await settle();
  expect(document.querySelector('#profile-save-status').textContent).toContain('Could not confirm');
  expect(document.querySelector('#title-text').value).toBe('My unsaved title');
  expect(document.querySelector('#avatar-file').disabled).toBe(false);
  expect(writes()).toHaveLength(1);
  fetch.mockImplementation(original);
  choosePhoto();
  await settle();
  expect(writes()).toHaveLength(2);
  expect(writes()[1][0]).toBe('/projects/p1/members/u1');
  expect(new Headers(writes()[1][1].headers).get('Authorization')).toBe('Bearer first-token');
  expect(state.profileError).toBe('');
});

test('double submissions are blocked across rerenders', async () => {
  let finish;
  createImageBitmap.mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  choosePhoto();
  choosePhoto();
  document
    .querySelector('#title-form')
    .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  expect(createImageBitmap).toHaveBeenCalledTimes(1);
  finish(bitmap);
  await settle();
  expect(writes()).toHaveLength(1);
  expect(state.profileRequest).toBeNull();
});

test('a late save response cannot update or clear the next workspace', async () => {
  const original = fetch.getMockImplementation();
  let finish, signal;
  fetch.mockImplementation((url, options) => {
    if (options?.method === 'PATCH') {
      signal = options.signal;
      return new Promise((resolve) => {
        finish = resolve;
      });
    }
    return original(url, options);
  });
  choosePhoto();
  await settle();
  expect(writes()).toHaveLength(1);
  resetWorkspace();
  state.user = { id: 'u2', name: 'Grace' };
  state.token = 'second-token';
  state.project = { id: 'p2', name: 'Next' };
  state.members = [{ id: 'u2', title: 'Keep this profile', avatar: '' }];
  const next = new AbortController();
  state.profileRequest = next;
  finish({ ok: true, status: 200, json: async () => ({ avatar: 'old-photo' }) });
  await settle();
  expect(signal.aborted).toBe(true);
  expect(state.members).toEqual([{ id: 'u2', title: 'Keep this profile', avatar: '' }]);
  expect(state.profileRequest).toBe(next);
});
