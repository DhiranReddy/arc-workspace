/**
 * Pull requests naming a story show on its card and, linked, in its panel.
 */
import { expect, test, vi } from 'vitest';

const settle = async () => {
  for (let turn = 0; turn < 8; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

test('a story shows the pull requests that name it', async () => {
  localStorage.setItem('aas_user', JSON.stringify({ id: 'u1', name: 'Ada' }));
  localStorage.setItem('aas_token', 'token');
  localStorage.setItem('aas_project', JSON.stringify({ id: 'p1', name: 'Atlas', key: 'ATL' }));
  localStorage.setItem('aas_view', JSON.stringify('work'));
  const story = {
    id: 'i1',
    sprint_id: 's1',
    title: '<img src=x onerror=alert(1)>',
    description: '',
    issue_type: 'story',
    story_points: 3,
    status: 'in_progress',
    assignee_id: null,
    blocked_by: [],
    version: 1,
    number: 1,
    labels: ['<svg onload=alert(2)>'],
    pull_requests: [
      {
        url: 'https://github.com/acme/app/pull/8',
        number: 8,
        title: '<b>Refund retries</b>',
        state: 'open',
        author: 'grace',
      },
      {
        url: 'https://github.com/acme/app/pull/7',
        number: 7,
        title: '<b>Refunds</b>',
        state: 'merged',
        author: '',
      },
      {
        url: 'javascript:alert(document.domain)',
        number: 6,
        title: 'Unsafe destination',
        state: 'open',
        author: 'attacker',
      },
    ],
  };
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
    const path = String(url);
    let body = [];
    if (path.endsWith('/sprints/s1/issues')) body = [story];
    else if (path.endsWith('/sprints'))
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
    else if (/summary|narrative|standup|history/.test(path)) body = null;
    return { ok: true, status: 200, json: async () => body };
  });
  vi.resetModules();
  await import('../product.js');
  await settle();

  const marker = document.querySelector('[data-issue="i1"] .issue-pull');
  expect(marker.classList).toContain('open');
  const card = document.querySelector('[data-issue="i1"]');
  expect(card.querySelector('img, svg[onload]')).toBeNull();
  expect(card.querySelector('.issue-title-open').textContent).toBe('<img src=x onerror=alert(1)>');
  expect(card.querySelector('.label-chip').textContent).toBe('<svg onload=alert(2)>');
  expect(card.querySelector('.pr-title').textContent).toBe('<b>Refund retries</b>');
  // The first pull request by number, and how many more there are.
  expect(marker.textContent).toContain('PR #8');
  expect(marker.textContent).toContain('+2');

  document.querySelector('[data-issue="i1"]').click();
  await settle();
  const links = [...document.querySelectorAll('.pull-requests a')];
  expect(links.map((link) => link.getAttribute('href'))).toEqual([
    'https://github.com/acme/app/pull/8',
    'https://github.com/acme/app/pull/7',
  ]);
  expect(links[1].textContent).toBe('#7 <b>Refunds</b>'); // a title is text
  expect(document.querySelector('.pull-requests').textContent).toContain('#6 Unsafe destination');
  expect(document.querySelector('.pull-requests a[href^="javascript:"]')).toBeNull();
  expect(document.querySelector('.pr-state.merged')).not.toBeNull();
});
