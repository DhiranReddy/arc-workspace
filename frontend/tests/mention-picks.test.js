/**
 * Typing @ in a comment suggests teammates, and picking one writes the name
 * the server recognises as a mention.
 */
import { beforeEach, expect, test, vi } from 'vitest';

const settle = async () => {
  for (let turn = 0; turn < 8; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

beforeEach(async () => {
  localStorage.clear();
  document.body.innerHTML = '';
  localStorage.setItem('aas_user', JSON.stringify({ id: 'u1', name: 'Ada Lovelace' }));
  localStorage.setItem('aas_token', 'token');
  localStorage.setItem('aas_project', JSON.stringify({ id: 'p1', name: 'Atlas', key: 'ATL' }));
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
    const path = String(url);
    let body = [];
    if (path.endsWith('/sprints/s1/issues')) {
      body = [
        {
          id: 'i1',
          sprint_id: 's1',
          title: 'Refunds',
          description: '',
          issue_type: 'story',
          story_points: 3,
          status: 'todo',
          assignee_id: null,
          blocked_by: [],
          version: 1,
          number: 1,
        },
      ];
    } else if (path.endsWith('/sprints')) {
      body = [
        {
          id: 's1',
          project_id: 'p1',
          name: 'S1',
          goal: '',
          start_date: '2020-01-01',
          end_date: '2099-12-31',
          committed_story_points: 20,
          closed_at: null,
        },
      ];
    } else if (path.endsWith('/members')) {
      body = ['Ada Lovelace', 'Priya Nair', 'Marcus Chen', 'Paul Priestley'].map((name, n) => ({
        id: `u${n + 1}`,
        name,
        capacity_hours_per_day: 8,
      }));
    } else if (/summary|narrative|standup|history/.test(path)) body = null;
    return { ok: true, status: 200, json: async () => body };
  });
  vi.resetModules();
  await import('../product.js');
  await settle();
  document.querySelector('[data-view="work"]').click();
  await settle();
  document.querySelector('.issue-card').click();
  await settle();
});

const type = async (text) => {
  const box = document.querySelector('#comment-text');
  box.value = text;
  box.setSelectionRange(text.length, text.length);
  box.dispatchEvent(new Event('input'));
  await settle();
};
const key = async (name) => {
  document
    .querySelector('#comment-text')
    .dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true }));
  await settle();
};
const offered = () => [...document.querySelectorAll('[data-pick]')].map((li) => li.textContent);

test('an @ offers teammates whose name starts with what follows -- never yourself', async () => {
  await type('Thanks @p');
  expect(offered()).toEqual(['PNPriya Nair', 'PPPaul Priestley']);

  await type('Thanks @a');
  expect(offered()).toEqual([]);
});

test('arrows and Enter pick one, writing the full name and carrying on after it', async () => {
  await type('Can @p');
  await key('ArrowDown');
  await key('Enter');

  const box = document.querySelector('#comment-text');
  expect(box.value).toBe('Can @Paul Priestley ');
  expect(box.selectionStart).toBe(box.value.length);
  expect(offered()).toEqual([]);
});

test('Escape closes the list and leaves the text alone', async () => {
  await type('Ping @ma');
  expect(offered()).toEqual(['MCMarcus Chen']);
  await key('Escape');

  expect(offered()).toEqual([]);
  expect(document.querySelector('#comment-text').value).toBe('Ping @ma');
});

test('an address is not a mention, so it offers nobody', async () => {
  await type('mail priya@p');
  expect(offered()).toEqual([]);
});
