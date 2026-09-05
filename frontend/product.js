import { apiRequest, authRequest } from './modules/api.js';
import { storage } from './modules/storage.js';

const state = {
  user: storage('user', null),
  token: localStorage.getItem('aas_token') || '',
  project: storage('project', null),
  projects: storage('projects', []),
  members: storage('members', []),
  sprints: storage('sprints', []),
  holidays: storage('holidays', []),
  logs: storage('logs', []),
  invites: storage('invites', []),
  issues: storage('issues', []),
  activities: storage('activities', []),
  view: 'overview',
  year: 2026,
  issueQuery: '',
  issueAssignee: 'all',
  inviteId: location.pathname.match(/^\/invitations\/([^/]+)\/accept$/)?.[1] || '',
};
let syncInFlight = false;
const colors = ['red', 'gold', 'blue', 'green'];
const seedMembers = [
  {
    id: 'lead',
    name: 'Alex Kim',
    role: 'Project lead',
    focus: 'Product + API',
    capacity: 40,
    color: 'red',
  },
  {
    id: 'maya',
    name: 'Maya Jones',
    role: 'Engineer',
    focus: 'Frontend systems',
    capacity: 32,
    color: 'gold',
  },
  {
    id: 'ravi',
    name: 'Ravi Shah',
    role: 'Engineer',
    focus: 'Data + platform',
    capacity: 32,
    color: 'blue',
  },
  {
    id: 'sam',
    name: 'Sam Lee',
    role: 'QA lead',
    focus: 'Quality + release',
    capacity: 24,
    color: 'green',
  },
];
const seedSprints = [
  {
    id: 's6',
    name: 'Sprint 06',
    goal: 'Atlas launch',
    start: '2026-09-07',
    end: '2026-09-18',
    commitment: 50,
    status: 'Current',
  },
  {
    id: 's5',
    name: 'Sprint 05',
    goal: 'Foundations',
    start: '2026-08-24',
    end: '2026-09-04',
    commitment: 42,
    status: 'Complete',
  },
  {
    id: 's4',
    name: 'Sprint 04',
    goal: 'First pass',
    start: '2026-08-10',
    end: '2026-08-21',
    commitment: 40,
    status: 'Complete',
  },
  {
    id: 's3',
    name: 'Sprint 03',
    goal: 'Discovery',
    start: '2026-07-27',
    end: '2026-08-07',
    commitment: 35,
    status: 'Complete',
  },
];
const seedLogs = [
  {
    id: 'l1',
    sprintId: 's6',
    memberId: 'lead',
    title: 'API foundations',
    points: 13,
    hours: 28,
    date: '2026-09-11',
  },
  {
    id: 'l2',
    sprintId: 's6',
    memberId: 'maya',
    title: 'Sprint workspace',
    points: 9,
    hours: 24,
    date: '2026-09-11',
  },
  {
    id: 'l3',
    sprintId: 's6',
    memberId: 'ravi',
    title: 'Capacity engine',
    points: 8,
    hours: 22,
    date: '2026-09-11',
  },
  {
    id: 'l4',
    sprintId: 's6',
    memberId: 'sam',
    title: 'Release checks',
    points: 4,
    hours: 17,
    date: '2026-09-11',
  },
];
const seedIssues = [
  {
    id: 'i1',
    title: 'Create sprint workspace',
    type: 'Feature',
    points: 8,
    status: 'in_progress',
    assignee: 'maya',
  },
  {
    id: 'i2',
    title: 'Capacity calculation API',
    type: 'Story',
    points: 5,
    status: 'todo',
    assignee: 'ravi',
  },
  {
    id: 'i3',
    title: 'QA release checklist',
    type: 'Task',
    points: 3,
    status: 'done',
    assignee: 'sam',
  },
  {
    id: 'i4',
    title: 'Invite flow polish',
    type: 'Story',
    points: 5,
    status: 'todo',
    assignee: 'lead',
  },
];
const persist = () => {
  [
    'user',
    'project',
    'projects',
    'members',
    'sprints',
    'holidays',
    'logs',
    'invites',
    'issues',
    'activities',
  ].forEach((key) => localStorage.setItem(`aas_${key}`, JSON.stringify(state[key])));
  if (state.token) localStorage.setItem('aas_token', state.token);
  else localStorage.removeItem('aas_token');
};
const uid = (prefix) => `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
const initials = (name) =>
  name
    .split(' ')
    .map((word) => word[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();
const activeSprint = () =>
  state.sprints.find((sprint) => sprint.status === 'Current') ||
  state.sprints[0] || {
    id: 'no-active-sprint',
    name: 'No active sprint',
    start: '',
    end: '',
    commitment: 0,
    status: 'Planning',
  };
const logsFor = (sprintId) => state.logs.filter((log) => log.sprintId === sprintId);
const pointsFor = (sprintId) => logsFor(sprintId).reduce((sum, log) => sum + Number(log.points), 0);
const hoursFor = (sprintId) => logsFor(sprintId).reduce((sum, log) => sum + Number(log.hours), 0);
const workingDays = (start, end) => {
  let total = 0;
  for (
    let day = new Date(`${start}T12:00:00`);
    day <= new Date(`${end}T12:00:00`);
    day.setDate(day.getDate() + 1)
  )
    if (day.getDay() > 0 && day.getDay() < 6) total += 1;
  return total;
};
const holidayDays = (memberId, sprint) =>
  state.holidays
    .filter(
      (holiday) =>
        holiday.memberId === memberId && holiday.start <= sprint.end && holiday.end >= sprint.start,
    )
    .reduce((sum, holiday) => sum + Math.min(workingDays(holiday.start, holiday.end), 5), 0);
const memberStats = (member, sprint = activeSprint()) => {
  const available = Math.max(0, (member.capacity || 40) - holidayDays(member.id, sprint) * 8);
  const logs = logsFor(sprint.id).filter((log) => log.memberId === member.id);
  const hours = logs.reduce((sum, log) => sum + Number(log.hours), 0);
  return {
    ...member,
    points: logs.reduce((sum, log) => sum + Number(log.points), 0),
    hours,
    available,
    utilization: available ? Math.round((hours / available) * 100) : 0,
  };
};
const ensureDemoData = () => {
  if (state.user) {
    if (!state.members.length) state.members = seedMembers;
    state.members = state.members.map((member, index) => ({
      ...member,
      id: member.id || `member-${index + 1}`,
      capacity: member.capacity || 40,
    }));
    if (!state.sprints.length) state.sprints = seedSprints;
    const hasValidLogs = state.logs.some((log) =>
      state.members.some((member) => member.id === log.memberId),
    );
    if (
      !hasValidLogs ||
      state.members.some((member) => !state.logs.some((log) => log.memberId === member.id))
    )
      state.logs = state.members.map((member, index) => ({
        ...seedLogs[index % seedLogs.length],
        id: uid('log'),
        memberId: member.id,
        sprintId: state.sprints[0].id,
      }));
    if (!state.issues.length) state.issues = seedIssues;
    const validMemberIds = state.members.map((member) => member.id);
    state.issues = state.issues.map((issue, index) => ({
      ...issue,
      assignee: validMemberIds.includes(issue.assignee)
        ? issue.assignee
        : validMemberIds[index % validMemberIds.length],
    }));
    persist();
  }
};
const notify = (message) => {
  const toast = document.createElement('div');
  toast.className = 'toast';
  toast.textContent = message;
  document.body.append(toast);
  setTimeout(() => toast.remove(), 3500);
};
const record = (message, tone = 'neutral') => {
  state.activities.unshift({ id: uid('activity'), message, tone, at: new Date().toISOString() });
  state.activities = state.activities.slice(0, 30);
  persist();
};
const html = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (character) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' })[character],
  );

const syncProjectFromApi = async () => {
  if (syncInFlight || !state.token || !state.project?.id) return;
  syncInFlight = true;
  try {
    const headers = { Authorization: `Bearer ${state.token}` };
    const membersResponse = await fetch(`/projects/${state.project.id}/members`, { headers });
    if (membersResponse.ok) {
      const members = await membersResponse.json();
      state.members = members.map((member, index) => ({
        id: member.id,
        name: member.name,
        role: index === 0 ? 'Project lead' : 'Member',
        focus: 'Team contributor',
        capacity: member.capacity_hours_per_day * 5,
        color: colors[index % colors.length],
      }));
    }
    const sprintsResponse = await fetch(`/projects/${state.project.id}/sprints`, { headers });
    if (sprintsResponse.ok) {
      const sprints = await sprintsResponse.json();
      state.sprints = sprints.map((sprint) => ({
        ...sprint,
        start: sprint.start_date,
        end: sprint.end_date,
        commitment: sprint.committed_story_points,
        status: sprint.status || 'Current',
      }));
      state.issues = [];
      if (state.sprints.length) {
        const current = state.sprints[0];
        const issuesResponse = await fetch(
          `/projects/${state.project.id}/sprints/${current.id}/issues`,
          { headers },
        );
        if (issuesResponse.ok) {
          const issues = await issuesResponse.json();
          state.issues = issues.map((issue) => ({
            id: issue.id,
            title: issue.title,
            type: issue.issue_type,
            points: issue.story_points,
            status: issue.status,
            assignee: issue.assignee_id,
          }));
        }
      }
      persist();
      render();
    }
  } catch {
    /* Local prototype data remains available when the API is offline. */
  } finally {
    syncInFlight = false;
  }
};
const syncProjectsFromApi = async () => {
  if (!state.token || syncInFlight || !state.user) return;
  try {
    const response = await fetch('/projects', {
      headers: { Authorization: `Bearer ${state.token}` },
    });
    if (!response.ok) return;
    const projects = await response.json();
    state.projects = projects;
    if (!state.project && projects.length) state.project = projects[0];
    persist();
  } catch {
    /* Local project list remains available when the API is offline. */
  }
};
const render = () => {
  ensureDemoData();
  document.body.innerHTML = state.user
    ? state.inviteId
      ? invitationTemplate()
      : appTemplate()
    : authTemplate('signin');
  bind();
  syncProjectsFromApi();
  syncProjectFromApi();
};
const invitationTemplate = () =>
  `<div class="auth-page"><section class="auth-aside"><a class="brand" href="/">// <b>AI</b> Auto Scrum</a><div class="auth-art"></div><h1>Join the<br /><em>rhythm.</em></h1><p>You have been invited to collaborate on a team workspace. Your capacity and work will become part of the shared sprint signal.</p></section><section class="auth-form-side"><div class="auth-card"><p class="eyebrow">Team invitation</p><h2>Ready to join?</h2><p class="hint">Accept this invitation to open the project workspace and see the team’s sprint.</p><button class="auth-submit" id="accept-invite" type="button">Join project <span>↗</span></button><p class="auth-switch"><button type="button" id="decline-invite">Not now</button></p></div></section></div>`;
const projectPicker = () => {
  const projects = state.projects.length ? state.projects : state.project ? [state.project] : [];
  document.body.insertAdjacentHTML(
    'beforeend',
    `<div class="modal-backdrop" id="project-picker"><div class="modal"><p class="eyebrow">Workspace</p><h2>Switch project.</h2><p>Choose a workspace or create a new one.</p><div class="project-list">${projects.map((project) => `<button class="project-option ${project.id === state.project?.id ? 'selected' : ''}" data-project-id="${project.id}"><span>${html(project.name)}</span><small>${html(project.key || 'PROJECT')}</small></button>`).join('') || '<p class="subhead">No projects yet.</p>'}</div><div class="modal-actions"><button type="button" class="close" id="close-project-picker">Cancel</button><button type="button" class="button dark" id="new-project-from-picker">+ New project</button></div></div></div>`,
  );
  document.querySelector('#close-project-picker').onclick = () =>
    document.querySelector('#project-picker').remove();
  document.querySelector('#new-project-from-picker').onclick = () => {
    document.querySelector('#project-picker').remove();
    modal('project');
  };
  document.querySelectorAll('[data-project-id]').forEach(
    (button) =>
      (button.onclick = () => {
        state.project =
          state.projects.find((project) => project.id === button.dataset.projectId) ||
          state.project;
        state.view = 'overview';
        state.members = [];
        state.sprints = [];
        state.issues = [];
        persist();
        document.querySelector('#project-picker').remove();
        render();
      }),
  );
};
const authTemplate = (mode) => {
  const signup = mode === 'signup';
  return `<div class="auth-page"><section class="auth-aside"><a class="brand" href="/">// <b>AI</b> Auto Scrum</a><div class="auth-art"></div><h1>Plan with<br /><em>clarity.</em></h1><p>One calm place to turn team capacity into a sprint everyone can understand.</p></section><section class="auth-form-side"><div class="auth-card"><p class="eyebrow">${signup ? 'Start a workspace' : 'Welcome back'}</p><h2>${signup ? 'Create your account.' : 'Sign in to your sprint.'}</h2><p class="hint">${signup ? 'Set up your team rhythm in less than a minute.' : 'Your team has work to do. Let’s see where it stands.'}</p><form class="auth-form" id="auth-form" data-mode="${mode}">${signup ? '<label>Full name<input name="name" required placeholder="Alex Morgan" /></label>' : ''}<label>Work email<input name="email" type="email" required placeholder="you@company.com" /></label><label>Password<input name="password" type="password" required placeholder="••••••••" /></label><p class="auth-error" id="auth-error"></p><button class="auth-submit" type="submit">${signup ? 'Create workspace' : 'Sign in'} <span>↗</span></button></form><p class="auth-switch">${signup ? 'Already have an account?' : 'New to AI Auto Scrum?'} <button type="button" data-auth="${signup ? 'signin' : 'signup'}">${signup ? 'Sign in' : 'Create an account'}</button></p></div></section></div>`;
};
const appTemplate = () =>
  `<div class="app"><header class="topbar"><a class="brand" href="#">// <b>AI</b> Auto Scrum</a><nav class="topnav"><a class="active" href="#">Workspace</a><a href="/docs" target="_blank">API docs ↗</a></nav><button class="user-chip" id="logout">${initials(state.user.name)} · ${html(state.user.name.split(' ')[0])}</button></header><div class="layout"><aside class="sidebar"><p class="workspace-label">Workspace</p><button class="project-select" id="project-switch">${html(state.project?.name || 'Set up project')}<span>⌄</span></button>${[
    ['overview', '◫', 'Overview'],
    ['work', '▦', 'Work board'],
    ['analytics', '◌', 'Analytics'],
    ['sprints', '≡', 'Sprints'],
    ['calendar', '□', 'Calendar'],
    ['team', '◎', 'Team'],
  ]
    .map(
      ([id, icon, label]) =>
        `<button class="side-link ${state.view === id ? 'active' : ''}" data-view="${id}"><span>${icon}</span>${label}</button>`,
    )
    .join(
      '',
    )}<div class="side-bottom"><p>${state.invites.length ? `${state.invites.length} invitation${state.invites.length > 1 ? 's' : ''} waiting to send.` : 'Invite your crew and let the sprint tell the story.'}</p><button id="invite-side">+ Invite teammate</button></div></aside><main class="content">${viewTemplate()}</main></div></div>`;
const head = (label, title, copy, action = '') =>
  `<div class="page-head"><div><p class="eyebrow">${label}</p><h1>${title}</h1><p class="subhead">${copy}</p></div>${action}</div>`;
const stats = () => {
  const sprint = activeSprint();
  const points = pointsFor(sprint.id);
  const hours = hoursFor(sprint.id);
  const capacity = state.members.reduce((sum, member) => sum + memberStats(member).available, 0);
  return `<div class="stats"><div class="stat"><strong>${sprint.commitment ? Math.round((points / sprint.commitment) * 100) : 0}%</strong><span>Sprint complete</span><small>↑ live from work logs</small></div><div class="stat"><strong>${points} / ${sprint.commitment}</strong><span>Points delivered</span><small>${sprint.status}</small></div><div class="stat"><strong>${Math.round(capacity)}h</strong><span>Team capacity</span><small>${capacity ? Math.round((hours / capacity) * 100) : 0}% used</small></div><div class="stat"><strong>${state.members.length}</strong><span>Contributors</span><small>${state.invites.length ? `${state.invites.length} pending` : 'All active'}</small></div></div>`;
};
const overview = () => {
  const sprint = activeSprint();
  const points = pointsFor(sprint.id);
  const action = state.sprints.length
    ? '<button class="button dark" id="log-work">Log work <span>↗</span></button>'
    : '<button class="button dark" id="new-sprint">Create first sprint <span>↗</span></button>';
  return `${head('Current sprint', 'See the full signal.', 'A shared view of your team’s sprint, changing as work gets logged.', action)}${stats()}<div class="grid-two"><div class="panel"><div class="panel-head"><div><h2>Shipping rhythm</h2><p>Live work logs by day</p></div><span class="pill">${html(sprint.name)}</span></div><div class="chart">${[33, 49, 44, 67, 72, 86, 70, 85].map((height, index) => `<i class="bar ${index > 5 ? 'future' : ''}" style="--height:${Math.min(100, height + points - 34)}%"></i>`).join('')}</div><div class="bar-labels"><span>Mon 07</span><span>Wed 09</span><span>Fri 11</span><span>Tue 15</span><span>Wed 16</span></div></div><div class="panel insight"><span class="star">✦</span><p class="eyebrow">Auto summary</p><h2>${state.sprints.length ? (points >= sprint.commitment * 0.7 ? 'Momentum is healthy.' : 'A little focus will help.') : 'Your workspace is ready.'}</h2><p>${state.sprints.length ? `The team has shipped ${points} of ${sprint.commitment} points while using ${stats().match(/(\d+)% used/)?.[1] || 0}% of available capacity.` : 'Create your first sprint to begin turning capacity into a shared plan.'}</p><span class="refresh">Updated just now ↻</span></div></div>${teamPanel()}${sprintPanel()}${activityPanel()}`;
};
const activityPanel = () =>
  `<section class="activity-section"><div class="section-title"><h2>Recent activity</h2><span class="subhead">Last 30 workspace events</span></div><div class="activity-list">${
    state.activities
      .slice(0, 6)
      .map(
        (activity) =>
          `<div class="activity-item"><i class="activity-dot ${activity.tone}"></i><span>${html(activity.message)}</span><time>${new Date(activity.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time></div>`,
      )
      .join('') || '<p class="subhead">Your team activity will appear here.</p>'
  }</div></section>`;
const teamPanel = () =>
  `<section><div class="section-title"><h2>Team capacity</h2><a href="#" data-view="team">View team →</a></div><div class="members">${state.members
    .map((member) => {
      const m = memberStats(member);
      return `<div class="member"><div class="person"><i class="avatar">${initials(m.name)}</i>${html(m.name)}</div><small>${html(m.focus)}</small><div class="meter"><i style="width:${Math.min(100, m.utilization)}%"></i></div><span>${m.points} pts</span></div>`;
    })
    .join('')}</div></section>`;
const sprintPanel = () =>
  `<section style="margin-top:38px"><div class="section-title"><h2>Recent sprints</h2><a href="#" data-view="sprints">See all →</a></div><div class="sprint-list">${state.sprints
    .slice(0, 2)
    .map(
      (sprint) =>
        `<div class="sprint-row"><strong>${html(sprint.name)} · ${html(sprint.goal)}</strong><span>${sprint.start.slice(5)} — ${sprint.end.slice(5)}</span><span>${pointsFor(sprint.id)} / ${sprint.commitment} pts</span><b class="pill">${sprint.status}</b></div>`,
    )
    .join('')}</div></section>`;
const analytics = () =>
  `${head('Analytics', 'Understand the pace behind the points.', 'Signals generated from your team’s actual work logs.', '<button class="button outline" id="export-report">Export report ↗</button>')}${stats()}<div class="grid-two"><div class="panel"><div class="panel-head"><div><h2>Delivery trend</h2><p>Points completed by sprint</p></div></div><div class="chart">${state.sprints
    .slice()
    .reverse()
    .map(
      (sprint) =>
        `<i class="bar" style="--height:${Math.max(10, Math.min(100, (pointsFor(sprint.id) / sprint.commitment) * 100))}%"></i>`,
    )
    .join('')}</div><div class="bar-labels">${state.sprints
    .slice()
    .reverse()
    .map((sprint) => `<span>${html(sprint.name)}</span>`)
    .join(
      '',
    )}</div></div><div class="panel insight"><span class="star">✦</span><p class="eyebrow">Pattern found</p><h2>${state.logs.length > 4 ? 'Small batches win.' : 'Your first signal is forming.'}</h2><p>${state.logs.length > 4 ? 'Your work log is building a useful delivery baseline. Keep logging consistently for sharper forecasts.' : 'Log more work items and Auto Scrum will surface delivery patterns for your team.'}</p></div></div>`;
const sprints = () =>
  `${head('Sprints', 'A year of work, in one view.', 'Review commitments, delivery, and velocity across every sprint.', '<button class="button dark" id="new-sprint">+ New sprint</button>')}<div class="panel"><div class="panel-head"><div><h2>${state.year} sprint history</h2><p>${state.sprints.filter((sprint) => sprint.start.startsWith(String(state.year))).length} sprints in this workspace</p></div><div><button class="outline button" id="prev-year">←</button> <button class="outline button" id="next-year">→</button></div></div><div class="sprint-list">${
    state.sprints
      .filter((sprint) => sprint.start.startsWith(String(state.year)))
      .map(
        (sprint) =>
          `<div class="sprint-row"><strong>${html(sprint.name)} · ${html(sprint.goal)}</strong><span>${sprint.start} — ${sprint.end}</span><span>${pointsFor(sprint.id)} / ${sprint.commitment} pts</span><b class="pill">${sprint.status}</b></div>`,
      )
      .join('') || '<p class="subhead">No sprints recorded for this year yet.</p>'
  }</div></div>`;
const calendar = () =>
  `${head('Calendar', 'Capacity, holidays, and important dates.', 'See the dates that change your team’s available time.', '<button class="button outline" id="add-holiday">+ Add holiday</button>')}<div class="panel"><div class="panel-head"><div><h2>September 2026</h2><p>Current sprint · ${activeSprint().name}</p></div></div><div class="calendar-grid">${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((day) => `<b>${day}</b>`).join('')}${Array.from(
    { length: 30 },
    (_, index) => {
      const day = index + 1;
      const date = `2026-09-${String(day).padStart(2, '0')}`;
      const marked = state.holidays.some((holiday) => date >= holiday.start && date <= holiday.end);
      return `<span class="${marked ? 'marked' : ''}">${day}${marked ? '<small>holiday</small>' : ''}</span>`;
    },
  ).join('')}</div></div>`;
const team = () =>
  `${head('Team', 'The people making the work happen.', 'Roles, capacity, and contribution for everyone in this workspace.', '<button class="button dark" id="invite-team">+ Invite teammate</button>')}<div class="panel"><div class="panel-head"><div><h2>${state.members.length} people in this workspace</h2><p>${state.invites.length} pending invitations</p></div></div>${state.members
    .map((member) => {
      const m = memberStats(member);
      return `<div class="member"><div class="person"><i class="avatar">${initials(m.name)}</i><span>${html(m.name)}<small style="display:block;font-weight:400">${html(m.role)}</small></span></div><small>${html(m.focus)}</small><div class="meter"><i style="width:${Math.min(100, m.utilization)}%"></i></div><span>${m.utilization}% capacity</span></div>`;
    })
    .join('')}</div>`;
const work = () => {
  const sprint = activeSprint();
  const visible = state.issues.filter(
    (issue) =>
      (!state.issueQuery || issue.title.toLowerCase().includes(state.issueQuery.toLowerCase())) &&
      (state.issueAssignee === 'all' || issue.assignee === state.issueAssignee),
  );
  const committed = state.issues.reduce((sum, issue) => sum + Number(issue.points), 0);
  const done = state.issues
    .filter((issue) => issue.status === 'done')
    .reduce((sum, issue) => sum + Number(issue.points), 0);
  const coverage = sprint.commitment ? Math.round((committed / sprint.commitment) * 100) : 0;
  return `${head('Sprint work', 'Move the work forward.', `A focused board for everything committed to ${html(sprint.name)}.`, '<button class="button dark" id="new-issue">+ Add issue <span>↗</span></button>')}<div class="planning-signal"><div><span class="eyebrow">Planning signal</span><strong>${committed} / ${sprint.commitment} pts scoped</strong><p>${coverage > 100 ? `Overcommitted by ${committed - sprint.commitment} points.` : `${sprint.commitment - committed} points of sprint room remain.`}</p></div><div class="planning-meter"><i style="width:${Math.min(100, coverage)}%"></i></div><span class="planning-status ${coverage > 100 ? 'warning' : ''}">${done} pts done</span></div><div class="board-tools"><label>Find work<input id="issue-search" value="${html(state.issueQuery)}" placeholder="Search issues..." /></label><label>Assignee<select id="issue-assignee"><option value="all">Everyone</option>${state.members.map((member) => `<option value="${member.id}" ${state.issueAssignee === member.id ? 'selected' : ''}>${html(member.name)}</option>`).join('')}</select></label><span>${visible.length} of ${state.issues.length} issues</span></div><div class="board">${[
    ['todo', 'Backlog'],
    ['in_progress', 'In progress'],
    ['done', 'Done'],
  ]
    .map(
      ([status, label]) =>
        `<section class="board-column"><div class="board-column-head"><h2>${label}</h2><span>${visible.filter((issue) => issue.status === status).length}</span></div>${
          visible
            .filter((issue) => issue.status === status)
            .map(
              (issue) =>
                `<article class="issue-card"><div class="issue-type">${issue.type}<span>${issue.points} pts</span></div><h3>${html(issue.title)}</h3><div class="issue-foot"><i class="avatar">${initials(state.members.find((member) => member.id === issue.assignee)?.name || 'Unassigned')}</i><select class="issue-status" data-issue="${issue.id}" aria-label="Move issue"><option value="todo" ${issue.status === 'todo' ? 'selected' : ''}>Backlog</option><option value="in_progress" ${issue.status === 'in_progress' ? 'selected' : ''}>In progress</option><option value="done" ${issue.status === 'done' ? 'selected' : ''}>Done</option></select></div></article>`,
            )
            .join('') || '<p class="empty-column">Nothing here yet.</p>'
        }</section>`,
    )
    .join('')}</div>`;
};
const viewTemplate = () =>
  (({ overview, work, analytics, sprints, calendar, team })[state.view] || overview)();
const modal = (type) => {
  const project = type === 'project';
  const issue = type === 'issue';
  document.body.insertAdjacentHTML(
    'beforeend',
    `<div class="modal-backdrop" id="modal"><div class="modal"><p class="eyebrow">${project ? 'New workspace' : type === 'holiday' ? 'Time away' : issue ? 'Sprint planning' : 'Grow the team'}</p><h2>${project ? 'Create your project.' : type === 'holiday' ? 'Add a holiday.' : issue ? 'Add an issue.' : 'Send an invitation.'}</h2><p>${project ? 'You become the project lead automatically.' : type === 'holiday' ? 'Capacity will update across the sprint.' : issue ? 'Break the sprint commitment into clear pieces of work.' : 'Your teammate will receive a link to join this workspace.'}</p><form class="form-grid" id="modal-form">${project ? '<label>Project name<input name="project" required placeholder="Atlas launch" /></label><label>Project key<input name="key" required placeholder="ATL" /></label>' : type === 'holiday' ? `<label>Person<select name="member">${state.members.map((member) => `<option value="${member.id}">${html(member.name)}</option>`).join('')}</select></label><label>Start date<input name="start" type="date" required value="2026-09-10" /></label><label>End date<input name="end" type="date" required value="2026-09-11" /></label>` : issue ? `<label>Issue title<input name="title" required placeholder="Define the next valuable thing" /></label><label>Type<select name="type"><option>Story</option><option>Feature</option><option>Task</option><option>Bug</option></select></label><label>Story points<input name="points" type="number" min="0" value="3" required /></label><label>Assignee<select name="member">${state.members.map((member) => `<option value="${member.id}">${html(member.name)}</option>`).join('')}</select></label>` : '<label>Teammate email<input name="email" type="email" required placeholder="teammate@company.com" /></label><label>Message<input name="message" placeholder="Welcome to the sprint." /></label>'}<div class="modal-actions"><button type="button" class="close" id="close-modal">Cancel</button><button type="submit" class="button dark">${project ? 'Create project' : type === 'holiday' ? 'Add holiday' : issue ? 'Add issue' : 'Send invite'} ↗</button></div></form></div></div>`,
  );
  document.querySelector('#close-modal').onclick = () => document.querySelector('#modal').remove();
  document.querySelector('#modal-form').onsubmit = (event) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    if (project) {
      state.project = { name: data.get('project'), key: data.get('key').toUpperCase() };
      record(`${state.user.name} created ${state.project.name}`, 'success');
      document.querySelector('#modal').remove();
      render();
      notify(`Project created. ${state.user.name} is project lead.`);
    } else if (type === 'holiday') {
      const member = state.members.find((item) => item.id === data.get('member'));
      state.holidays.push({
        id: uid('holiday'),
        memberId: data.get('member'),
        start: data.get('start'),
        end: data.get('end'),
      });
      record(`${member?.name || 'A teammate'} added time away`, 'warning');
      document.querySelector('#modal').remove();
      render();
      notify('Holiday added. Capacity updated.');
    } else if (issue) {
      state.issues.push({
        id: uid('issue'),
        title: data.get('title'),
        type: data.get('type'),
        points: Number(data.get('points')),
        status: 'todo',
        assignee: data.get('member'),
      });
      record(`${state.user.name} added ${data.get('title')} to the backlog`, 'success');
      document.querySelector('#modal').remove();
      render();
      notify('Issue added to the sprint backlog.');
    } else {
      state.invites.push({ email: data.get('email'), created: new Date().toISOString() });
      record(`${state.user.name} invited ${data.get('email')}`, 'success');
      document.querySelector('#modal').remove();
      render();
      notify(`Invitation queued for ${data.get('email')}.`);
    }
  };
};
const bind = () => {
  document.querySelectorAll('[data-auth]').forEach(
    (button) =>
      (button.onclick = () => {
        document.body.innerHTML = authTemplate(button.dataset.auth);
        bind();
      }),
  );
  const authForm = document.querySelector('#auth-form');
  if (authForm)
    authForm.onsubmit = (event) => {
      event.preventDefault();
      const data = new FormData(authForm);
      state.user = {
        name: data.get('name') || data.get('email').split('@')[0],
        email: data.get('email'),
      };
      persist();
      if (!state.project) modal('project');
      else render();
    };
  document.querySelector('#logout')?.addEventListener('click', () => {
    state.user = null;
    persist();
    render();
  });
  document.querySelectorAll('[data-view]').forEach(
    (button) =>
      (button.onclick = (event) => {
        event.preventDefault();
        state.view = button.dataset.view;
        render();
      }),
  );
  document.querySelector('#project-switch')?.addEventListener('click', () => modal('project'));
  document.querySelector('#invite-side')?.addEventListener('click', () => modal('invite'));
  document.querySelector('#invite-team')?.addEventListener('click', () => modal('invite'));
  document.querySelector('#add-holiday')?.addEventListener('click', () => modal('holiday'));
  document.querySelector('#new-issue')?.addEventListener('click', () => modal('issue'));
  document.querySelector('#issue-search')?.addEventListener('input', (event) => {
    state.issueQuery = event.target.value;
    render();
    const input = document.querySelector('#issue-search');
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  });
  document.querySelector('#issue-assignee')?.addEventListener('change', (event) => {
    state.issueAssignee = event.target.value;
    render();
  });
  document.querySelectorAll('.issue-status').forEach((select) =>
    select.addEventListener('change', () => {
      const issue = state.issues.find((item) => item.id === select.dataset.issue);
      issue.status = select.value;
      record(
        `${state.user.name} moved ${issue.title} to ${select.value.replace('_', ' ')}`,
        'success',
      );
      render();
      notify('Issue status updated.');
    }),
  );
  document.querySelector('#log-work')?.addEventListener('click', () => logWork());
  document.querySelector('#new-sprint')?.addEventListener('click', () => newSprint());
  document.querySelector('#prev-year')?.addEventListener('click', () => {
    state.year -= 1;
    render();
  });
  document.querySelector('#next-year')?.addEventListener('click', () => {
    state.year += 1;
    render();
  });
  document
    .querySelector('#export-report')
    ?.addEventListener('click', () => notify('Report prepared from the latest sprint data.'));
};
const logWork = () => {
  const sprint = activeSprint();
  document.body.insertAdjacentHTML(
    'beforeend',
    `<div class="modal-backdrop" id="modal"><div class="modal"><p class="eyebrow">Live work log</p><h2>What shipped?</h2><form class="form-grid" id="modal-form"><label>Work item<input name="title" required placeholder="Checkout flow QA" /></label><label>Contributor<select name="member">${state.members.map((member) => `<option value="${member.id}">${html(member.name)}</option>`).join('')}</select></label><label>Story points<input name="points" type="number" min="0" value="3" required /></label><label>Hours worked<input name="hours" type="number" min="0" step="0.5" value="4" required /></label><div class="modal-actions"><button type="button" class="close" id="close-modal">Cancel</button><button type="submit" class="button dark">Add to sprint ↗</button></div></form></div></div>`,
  );
  document.querySelector('#close-modal').onclick = () => document.querySelector('#modal').remove();
  document.querySelector('#modal-form').onsubmit = (event) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    state.logs.push({
      id: uid('log'),
      sprintId: sprint.id,
      memberId: data.get('member'),
      title: data.get('title'),
      points: Number(data.get('points')),
      hours: Number(data.get('hours')),
      date: new Date().toISOString().slice(0, 10),
    });
    record(`${state.user.name} logged ${data.get('title')}`, 'success');
    document.querySelector('#modal').remove();
    render();
    notify('Work logged. Sprint metrics updated.');
  };
};
const newSprint = async () => {
  const name = `Sprint ${String(state.sprints.length + 1).padStart(2, '0')}`;
  const start = new Date();
  const end = new Date(start);
  end.setDate(start.getDate() + 13);
  if (state.project?.id && state.token) {
    const response = await fetch(`/projects/${state.project.id}/sprints`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${state.token}` },
      body: JSON.stringify({
        name,
        project_id: state.project.id,
        start_date: start.toISOString().slice(0, 10),
        end_date: end.toISOString().slice(0, 10),
        committed_story_points: 40,
      }),
    });
    if (!response.ok) {
      notify('Sprint could not be created. Check your session.');
      return;
    }
    const sprint = await response.json();
    state.sprints.unshift({
      ...sprint,
      start: sprint.start_date,
      end: sprint.end_date,
      commitment: sprint.committed_story_points,
      status: 'Current',
    });
  } else {
    state.sprints.forEach((sprint) => {
      if (sprint.status === 'Current') sprint.status = 'Complete';
    });
    state.sprints.unshift({
      id: uid('sprint'),
      name,
      goal: 'New delivery cycle',
      start: start.toISOString().slice(0, 10),
      end: end.toISOString().slice(0, 10),
      commitment: 40,
      status: 'Current',
    });
  }
  record(`${state.user.name} started ${name}`, 'success');
  persist();
  render();
  notify(`${name} created. You are ready to plan.`);
};

document.addEventListener(
  'submit',
  async (event) => {
    const form = event.target;
    if (!form.matches('#auth-form')) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const data = Object.fromEntries(new FormData(form));
    const button = form.querySelector('.auth-submit');
    const error = form.querySelector('#auth-error');
    button.disabled = true;
    button.textContent = 'Connecting...';
    try {
      const body = await authRequest(form.dataset.mode === 'signup' ? 'signup' : 'login', data);
      state.user = body.user;
      state.token = body.access_token;
      persist();
      if (!state.project) modal('project');
      else render();
    } catch (requestError) {
      error.textContent = requestError.message;
      button.disabled = false;
      button.innerHTML = `${form.dataset.mode === 'signup' ? 'Create workspace' : 'Sign in'} <span>↗</span>`;
    }
  },
  true,
);
document.addEventListener(
  'submit',
  async (event) => {
    const form = event.target;
    if (!form.matches('#modal-form') || !form.querySelector('[name="project"]')) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const data = Object.fromEntries(new FormData(form));
    const response = await fetch('/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${state.token}` },
      body: JSON.stringify({ name: data.project, key: data.key }),
    });
    if (!response.ok) {
      notify('Project could not be created. Check your session.');
      return;
    }
    state.project = await response.json();
    persist();
    document.querySelector('#modal').remove();
    render();
    notify(`${state.project.name} created. You are project lead.`);
  },
  true,
);
document.addEventListener(
  'submit',
  async (event) => {
    const form = event.target;
    if (!form.matches('#modal-form') || !form.querySelector('[name="email"]') || !state.project?.id)
      return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const data = Object.fromEntries(new FormData(form));
    const response = await fetch(`/projects/${state.project.id}/invitations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${state.token}` },
      body: JSON.stringify({ email: data.email }),
    });
    if (!response.ok) {
      notify('Invitation could not be sent. Check your session.');
      return;
    }
    state.invites.push(await response.json());
    persist();
    document.querySelector('#modal').remove();
    render();
    notify(`Invitation queued for ${data.email}.`);
  },
  true,
);
document.addEventListener(
  'submit',
  async (event) => {
    const form = event.target;
    if (
      !form.matches('#modal-form') ||
      !state.project?.id ||
      !form.querySelector('[name="title"]') ||
      !form.querySelector('[name="points"]')
    )
      return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const data = Object.fromEntries(new FormData(form));
    const isWorkLog = form.querySelector('[name="hours"]');
    const url = isWorkLog
      ? `/projects/${state.project.id}/work-logs`
      : `/projects/${state.project.id}/issues`;
    const body = isWorkLog
      ? {
          sprint_id: activeSprint().id,
          member_id: data.member,
          title: data.title,
          story_points: Number(data.points),
          hours_worked: Number(data.hours),
        }
      : {
          sprint_id: activeSprint().id,
          title: data.title,
          issue_type: data.type.toLowerCase(),
          story_points: Number(data.points),
          assignee_id: data.member,
        };
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${state.token}` },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      notify('Could not save this change. Check your session.');
      return;
    }
    document.querySelector('#modal').remove();
    render();
    notify(isWorkLog ? 'Work logged to the project.' : 'Issue added to the project backlog.');
  },
  true,
);
document.addEventListener(
  'change',
  async (event) => {
    const select = event.target;
    if (!select.matches('.issue-status') || !state.project?.id) return;
    const issue = state.issues.find((item) => item.id === select.dataset.issue);
    if (!issue || !String(issue.id).includes('-')) return;
    const response = await fetch(`/projects/${state.project.id}/issues/${issue.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${state.token}` },
      body: JSON.stringify({ status: select.value }),
    });
    if (!response.ok) {
      notify('Could not update issue status.');
      return;
    }
    issue.status = select.value;
    persist();
    render();
    notify('Issue status updated.');
  },
  true,
);
document.addEventListener(
  'click',
  async (event) => {
    if (!event.target.closest('#accept-invite') || !state.inviteId) return;
    event.stopImmediatePropagation();
    const response = await fetch(`/invitations/${state.inviteId}/accept`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${state.token}` },
    });
    if (!response.ok) {
      notify('This invitation could not be accepted.');
      return;
    }
    state.project = await response.json();
    state.inviteId = '';
    window.history.replaceState({}, '', '/');
    persist();
    render();
    notify('You joined the project.');
  },
  true,
);
document.addEventListener(
  'click',
  (event) => {
    if (!event.target.closest('#project-switch')) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    projectPicker();
  },
  true,
);

render();
