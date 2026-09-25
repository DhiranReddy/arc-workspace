/**
 * Velocity is measured from sprints that finished.
 *
 * The tile counted every sprint with a commitment, which is all of them, so the
 * one still running dragged the average down with its partial delivery and this
 * screen showed two different averages at once.
 */
import { beforeEach, expect, test, vi } from 'vitest';

const settle = async () => {
  for (let turn = 0; turn < 6; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

const sprint = (name, closed, delivered, committed = 20) => ({
  id: name,
  name,
  start: '2026-07-06',
  end: '2026-07-17',
  commitment: committed,
  closed_at: closed ? '2026-07-17T17:00:00Z' : null,
  delivered,
});

beforeEach(async () => {
  localStorage.clear();
  document.body.innerHTML = '';
  const sprints = [
    sprint('S1', true, 18),
    sprint('S2', true, 24),
    sprint('S3', false, 0), // running now, nothing delivered yet
  ];
  localStorage.setItem('aas_user', JSON.stringify({ id: 'u1', name: 'Ada' }));
  localStorage.setItem('aas_token', 'token');
  localStorage.setItem('aas_project', JSON.stringify({ id: 'p1', name: 'Atlas', key: 'ATL' }));
  localStorage.setItem('aas_sprints', JSON.stringify(sprints));
  localStorage.setItem('aas_members', JSON.stringify([{ id: 'u1', name: 'Ada' }]));
  localStorage.setItem(
    'aas_logs',
    JSON.stringify([
      { id: 'l1', sprintId: 'S1', memberId: 'u1', hours: 30 },
      // Logged by someone who has since left the project.
      { id: 'l2', sprintId: 'S1', memberId: 'gone', hours: 12 },
    ]),
  );
  localStorage.setItem(
    'aas_issues',
    JSON.stringify(
      sprints.flatMap((s) =>
        s.delivered
          ? [
              {
                id: `${s.id}-d`,
                sprintId: s.id,
                title: 'done',
                points: s.delivered,
                status: 'done',
              },
            ]
          : [],
      ),
    ),
  );
  vi.spyOn(globalThis, 'fetch').mockResolvedValue({
    ok: false,
    status: 500,
    json: async () => ({}),
  });
  vi.resetModules();
  await import('../product.js');
  await settle();
  document.querySelector('[data-view="analytics"]').click();
  await settle();
});

test('the running sprint is left out of average velocity', () => {
  const tiles = [...document.querySelectorAll('.stat')].map((el) => el.textContent);
  const velocity = tiles.find((text) => text.includes('Average velocity'));

  // 18 and 24 across two finished sprints, not 14 across three.
  expect(velocity).toContain('21');
  expect(velocity).toContain('across 2');
});

test('predictability is measured over finished sprints only', () => {
  const tiles = [...document.querySelectorAll('.stat')].map((el) => el.textContent);
  const predictability = tiles.find((text) => text.includes('Predictability'));

  // 18/20 and 24/20 capped at 1 -> (0.9 + 1) / 2 = 95%.
  expect(predictability).toContain('95%');
});

test('the velocity chart still shows every sprint, including the open one', () => {
  // Leaving it off the chart would hide where the team currently is.
  expect(document.querySelectorAll('.velocity rect')).toHaveLength(6);
});

test('hours worked by someone who has left still appear under the bars', () => {
  const rows = [...document.querySelectorAll('.hours-row')].map((row) =>
    row.textContent.replace(/\s+/g, ' ').trim(),
  );

  // 30h and 12h: the bars add up to the 42h counted above them.
  expect(rows).toEqual(['AAda 30h', 'FTFormer teammates 12h']);
});
