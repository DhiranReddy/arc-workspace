/**
 * A long discussion on a story, summed up on request.
 */
import { expect, test, vi } from 'vitest';

const settle = async () => {
  for (let turn = 0; turn < 10; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

test('"Catch me up" appears on a real discussion and shows its decisions', async () => {
  localStorage.setItem('aas_user', JSON.stringify({ id: 'u1', name: 'Ada' }));
  localStorage.setItem('aas_token', 'token');
  localStorage.setItem('aas_project', JSON.stringify({ id: 'p1', name: 'Atlas', key: 'ATL' }));
  const comment = (id, text) => ({
    id,
    issue_id: 'i1',
    author_id: 'u2',
    author_name: 'Grace',
    text,
    mentions: [],
    created_at: '2026-09-24T10:00:00Z',
  });
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
    const path = String(url);
    const endpoint = path.split('?')[0];
    let body = [];
    if (endpoint === '/projects/p1/issues/i1/comments/summary') {
      body = {
        summary: 'They settled on v2.',
        decisions: ['Use v2'],
        generated_by: 'Qwen (local)',
      };
    } else if (endpoint.endsWith('/comments')) {
      body = [comment('c1', 'v1 or v2?'), comment('c2', 'v2.'), comment('c3', 'Agreed.')];
    } else if (path.endsWith('/sprints/s1/issues')) {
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
    } else if (/summary|narrative|standup|history/.test(path)) body = null;
    return { ok: true, status: 200, json: async () => body };
  });
  vi.resetModules();
  await import('../product.js');
  await settle();
  document.querySelector('[data-view="work"]').click();
  await settle();
  document.querySelector('[data-issue="i1"]').click();
  await settle();

  document.querySelector('#catch-up').click();
  await settle();

  const summary = document.querySelector('.thread-summary');
  expect(summary.textContent).toContain('They settled on v2.');
  expect(summary.textContent).toContain('Use v2');
});
