/** The command palette's matching, which is the part worth pinning down. */
import { beforeEach, expect, test } from 'vitest';

import { commands, filterCommands, paletteTemplate } from '../modules/palette.js';
import { state } from '../modules/state.js';

const noop = () => {};
const actions = {
  goTo: noop,
  modal: noop,
  newSprint: noop,
  plan: noop,
  switchProject: noop,
  logout: noop,
  openIssue: noop,
};

beforeEach(() => {
  state.view = 'overview';
  state.members = [{ id: 'm1', name: 'Grace Hopper' }];
  state.issues = [
    { id: 'i1', title: 'Rate limit the public API', points: 5, assignee: 'm1' },
    { id: 'i2', title: 'Dark mode for the dashboard', points: 3, assignee: null },
  ];
});

test('every view, action and story is reachable', () => {
  const all = commands(actions);
  const labels = all.map((command) => command.label);

  expect(labels).toEqual(
    expect.arrayContaining([
      'Active sprint board',
      'Plan sprint',
      'Team calendar',
      'Members & capacity',
    ]),
  );
  expect(labels).toEqual(expect.arrayContaining(['Add a story', 'Book leave', 'Sign out']));
  expect(labels).toEqual(expect.arrayContaining(['Rate limit the public API']));
});

test('the current view is marked so you know where you are', () => {
  const current = commands(actions).find((command) => command.label === 'Dashboard');
  expect(current.hint).toBe('current');
});

test('an unassigned story says so rather than showing nothing', () => {
  const found = commands(actions).find((command) => command.id === 'issue:i2');
  expect(found.hint).toBe('3 pts · unassigned');
});

test('matching looks at the label, the group and the hint', () => {
  const all = commands(actions);

  expect(filterCommands(all, 'calend').map((c) => c.label)).toEqual([
    'Team calendar',
    'Your rhythm & calendar connections',
  ]);
  expect(filterCommands(all, 'rate limit').map((c) => c.label)).toEqual([
    'Rate limit the public API',
  ]);
  // Group name finds everything in that group.
  expect(filterCommands(all, 'create').every((c) => c.group === 'Create')).toBe(true);
  // Hint text is searchable too, which is how you find unowned work.
  expect(filterCommands(all, 'unassigned').map((c) => c.label)).toEqual([
    'Dark mode for the dashboard',
  ]);
});

test('an empty query shows a short starting list, not everything', () => {
  const all = commands(actions);
  expect(all.length).toBeGreaterThan(12);
  expect(filterCommands(all, '')).toHaveLength(12);
  expect(filterCommands(all, '   ')).toHaveLength(12);
});

test('nothing matching returns nothing rather than falling back to everything', () => {
  expect(filterCommands(commands(actions), 'zzzz')).toEqual([]);
});

test('matching ignores case', () => {
  expect(filterCommands(commands(actions), 'DARK MODE').map((c) => c.label)).toEqual([
    'Dark mode for the dashboard',
  ]);
});

test('palette escapes server-backed ids and display text before building markup', () => {
  const id = 'story-1" onmouseover="alert(1)';
  const markup = paletteTemplate(
    [
      {
        id,
        group: '<img src=x onerror=alert(1)>',
        label: '<svg onload=alert(1)>',
        hint: '" autofocus onfocus="alert(1)',
        run: noop,
      },
    ],
    0,
  );
  const host = document.createElement('div');
  host.innerHTML = markup;

  expect(host.querySelector('img, svg')).toBeNull();
  expect(host.querySelector('[onmouseover], [onerror], [onfocus], [autofocus]')).toBeNull();
  expect(host.querySelector('.palette-item').dataset.command).toBe(id);
  expect(host.querySelector('.palette-group').textContent).toBe('<img src=x onerror=alert(1)>');
  expect(host.querySelector('.palette-label').textContent).toBe('<svg onload=alert(1)>');
});
