/**
 * Tidying the backlog: what the check found, and estimates applied only as
 * ticked -- at the points a person left in the box, not the model's.
 */
import { expect, test, vi } from 'vitest';

const settle = async () => {
  for (let turn = 0; turn < 8; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

test('the check shows what it found, and only ticked estimates are saved', async () => {
  localStorage.setItem('aas_user', JSON.stringify({ id: 'u1', name: 'Ada' }));
  localStorage.setItem('aas_token', 'token');
  localStorage.setItem('aas_project', JSON.stringify({ id: 'p1', name: 'Atlas', key: 'ATL' }));
  localStorage.setItem('aas_view', JSON.stringify('backlog'));
  const ref = (id, label) => ({ issue_id: id, label });
  const review = {
    duplicates: [
      {
        stories: [ref('a', 'ATL-1 Card refunds'), ref('b', 'ATL-2 Refunds by card')],
        shared: ['card', 'refunds'],
      },
    ],
    unclear: [ref('c', 'ATL-3 Dark mode')],
    unestimated: [ref('b', 'ATL-2 Refunds by card'), ref('c', 'ATL-3 Dark mode')],
    checked: 3,
  };
  const estimates = {
    estimates: [
      {
        issue_id: 'b',
        label: 'ATL-2 Refunds by card',
        story_points: 3,
        expected_version: 1,
        why: 'Like ATL-1.',
      },
      { issue_id: 'c', label: 'ATL-3 Dark mode', story_points: 5, expected_version: 1, why: '' },
    ],
    generated_by: 'Qwen2.5-7B-Instruct-4bit (local)',
    note: '',
  };
  const patched = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, options = {}) => {
    const path = String(url);
    let body = [];
    if (options.method === 'PATCH') {
      patched.push([path.split('/').pop(), JSON.parse(options.body)]);
      body = {};
    } else if (path.endsWith('/backlog/review')) body = review;
    else if (path.endsWith('/backlog/estimate')) body = estimates;
    else if (path.includes('/backlog'))
      body = [
        {
          id: 'a',
          sprint_id: null,
          title: 'Card refunds',
          status: 'todo',
          story_points: 3,
          number: 1,
        },
      ];
    else if (/summary|narrative|standup|history/.test(path)) body = null;
    return { ok: true, status: 200, headers: new Headers(), json: async () => body };
  });
  vi.resetModules();
  await import('../product.js');
  await settle();

  document.querySelector('#tidy-backlog').click();
  await settle();
  const panel = document.querySelector('.tidy');
  expect(panel.textContent).toContain('1 possible duplicate');
  expect(panel.textContent).toContain('Both say card, refunds');
  expect(panel.textContent).toContain('1 with only a title');

  document.querySelector('#estimate-backlog').click();
  await settle();
  document.querySelector('[data-estimate="c"]').checked = false;
  document.querySelector('[data-estimate-points="b"]').value = '2';
  document.querySelector('#estimates-apply').click();
  await settle();

  expect(patched).toEqual([['b', { story_points: 2, expected_version: 1 }]]);
});
