/**
 * One-click Slack and GitHub: the app asks the server where to go, and on the
 * way back hands the sealed answer to the server to finish.
 */
import { expect, test, vi } from 'vitest';

const settle = async () => {
  for (let turn = 0; turn < 6; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

const posted = (fragment) =>
  globalThis.fetch.mock.calls
    .filter(([path, init]) => init?.method === 'POST' && String(path).includes(fragment))
    .map(([, init]) => (init.body ? JSON.parse(init.body) : null));

const PROJECT = { id: 'p1', name: 'Atlas', key: 'ATL', owner_id: 'u1', lead_ids: ['u1'] };

const mockApi = () =>
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (path) =>
    // Your rhythm's own reads are not what these tests are about: unavailable.
    /\/auth\/me\/(workspace|actions|calendars)$/.test(String(path))
      ? { ok: false, status: 503, json: async () => ({ detail: 'Unavailable' }) }
      : {
          ok: true,
          status: 200,
          json: async () => {
            const url = String(path);
            if (url.endsWith('/authorize'))
              return { url: 'https://slack.com/oauth/v2/authorize?x=1' };
            if (url.endsWith('/connect/repositories'))
              return [
                { full_name: 'acme/shop', private: true },
                { full_name: 'acme/docs', private: false },
              ];
            if (url.endsWith('/connect/complete'))
              return {
                slack_connected: true,
                github_connected: false,
                slack_oauth_available: true,
              };
            if (url.endsWith('/integrations'))
              return {
                slack_connected: false,
                github_connected: false,
                slack_oauth_available: true,
                github_oauth_available: true,
              };
            if (url.endsWith('/projects')) return [PROJECT];
            if (url.endsWith('/members'))
              return [{ id: 'u1', name: 'Ada', capacity_hours_per_day: 8 }];
            if (url.endsWith('/sprints')) return null;
            return [];
          },
        },
  );

test('a provider round trip: start once each, then finish with the sealed answer', async () => {
  mockApi();
  localStorage.clear();
  localStorage.setItem('aas_user', JSON.stringify({ id: 'u1', name: 'Ada' }));
  localStorage.setItem('aas_token', 'token');
  localStorage.setItem('aas_project', JSON.stringify(PROJECT));
  window.history.replaceState({}, '', '/app#connect=sealed-answer');
  vi.resetModules();
  await import('../product.js');
  await settle();
  expect(posted('/integrations/connect/complete')).toEqual([{ sealed: 'sealed-answer' }]);
  expect(location.hash).toBe('#settings');

  await settle();
  document.querySelector('#slack-oauth').click();
  await settle();
  expect(posted('/integrations/slack/authorize')).toEqual([{}]);

  // One button: nothing to type before going to GitHub.
  expect(document.querySelector('#github-repo')).toBeNull();
  document.querySelector('#github-oauth').click();
  await settle();
  expect(posted('/integrations/github/authorize')).toEqual([{}]);
});

test('back from GitHub, a repository is picked from the list and then connected', async () => {
  mockApi();
  localStorage.setItem('aas_user', JSON.stringify({ id: 'u1', name: 'Ada' }));
  localStorage.setItem('aas_token', 'token');
  localStorage.setItem('aas_project', JSON.stringify(PROJECT));
  window.history.replaceState({}, '', '/app#connect=sealed-github&provider=github');
  vi.resetModules();
  await import('../product.js');
  await settle();
  expect(posted('/integrations/connect/repositories')).toEqual([{ sealed: 'sealed-github' }]);
  expect(posted('/integrations/connect/complete')).toEqual([]);

  const pick = document.querySelector('#github-pick');
  expect([...pick.options].map((option) => option.textContent)).toEqual([
    'acme/shop (private)',
    'acme/docs',
  ]);
  pick.value = 'acme/docs';
  document.querySelector('#github-pick-connect').click();
  await settle();
  expect(posted('/integrations/connect/complete')).toEqual([
    { sealed: 'sealed-github', repository: 'acme/docs' },
  ]);
  expect(document.querySelector('#github-pick')).toBeNull();
});

test('a calendar return is finished as a calendar, on Your rhythm', async () => {
  mockApi();
  localStorage.setItem('aas_user', JSON.stringify({ id: 'u1', name: 'Ada' }));
  localStorage.setItem('aas_token', 'token');
  localStorage.setItem('aas_project', JSON.stringify(PROJECT));
  window.history.replaceState({}, '', '/app#calendar-connect=sealed-calendar');
  vi.resetModules();
  await import('../product.js');
  await settle();
  expect(posted('/auth/me/calendars/complete')).toEqual([{ sealed: 'sealed-calendar' }]);
  expect(posted('/integrations/connect/complete')).toEqual([]);
  expect(location.hash).toBe('#personal');
});
