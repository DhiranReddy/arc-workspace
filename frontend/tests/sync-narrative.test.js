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
  // 5 of the 20 committed points.
  expect(document.querySelector('.gauge p strong').textContent).toBe('25%');
  expect(document.querySelector('.panel.insight').textContent).not.toContain('On track');

  finishNarrative();
  await settle();
  expect(document.querySelector('.panel.insight').textContent).toContain('On track');
});

test('a failed narrative refresh labels the saved brief and keeps a retry available', async () => {
  localStorage.setItem('aas_user', JSON.stringify({ id: 'u1', name: 'Ada' }));
  localStorage.setItem('aas_token', 'token');
  localStorage.setItem('aas_project', JSON.stringify({ id: 'p1', name: 'Atlas', key: 'ATL' }));
  localStorage.setItem('aas_view', JSON.stringify('overview'));
  localStorage.setItem(
    'aas_narrative',
    JSON.stringify({
      headline: 'Saved brief',
      narrative: 'Previously verified delivery summary.',
      signals: [],
      generated_by: 'rules',
    }),
  );
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
    const path = String(url);
    if (path.endsWith('/narrative')) throw new Error('offline');
    const body =
      path === '/projects'
        ? [{ id: 'p1', name: 'Atlas', owner_id: 'u1' }]
        : path.endsWith('/sprints')
          ? [
              {
                id: 's1',
                name: 'Sprint 06',
                start_date: '2020-01-01',
                end_date: '2099-12-31',
                committed_story_points: 20,
              },
            ]
          : path.endsWith('/sprints/s1/issues')
            ? []
            : path.endsWith('/summary')
              ? { completed_story_points: 0, burndown: [], members: [] }
              : /standup|history/.test(path)
                ? null
                : [];
    return { ok: true, status: 200, headers: new Headers(), json: async () => body };
  });
  vi.resetModules();
  await import('../product.js');
  await settle();

  const panel = document.querySelector('.panel.insight');
  expect(panel.textContent).toContain('Previously verified delivery summary.');
  expect(panel.querySelector('[role="alert"]').textContent).toContain('Could not refresh');
  expect(panel.querySelector('#refresh-narrative').textContent).toBe('Refresh');
});

test('a successfully empty narrative is not left in an endless loading state', async () => {
  vi.resetModules();
  const { state } = await import('../modules/state.js');
  const { insightPanel } = await import('../modules/views.js');
  state.sprints = [{ id: 's1', name: 'Sprint 06' }];
  state.hydrated = true;
  state.narrative = null;
  state.narrativeLoaded = true;

  const panel = document.createElement('div');
  panel.innerHTML = insightPanel();
  expect(panel.textContent).toContain('No sprint brief is available yet');
  expect(panel.querySelector('#refresh-narrative').textContent).toBe('Refresh brief');
  expect(panel.querySelector('.skeleton')).toBeNull();
});
