/**
 * Settings: a lead chooses rules only for the project, and anyone signs their
 * other devices out, one or all.
 */
import { beforeAll, beforeEach, expect, test, vi } from 'vitest';

const settle = async () => {
  for (let turn = 0; turn < 8; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

const sent = (method) =>
  globalThis.fetch.mock.calls
    .filter(([, init]) => init?.method === method)
    .map(([path, init]) => [String(path), init.body ? JSON.parse(init.body) : null]);

const mockApi = () =>
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (path, init) => {
    const url = String(path);
    let body = [];
    if (url.endsWith('/ai'))
      body = {
        model: 'claude-opus-5',
        configured: true,
        use_model: true,
        used: 4,
        limit: 30,
        window_seconds: 60,
        store: 'MongoDB',
        health: {
          calls: 5,
          successes: 4,
          fallbacks: 1,
          average_latency_ms: 820,
          last_call_at: '2026-09-20T10:00:00Z',
          scope: 'since server start',
        },
      };
    else if (url.endsWith('/auth/me/sessions'))
      body = [
        { id: 's1', device: 'Chrome on macOS', created_at: '2026-09-20T10:00:00Z', current: true },
        {
          id: 's2',
          device: 'Safari on iPhone',
          created_at: '2026-09-18T10:00:00Z',
          current: false,
        },
        {
          id: 's3',
          device: 'Firefox on Linux',
          created_at: '2026-09-10T10:00:00Z',
          current: false,
        },
      ];
    else if (url.endsWith('/projects/p1') && init?.method === 'PATCH')
      body = { id: 'p1', name: 'Atlas', key: 'ATL', owner_id: 'u1', ...JSON.parse(init.body) };
    else if (/summary|narrative|standup|history|sprints$/.test(url)) body = null;
    return { ok: true, status: init?.method === 'DELETE' ? 204 : 200, json: async () => body };
  });

beforeEach(mockApi);

beforeAll(async () => {
  localStorage.clear();
  localStorage.setItem('aas_user', JSON.stringify({ id: 'u1', name: 'Ada' }));
  localStorage.setItem('aas_token', 'token');
  localStorage.setItem(
    'aas_project',
    JSON.stringify({ id: 'p1', name: 'Atlas', key: 'ATL', owner_id: 'u1' }),
  );
  localStorage.setItem('aas_view', JSON.stringify('settings'));
  mockApi();
  await import('../product.js');
  await settle();
});

test('the budget and the model are what the server says', () => {
  const cards = document.querySelector('.stat-cards').textContent.replace(/\s+/g, ' ');
  expect(cards).toContain('claude-opus-5');
  expect(cards).toContain('4 used');
  const health = document.querySelector('.ai-health').textContent.replace(/\s+/g, ' ');
  expect(health).toContain('4 answered');
  expect(health).toContain('1 fell back to rules');
  expect(health).toContain('prompts and responses are not stored');
});

test('a lead turns the model off for the project', async () => {
  document.querySelector('[data-use-model="false"]').click();
  await settle();
  expect(sent('PATCH')).toEqual([['/projects/p1', { use_model: false }]]);
});

test('one device is signed out, then all the others', async () => {
  document.querySelector('[data-end-session="s2"]').click();
  document.querySelector('#confirmation-accept').click();
  await settle();
  expect(sent('DELETE').map(([path]) => path)).toEqual(['/auth/me/sessions/s2']);
  expect(document.querySelector('[data-end-session="s2"]')).toBeNull();

  globalThis.fetch.mockClear();
  document.querySelector('#end-other-sessions').click();
  document.querySelector('#confirmation-accept').click();
  await settle();
  expect(sent('DELETE').map(([path]) => path)).toEqual(['/auth/me/sessions/s3']);
});
