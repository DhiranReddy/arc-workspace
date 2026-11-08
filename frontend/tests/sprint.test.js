/**
 * Which sprint the workspace is about.
 *
 * The sync used to stamp every sprint "Current", so a team with history had
 * the board, the burndown and the planning signal all pointed at their oldest
 * sprint.
 */
import { beforeEach, expect, test, vi } from 'vitest';

import { activeSprint, projectDay, sprintStatus, state } from '../modules/state.js';

const sprint = (name, start, end) => ({ id: name, name, start, end, commitment: 20 });

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-09-06T12:00:00Z'));
  state.sprints = [];
  state.project = null;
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

test('a closed sprint is history, never the active one', () => {
  state.sprints = [
    {
      ...sprint('Sprint 05', '2026-08-03', '2026-08-14'),
      status: 'Closed',
      closed_at: '2026-08-14T17:00:00Z',
    },
    { ...sprint('Sprint 06', '2026-09-01', '2026-09-11'), status: 'Current' },
  ];
  expect(activeSprint().name).toBe('Sprint 06');

  // Even when the closed one is the most recent.
  state.sprints = [
    { ...sprint('Sprint 05', '2026-08-03', '2026-08-14'), status: 'Complete' },
    {
      ...sprint('Sprint 06', '2026-09-01', '2026-09-11'),
      status: 'Closed',
      closed_at: '2026-09-11T17:00:00Z',
    },
  ];
  expect(activeSprint().name).toBe('Sprint 05');
});

test('closing beats the dates when working out status', () => {
  expect(sprintStatus('2026-09-01', '2026-09-11', '2026-09-05T10:00:00Z')).toBe('Closed');
  expect(sprintStatus('2026-09-01', '2026-09-11', null)).toBe('Current');
});

test('a workspace where every sprint is closed still shows the latest', () => {
  state.sprints = [
    { ...sprint('Sprint 04', '2026-07-20', '2026-07-31'), closed_at: 'x' },
    { ...sprint('Sprint 05', '2026-08-03', '2026-08-14'), closed_at: 'x' },
  ];
  expect(activeSprint().name).toBe('Sprint 05');
});

test('sprint dates use the project day across midnight boundaries', () => {
  vi.setSystemTime(new Date('2026-09-06T22:00:00Z'));
  state.project = { timezone: 'Asia/Kolkata' };
  expect(projectDay()).toBe('2026-09-07');
  expect(sprintStatus('2026-09-07', '2026-09-18')).toBe('Current');
  state.project = { timezone: 'America/Los_Angeles' };
  expect(projectDay()).toBe('2026-09-06');
  expect(sprintStatus('2026-09-07', '2026-09-18')).toBe('Planned');
});

test('project day follows the DST transition in its IANA timezone', () => {
  state.project = { timezone: 'America/Los_Angeles' };
  expect(projectDay(new Date('2026-03-08T09:59:59Z'))).toBe('2026-03-08');
  expect(projectDay(new Date('2026-03-08T10:00:00Z'))).toBe('2026-03-08');
  expect(projectDay(new Date('2026-11-01T08:30:00Z'))).toBe('2026-11-01');
  expect(projectDay(new Date('2026-11-01T09:30:00Z'))).toBe('2026-11-01');
});
