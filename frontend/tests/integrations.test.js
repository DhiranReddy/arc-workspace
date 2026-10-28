/**
 * Work arriving from elsewhere: a CSV export, and a GitHub webhook.
 *
 * An import is a preview first -- a backlog is not something to overwrite by
 * accident -- and the GitHub secret is shown once, on the screen that made it.
 */
import { beforeAll, beforeEach, expect, test, vi } from 'vitest';

const settle = async () => {
  for (let turn = 0; turn < 6; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

const CSV = 'Summary,Status\nRebuild checkout,To Do\nFix refunds,In Progress\n';
const PREVIEW = {
  rows: [
    {
      title: 'Rebuild checkout',
      story_points: 5,
      issue_type: 'story',
      assignee_name: 'Grace',
      labels: ['payments', 'launch'],
      completed_on: '2026-09-18',
      sprint_name: 'Sprint 5',
    },
    { title: 'Fix refunds', story_points: 2, issue_type: 'bug', assignee_name: '' },
  ],
  warnings: ['1 finished stories were left out: importing them would date work to today.'],
  imported: 0,
};

const posted = (fragment) =>
  globalThis.fetch.mock.calls
    .filter(([path, init]) => init?.method === 'POST' && String(path).includes(fragment))
    .map(([, init]) => (init.body ? JSON.parse(init.body) : null));

const mockApi = () =>
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (path, init) => ({
    ok: true,
    status: 200,
    json: async () => {
      const url = String(path);
      if (url.endsWith('/import')) {
        return JSON.parse(init.body).dry_run ? PREVIEW : { ...PREVIEW, imported: 2 };
      }
      if (url.endsWith('/integrations/github')) {
        return { secret: 'sec-ret-value', webhook_path: '/integrations/github/p1' };
      }
      if (url.endsWith('/integrations')) return { slack_connected: false, github_connected: false };
      if (url.endsWith('/members')) return [{ id: 'u1', name: 'Ada', capacity_hours_per_day: 8 }];
      if (url.endsWith('/sprints')) return null;
      return [];
    },
  }));

beforeEach(mockApi);

beforeAll(async () => {
  localStorage.clear();
  localStorage.setItem('aas_user', JSON.stringify({ id: 'u1', name: 'Ada' }));
  localStorage.setItem('aas_token', 'token');
  localStorage.setItem(
    'aas_project',
    JSON.stringify({ id: 'p1', name: 'Atlas', key: 'ATL', owner_id: 'u1' }),
  );
  localStorage.setItem('aas_view', JSON.stringify('backlog'));
  mockApi();
  await import('../product.js');
  await settle();
});

test('an import is previewed before a single story is written', async () => {
  document.querySelector('#import-csv').click();
  await settle();
  document.querySelector('#modal-form [name="csv"]').value = CSV;
  document.querySelector('#modal-form').requestSubmit();
  await settle();

  // Trimmed on the way out, so a trailing newline is not sent as a row.
  expect(posted('/import')).toEqual([{ csv: CSV.trim(), dry_run: true }]);
  const preview = document.querySelector('.import-preview').textContent;
  expect(preview).toContain('2 stories ready to import');
  expect(preview).toContain('finished stories were left out');
  expect(preview).toContain('Rebuild checkout');
  expect(preview).toContain('#payments #launch');
  expect(preview).toContain('done 2026-09-18 in Sprint 5');

  document.querySelector('#import-accept').click();
  await settle();
  expect(posted('/import').at(-1)).toEqual({ csv: CSV.trim(), dry_run: false });
  expect(document.querySelector('.import-preview')).toBeNull();
});

test('a cancelled import writes nothing', async () => {
  document.querySelector('#import-csv').click();
  await settle();
  document.querySelector('#modal-form [name="csv"]').value = CSV;
  document.querySelector('#modal-form').requestSubmit();
  await settle();
  document.querySelector('#import-cancel').click();
  await settle();

  expect(posted('/import').every((body) => body.dry_run)).toBe(true);
  expect(document.querySelector('.import-preview')).toBeNull();
});

test('the GitHub secret is shown once, with the webhook address', async () => {
  document.querySelector('[data-view="settings"]').click();
  await settle();
  document.querySelector('#github-connect').click();
  await settle();

  const setup = document.querySelector('.github-setup').textContent;
  expect(setup).toContain('sec-ret-value');
  expect(setup).toContain('/integrations/github/p1');
  expect(setup).toContain('ATL-12');

  document.querySelector('#github-done').click();
  await settle();
  expect(document.querySelector('.github-setup')).toBeNull();
  expect(document.querySelector('#github-disconnect')).not.toBeNull();
});
