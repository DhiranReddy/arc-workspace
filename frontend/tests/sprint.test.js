/**
 * Which sprint the workspace is about.
 *
 * The sync used to stamp every sprint "Current", so a team with history had
 * the board, the burndown and the planning signal all pointed at their oldest
 * sprint.
 */
import { beforeEach, expect, test, vi } from 'vitest';

import { activeSprint, sprintStatus, state } from '../modules/state.js';

const sprint = (name, start, end) => ({ id: name, name, start, end, commitment: 20 });

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-09-06T12:00:00Z'));
  state.sprints = [];
});

test('status comes from the dates, not from creation order', () => {
  expect(sprintStatus('2026-07-06', '2026-07-17')).toBe('Complete');
  expect(sprintStatus('2026-09-01', '2026-09-11')).toBe('Current');
  expect(sprintStatus('2026-10-01', '2026-10-12')).toBe('Planned');
});

test('the running sprint wins however the list is ordered', () => {
  state.sprints = [
    { ...sprint('Sprint 03', '2026-07-06', '2026-07-17'), status: 'Complete' },
    { ...sprint('Sprint 06', '2026-09-01', '2026-09-11'), status: 'Current' },
    { ...sprint('Sprint 07', '2026-10-01', '2026-10-12'), status: 'Planned' },
  ];
  expect(activeSprint().name).toBe('Sprint 06');
});

test('between sprints you get the one just finished, not the oldest', () => {
  state.sprints = [
    { ...sprint('Sprint 03', '2026-07-06', '2026-07-17'), status: 'Complete' },
    { ...sprint('Sprint 05', '2026-08-03', '2026-08-14'), status: 'Complete' },
  ];
  expect(activeSprint().name).toBe('Sprint 05');
});

test('an empty workspace gets a placeholder rather than undefined', () => {
  expect(activeSprint().name).toBe('No active sprint');
  expect(activeSprint().commitment).toBe(0);
});
