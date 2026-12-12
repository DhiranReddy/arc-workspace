import { beforeAll, beforeEach, expect, test, vi } from 'vitest';

let state, resetWorkspace;
const settle = async () => {
  for (let i = 0; i < 6; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};
const render = () => document.dispatchEvent(new Event('aas:synced'));
const story = (id, extra = {}) => ({
  id,
  sprintId: 's1',
  title: `Story ${id}`,
  description: '',
  points: 3,
  status: 'todo',
  assignee: 'u1',
  blockedBy: [],
  version: 1,
  ...extra,
});
beforeAll(async () => {
  localStorage.clear();
  vi.spyOn(globalThis, 'fetch').mockResolvedValue({
    ok: false,
    status: 503,
    json: async () => ({}),
  });
  await import('../product.js');
  ({ state, resetWorkspace } = await import('../modules/state.js'));
  await settle();
});
beforeEach(() => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue({
    ok: false,
    status: 503,
    json: async () => ({}),
  });
  resetWorkspace();
  state.user = { id: 'u1', name: 'Ada' };
  state.token = 't1';
  state.project = { id: 'p1', key: 'ARC', name: 'Atlas', owner_id: 'u1' };
  state.members = [
    { id: 'u1', name: 'Ada', capacity: 8 },
    { id: 'u2', name: 'Grace', capacity: 8 },
  ];
  state.sprints = [
    { id: 's1', name: 'Sprint 1', start: '2020-01-01', end: '2099-01-01', commitment: 20 },
  ];
  state.issues = [
    story('ready'),
    story('moving', { status: 'in_progress' }),
    story('risk', { assignee: 'u2', risk: 'Running long' }),
    story('done', { status: 'done', risk: 'Old risk' }),
    story('other-sprint', { sprintId: 's2', risk: 'Not this sprint' }),
    story('replaced', { splitInto: ['ready'] }),
    story('blocked', { blockedBy: ['risk'] }),
  ];
  state.hydrated = true;
  state.view = 'overview';
  render();
});

test('the brief scopes its counts to active, unreplaced work and prioritizes your in-progress story', () => {
  const brief = document.querySelector('.sprint-focus');
  expect(brief.textContent).toContain('2 stories need a closer look');
  expect(brief.querySelector('.focus-next-foot').textContent).toContain('4 remaining');
  expect(brief.querySelector('[data-focus-story]').dataset.focusStory).toBe('moving');
  expect(brief.textContent).not.toContain('other-sprint');
  expect(brief.textContent).not.toContain('replaced');
});

test('opening the next move clears stale filters and opens the exact story, without writing', async () => {
  state.issueAssignee = 'u2';
  state.issueEpic = 'old';
  state.issueLabel = 'old';
  state.issueQuery = 'old';
  document.querySelector('[data-focus-story]').click();
  await settle();
  expect(state.view).toBe('work');
  expect(state.openIssue).toBe('moving');
  expect(state.issueAssignee).toBe('all');
  expect(state.issueEpic).toBe('all');
  expect(state.issueLabel).toBe('all');
  expect(state.issueQuery).toBe('');
  expect(document.querySelector('#issue-title').value).toBe('Story moving');
  expect(
    globalThis.fetch.mock.calls.some(([, init]) =>
      ['POST', 'PATCH', 'DELETE'].includes(init?.method),
    ),
  ).toBe(false);
});

test('my-work scope and complete filter reset retain keyboard focus and filter real owners', () => {
  state.view = 'work';
  render();
  const mine = document.querySelector('#board-lens-me');
  mine.focus();
  mine.click();
  expect(state.issueAssignee).toBe('u1');
  expect(document.querySelector('#board-lens-me').getAttribute('aria-pressed')).toBe('true');
  expect(document.activeElement.id).toBe('board-lens-me');
  expect(document.querySelector('[data-issue="risk"]')).toBeNull();
  state.issueQuery = 'moving';
  render();
  document.querySelector('[data-clear-filters]').click();
  expect(state.issueAssignee).toBe('all');
  expect(state.issueQuery).toBe('');
  expect(document.activeElement.id).toBe('board-lens-all');
  expect(document.querySelector('[data-issue="risk"]')).not.toBeNull();
});

test('closed sprints offer a retrospective view, not an editable next move', () => {
  state.sprints[0].closed_at = '2026-10-01T12:00:00Z';
  render();
  const brief = document.querySelector('.sprint-focus');
  expect(brief.textContent).toContain('A chapter, completed');
  expect(brief.querySelector('[data-focus-story]')).toBeNull();
  expect(brief.querySelector('[data-focus-board]')).toBeNull();
  expect(brief.querySelector('[data-view="sprints"]')).not.toBeNull();
});

test('story text is escaped and offline/cache context is not presented as a fresh brief', () => {
  state.issues[1].title = '<img src=x onerror=alert(1)>';
  state.syncError = 'Offline';
  render();
  const brief = document.querySelector('.sprint-focus');
  expect(brief.querySelector('.focus-date').textContent).toContain('Saved snapshot');
  expect(brief.querySelector('[data-focus-story]').textContent).toContain('<img src=x');
  expect(brief.querySelector('[data-focus-story] img')).toBeNull();
});

test('a low finish probability is not described as likely on time', () => {
  state.summary = {
    finish_chance: { probability: 29, days_sampled: 5, days_left: 3 },
  };
  render();
  const health = [...document.querySelectorAll('.stat-card')].find((card) =>
    card.textContent.includes('Sprint health'),
  );
  expect(health.textContent).toContain('29');
  expect(health.textContent).toContain('on-time chance');
  expect(health.textContent).not.toContain('likely on time');
});

test('background repaint retains dialog typing and does not replay its entry animation', () => {
  const overlay = document.createElement('div');
  overlay.className = 'modal-backdrop sheet';
  overlay.innerHTML =
    '<div class="modal"><input id="retained-dialog-input" value="A private draft" /></div>';
  document.body.append(overlay);
  const input = overlay.querySelector('input');
  const dialog = overlay.querySelector('.modal');
  input.focus();
  render();
  expect(document.querySelector('.modal.is-retained')).toBe(dialog);
  expect(document.activeElement).toBe(input);
  expect(input.value).toBe('A private draft');
  overlay.remove();
});

test('background story updates do not replay the drawer entry animation', () => {
  state.view = 'work';
  state.openIssue = 'moving';
  render();
  const input = document.querySelector('#issue-title');
  input.focus();
  render();
  expect(document.querySelector('#issue-drawer').classList.contains('is-retained')).toBe(true);
  expect(document.activeElement.id).toBe('issue-title');
});

test('opening a story moves focus into its panel, so Escape closes it', async () => {
  state.view = 'work';
  render();
  const card = document.querySelector('.issue-card[data-issue="ready"]');
  card.focus();
  card.click();
  const drawer = document.querySelector('#issue-drawer');
  expect(drawer.contains(document.activeElement)).toBe(true);
  document.activeElement.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
  );
  await settle();
  expect(document.querySelector('#issue-drawer')).toBeNull();
});
