/** Triage: what came in from outside, drafted, taken into the backlog or dismissed. */
import { expect, test, vi } from 'vitest';

const settle = async () => {
  for (let turn = 0; turn < 8; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

test('a drafted report is taken in, and one still drafting says so', async () => {
  localStorage.setItem('aas_user', JSON.stringify({ id: 'u1', name: 'Ada' }));
  localStorage.setItem('aas_token', 'token');
  localStorage.setItem('aas_project', JSON.stringify({ id: 'p1', name: 'Atlas', key: 'ATL' }));
  localStorage.setItem('aas_view', JSON.stringify('backlog'));
  let waiting = [
    {
      id: 't1',
      source: 'sentry',
      url: 'https://acme.sentry.io/issues/9/',
      title: 'TypeError',
      draft: {
        title: 'Refunds fail for partial amounts',
        description: '**Support** sees 500s.',
        acceptance: ['Works'],
        story_points: 3,
        issue_type: 'bug',
      },
    },
    { id: 't2', source: 'github', url: '', title: 'Dark mode please', draft: null },
  ];
  const posted = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, options = {}) => {
    const path = String(url);
    let body = [];
    if (options.method === 'POST' && path.includes('/triage/')) {
      posted.push(path.split('/p1')[1]);
      waiting = waiting.filter((item) => !path.includes(item.id));
      body = { title: 'Refunds fail for partial amounts' };
    } else if (path.endsWith('/triage')) body = waiting;
    else if (/summary|narrative|standup|history/.test(path)) body = null;
    return { ok: true, status: 200, headers: new Headers(), json: async () => body };
  });
  vi.resetModules();
  await import('../product.js');
  await settle();

  const panel = document.querySelector('.triage');
  expect(panel.textContent).toContain('2 reports from outside the team');
  expect(panel.textContent).toContain('Support sees 500s.'); // plain, marks taken out
  expect(panel.textContent).toContain('Drafting a story from it…');

  document.querySelector('[data-triage-accept="t1"]').click();
  await settle();
  expect(posted).toEqual(['/triage/t1/accept']);
  expect(document.querySelector('.triage').textContent).toContain('1 report');
});
