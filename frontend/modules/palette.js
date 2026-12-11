/**
 * ⌘K command palette.
 *
 * Every action in the product is reachable from the keyboard through one list,
 * which is also the fastest way to jump between views and stories. Built on a
 * plain input and a filtered list -- no library, no fuzzy-match dependency.
 */
import { html, initials } from './format.js';
import { allStories, inBacklog, state } from './state.js';

const VIEWS = [
  ['overview', 'Dashboard'],
  ['work', 'Active sprint board'],
  ['standup', 'Standup'],
  ['backlog', 'Backlog'],
  ['plan', 'Plan sprint'],
  ['memory', 'Work memory'],
  ['analytics', 'Analytics'],
  ['sprints', 'Sprint history'],
  ['calendar', 'Team calendar'],
  ['team', 'Members & capacity'],
  ['actions', 'Action inbox'],
  ['operations', 'Company time & expenses'],
  ['company', 'Company hub & approval centre'],
  ['impact', 'Arc Impact'],
  ['personal', 'Your rhythm & calendar connections'],
  ['settings', 'Settings & integrations'],
];

/** Commands available right now. Actions run when chosen. */
export const commands = (actions) => {
  const list = VIEWS.map(([id, label]) => ({
    id: `view:${id}`,
    group: 'Go to',
    label,
    hint: state.view === id ? 'current' : '',
    run: () => actions.goTo(id),
  }));

  list.push(
    {
      id: 'new:issue',
      group: 'Create',
      label: 'Add a story',
      hint: 'on this sprint',
      run: () => actions.modal('issue'),
    },
    {
      id: 'new:journal',
      group: 'Create',
      label: 'Add to my journal',
      hint: 'what you did today',
      run: () => {
        state.memoryTab = 'journal';
        actions.goTo('memory');
        document.querySelector('#journal-text')?.focus();
      },
    },
    {
      id: 'new:memory',
      group: 'Create',
      label: 'Remember something',
      hint: 'work memory',
      run: () => {
        state.memoryTab = 'knowledge';
        actions.goTo('memory');
        actions.modal('memory');
      },
    },
    {
      id: 'new:leave',
      group: 'Create',
      label: 'Book leave',
      hint: '',
      run: () => actions.modal('holiday'),
    },
    {
      id: 'new:work-log',
      group: 'Create',
      label: 'Log completed work',
      hint: 'points and hours',
      run: () => actions.modal('work'),
    },
    {
      id: 'new:invite',
      group: 'Create',
      label: 'Invite a teammate',
      hint: '',
      run: () => actions.modal('invite'),
    },
    {
      id: 'new:sprint',
      group: 'Create',
      label: 'Start a new sprint',
      hint: '',
      run: actions.newSprint,
    },
    {
      id: 'do:plan',
      group: 'Actions',
      label: 'Plan this sprint',
      hint: 'assign the open work',
      run: actions.plan,
    },
    {
      id: 'do:ask',
      group: 'Actions',
      label: 'Ask AI',
      hint: 'about this workspace',
      run: () => actions.ask(),
    },
    {
      id: 'do:switch',
      group: 'Actions',
      label: 'Switch workspace',
      hint: '',
      run: actions.switchProject,
    },
    {
      id: 'do:logout',
      group: 'Actions',
      label: 'Sign out',
      hint: 'this device',
      run: actions.logout,
    },
    {
      id: 'do:logout-everywhere',
      group: 'Actions',
      label: 'Sign out everywhere',
      hint: 'every device',
      run: actions.logoutEverywhere,
    },
  );

  // People, so "search people" finds the person and not only their stories.
  for (const member of state.members) {
    list.push({
      id: `person:${member.id}`,
      group: 'People',
      label: member.name,
      hint: member.title || member.skills || 'Members & capacity',
      run: () => actions.openPerson(member.id),
    });
  }

  // What the server found for this search first, then what the page holds --
  // the backlog too, since a story waiting to be scheduled is the one people
  // most often go looking for by name.
  const found = new Set(state.found.map((issue) => issue.id));
  for (const issue of allStories().slice(0, 60)) {
    const owner = state.members.find((member) => member.id === issue.assignee);
    const key = issue.number ? `${state.project?.key || ''}-${issue.number} · ` : '';
    const where = inBacklog(issue) ? ' · backlog' : '';
    list.push({
      id: `issue:${issue.id}`,
      group: 'Stories',
      label: issue.title,
      hint: `${key}${issue.points} pts${owner ? ` · ${owner.name}` : ' · unassigned'}${where}`,
      // The server already matched it -- on its key or its description, which
      // the label here does not show -- so the local filter must not drop it.
      matched: found.has(issue.id),
      run: () => actions.openIssue(issue.id),
    });
  }
  return list;
};

/** Substring match on the label, then the hint. Good enough, and predictable. */
export const filterCommands = (all, query) => {
  const needle = query.trim().toLowerCase();
  if (!needle) {
    // The unopened palette is a useful launcher, not the first twelve items
    // in implementation order. Keep daily creation and navigation visible.
    const starting = [
      'new:issue',
      'new:journal',
      'new:work-log',
      'new:leave',
      'do:ask',
      'view:overview',
      'view:work',
      'view:backlog',
      'view:standup',
      'view:calendar',
      'view:team',
      'do:switch',
    ];
    return starting.map((id) => all.find((command) => command.id === id)).filter(Boolean);
  }
  return all
    .filter(
      (command) =>
        command.matched ||
        command.label.toLowerCase().includes(needle) ||
        command.group.toLowerCase().includes(needle) ||
        command.hint.toLowerCase().includes(needle),
    )
    .slice(0, 12);
};

export const paletteTemplate = (matches, active) => {
  if (!matches.length) {
    return `<div class="palette-empty">Nothing matches that.</div>`;
  }
  let lastGroup = '';
  return matches
    .map((command, index) => {
      const header =
        command.group === lastGroup ? '' : `<p class="palette-group">${html(command.group)}</p>`;
      lastGroup = command.group;
      const avatar = /^(issue|person):/.test(command.id)
        ? `<i class="avatar">${initials(command.label)}</i>`
        : '';
      return `${header}<button class="palette-item${index === active ? ' active' : ''}" data-command="${html(command.id)}" data-index="${index}">
        ${avatar}<span class="palette-label">${html(command.label)}</span>
        ${command.hint ? `<span class="palette-hint">${html(command.hint)}</span>` : ''}
      </button>`;
    })
    .join('');
};
