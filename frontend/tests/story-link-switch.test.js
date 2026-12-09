/**
 * A link to a story in another project opens that project, and that story.
 *
 * The page's first read of the last project opened is still out when the link
 * switches projects. Its answers used to land after the switch, putting one
 * team's people and board under the other team's name.
 */
import { expect, test, vi } from 'vitest';

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const settle = async () => {
  for (let turn = 0; turn < 10; turn += 1) await wait(0);
};

const PROJECTS = [
  { id: 'p1', name: 'Atlas', key: 'ATL', owner_id: 'u1' },
  { id: 'p2', name: 'Borealis', key: 'BOR', owner_id: 'u1' },
];
const STORY = {
  id: '11111111-2222-3333-4444-555555555555',
  project_id: 'p2',
  sprint_id: 'b1',
  title: 'Ledger reconciliation',
  description: '',
  issue_type: 'story',
  story_points: 5,
  status: 'todo',
  assignee_id: null,
  blocked_by: [],
  version: 2,
  number: 7,
};

test('the link opens the other project, its story, and nothing of the first', async () => {
  window.history.replaceState({}, '', `/stories/${STORY.id}`);
  localStorage.setItem('aas_user', JSON.stringify({ id: 'u1', name: 'Ada' }));
  localStorage.setItem('aas_token', 'token');
  localStorage.setItem('aas_project', JSON.stringify(PROJECTS[0]));
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
    const path = String(url);
    let body = [];
    if (path === '/projects') body = PROJECTS;
    else if (path === `/issues/${STORY.id}`) body = STORY;
    else if (path === '/projects/p1/members') {
      await wait(80); // The first project's read is still out when the link switches.
      body = [{ id: 'm1', name: 'Atlas Person', capacity_hours_per_day: 8 }];
    } else if (path === '/projects/p2/members') {
      body = [{ id: 'm2', name: 'Borealis Person', capacity_hours_per_day: 8 }];
    } else if (/summary|narrative|standup|history/.test(path)) body = null;
    return { ok: true, status: 200, json: async () => body };
  });
  vi.resetModules();
  await import('../product.js');
  await wait(200);
  await settle();

  expect(window.location.pathname).toBe('/app'); // the workspace's own address, not the homepage
  expect(document.querySelector('.project-select').textContent).toContain('Borealis');
  expect(document.querySelector('#issue-title').value).toBe('Ledger reconciliation');
  const { state } = await import('../modules/state.js');
  expect(state.members.map((member) => member.name)).toEqual(['Borealis Person']);
});
