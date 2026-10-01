/**
 * The figures do not wait for the prose: a model writing the sprint's summary
 * can take seconds, and the dashboard showed zeros until it finished.
 */
import { expect, test, vi } from 'vitest';

const settle = async () => {
  for (let turn = 0; turn < 8; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

test('the board and the figures arrive while the summary is still being written', async () => {
  localStorage.setItem('aas_user', JSON.stringify({ id: 'u1', name: 'Ada' }));
  localStorage.setItem('aas_token', 'token');
  localStorage.setItem('aas_project', JSON.stringify({ id: 'p1', name: 'Atlas', key: 'ATL' }));
  localStorage.setItem('aas_view', JSON.stringify('overview'));
  let finishNarrative;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
    const path = String(url);
    if (path.endsWith('/narrative'))
      await new Promise((resolve) => {
        finishNarrative = resolve;
      });
    const body = path.endsWith('/sprints')
      ? [
          {
            id: 's1',
            name: 'Sprint 06',
            start_date: '2020-01-01',
            end_date: '2099-12-31',
            committed_story_points: 20,
            closed_at: null,
          },
        ]
      : path.endsWith('/sprints/s1/issues')
        ? [{ id: 'i1', sprint_id: 's1', title: 'Refunds', story_points: 5, status: 'done' }]
        : path.endsWith('/summary')
          ? { completed_story_points: 5, burndown: [], members: [] }
          : path.endsWith('/narrative')
            ? { headline: 'On track', narrative: 'Fine.', signals: [], generated_by: 'rules' }
            : /standup|history/.test(path)
              ? null
              : [];
    return { ok: true, status: 200, headers: new Headers(), json: async () => body };
  });
  vi.resetModules();
  await import('../product.js');
  await settle();

  // The model is still writing: the figures are in, the summary is not yet.
  expect(document.querySelector('.gauge p strong').textContent).toBe('100%');
  expect(document.querySelector('.panel.insight').textContent).not.toContain('On track');

  finishNarrative();
  await settle();
  expect(document.querySelector('.panel.insight').textContent).toContain('On track');
});
