import { activeSprint, hoursFor, memberStats, pointsFor, state } from './state.js';
import { html, initials } from './format.js';

// Every export here returns an HTML string and touches nothing else.
export const invitationTemplate = () =>
  `<div class="auth-page"><section class="auth-aside"><a class="brand" href="/">// <b>AI</b> Auto Scrum</a><div class="auth-art"></div><h1>Join the<br /><em>rhythm.</em></h1><p>You have been invited to collaborate on a team workspace. Your capacity and work will become part of the shared sprint signal.</p></section><section class="auth-form-side"><div class="auth-card"><p class="eyebrow">Team invitation</p><h2>Ready to join?</h2><p class="hint">Accept this invitation to open the project workspace and see the team’s sprint.</p><button class="auth-submit" id="accept-invite" type="button">Join project <span>↗</span></button><p class="auth-switch"><button type="button" id="decline-invite">Not now</button></p></div></section></div>`;
export const authTemplate = (mode) => {
  const signup = mode === 'signup';
  return `<div class="auth-page"><section class="auth-aside"><a class="brand" href="/">// <b>AI</b> Auto Scrum</a><div class="auth-art"></div><h1>Plan with<br /><em>clarity.</em></h1><p>One calm place to turn team capacity into a sprint everyone can understand.</p></section><section class="auth-form-side"><div class="auth-card"><p class="eyebrow">${signup ? 'Start a workspace' : 'Welcome back'}</p><h2>${signup ? 'Create your account.' : 'Sign in to your sprint.'}</h2><p class="hint">${signup ? 'Set up your team rhythm in less than a minute.' : 'Your team has work to do. Let’s see where it stands.'}</p><form class="auth-form" id="auth-form" data-mode="${mode}">${signup ? '<label>Full name<input name="name" required placeholder="Alex Morgan" /></label>' : ''}<label>Work email<input name="email" type="email" required placeholder="you@company.com" /></label><label>Password<input name="password" type="password" required placeholder="••••••••" /></label><p class="auth-error" id="auth-error"></p><button class="auth-submit" type="submit">${signup ? 'Create workspace' : 'Sign in'} <span>↗</span></button></form><p class="auth-switch">${signup ? 'Already have an account?' : 'New to AI Auto Scrum?'} <button type="button" data-auth="${signup ? 'signin' : 'signup'}">${signup ? 'Sign in' : 'Create an account'}</button></p></div></section></div>`;
};
export const appTemplate = () =>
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
export const head = (label, title, copy, action = '') =>
  `<div class="page-head"><div><p class="eyebrow">${label}</p><h1>${title}</h1><p class="subhead">${copy}</p></div>${action}</div>`;
export const stats = () => {
  const sprint = activeSprint();
  const points = pointsFor(sprint.id);
  const hours = hoursFor(sprint.id);
  const capacity = state.members.reduce((sum, member) => sum + memberStats(member).available, 0);
  return `<div class="stats"><div class="stat"><strong>${sprint.commitment ? Math.round((points / sprint.commitment) * 100) : 0}%</strong><span>Sprint complete</span><small>↑ live from work logs</small></div><div class="stat"><strong>${points} / ${sprint.commitment}</strong><span>Points delivered</span><small>${sprint.status}</small></div><div class="stat"><strong>${Math.round(capacity)}h</strong><span>Team capacity</span><small>${capacity ? Math.round((hours / capacity) * 100) : 0}% used</small></div><div class="stat"><strong>${state.members.length}</strong><span>Contributors</span><small>${state.invites.length ? `${state.invites.length} pending` : 'All active'}</small></div></div>`;
};
export const overview = () => {
  const sprint = activeSprint();
  const action = state.sprints.length
    ? '<button class="button dark" id="log-work">Log work <span>↗</span></button>'
    : '<button class="button dark" id="new-sprint">Create first sprint <span>↗</span></button>';
  return `${head('Current sprint', 'See the full signal.', 'A shared view of your team\u2019s sprint, changing as work gets logged.', action)}${stats()}<div class="grid-two"><div class="panel"><div class="panel-head"><div><h2>Burndown</h2><p>Points outstanding per working day</p></div><span class="pill">${html(sprint.name)}</span></div>${burndownChart()}</div>${insightPanel()}</div>${teamPanel()}${sprintPanel()}${activityPanel()}`;
};
export const activityPanel = () =>
  `<section class="activity-section"><div class="section-title"><h2>Recent activity</h2><span class="subhead">Last 30 workspace events</span></div><div class="activity-list">${
    state.activities
      .slice(0, 6)
      .map(
        (activity) =>
          `<div class="activity-item"><i class="activity-dot ${activity.tone}"></i><span>${html(activity.message)}</span><time>${new Date(activity.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time></div>`,
      )
      .join('') || '<p class="subhead">Your team activity will appear here.</p>'
  }</div></section>`;
export const teamPanel = () =>
  `<section><div class="section-title"><h2>Team capacity</h2><a href="#" data-view="team">View team →</a></div><div class="members">${state.members
    .map((member) => {
      const m = memberStats(member);
      return `<div class="member"><div class="person"><i class="avatar">${initials(m.name)}</i>${html(m.name)}</div><small>${html(m.focus)}</small><div class="meter"><i style="width:${Math.min(100, m.utilization)}%"></i></div><span>${m.points} pts</span></div>`;
    })
    .join('')}</div></section>`;
export const sprintPanel = () =>
  `<section style="margin-top:38px"><div class="section-title"><h2>Recent sprints</h2><a href="#" data-view="sprints">See all →</a></div><div class="sprint-list">${state.sprints
    .slice(0, 2)
    .map(
      (sprint) =>
        `<div class="sprint-row"><strong>${html(sprint.name)}${sprint.goal ? ` · ${html(sprint.goal)}` : ''}</strong><span>${sprint.start.slice(5)} — ${sprint.end.slice(5)}</span><span>${pointsFor(sprint.id)} / ${sprint.commitment} pts</span><b class="pill">${sprint.status}</b></div>`,
    )
    .join('')}</div></section>`;
export const analytics = () =>
  `${head('Analytics', 'Understand the pace behind the points.', 'Signals generated from your team’s actual work logs.', '<button class="button outline" id="export-report">Export report ↗</button>')}${stats()}<div class="grid-two"><div class="panel"><div class="panel-head"><div><h2>Delivery trend</h2><p>Points completed by sprint</p></div></div><div class="chart">${state.sprints
    .slice()
    .reverse()
    .map(
      (sprint) =>
        `<i class="bar" style="--height:${sprint.commitment ? Math.max(10, Math.min(100, (pointsFor(sprint.id) / sprint.commitment) * 100)) : 10}%"></i>`,
    )
    .join('')}</div><div class="bar-labels">${state.sprints
    .slice()
    .reverse()
    .map((sprint) => `<span>${html(sprint.name)}</span>`)
    .join(
      '',
    )}</div></div><div class="panel insight"><span class="star">✦</span><p class="eyebrow">Pattern found</p><h2>${state.logs.length > 4 ? 'Small batches win.' : 'Your first signal is forming.'}</h2><p>${state.logs.length > 4 ? 'Your work log is building a useful delivery baseline. Keep logging consistently for sharper forecasts.' : 'Log more work items and Auto Scrum will surface delivery patterns for your team.'}</p></div></div>`;
export const sprints = () =>
  `${head('Sprints', 'A year of work, in one view.', 'Review commitments, delivery, and velocity across every sprint.', '<button class="button dark" id="new-sprint">+ New sprint</button>')}<div class="panel"><div class="panel-head"><div><h2>${state.year} sprint history</h2><p>${state.sprints.filter((sprint) => sprint.start.startsWith(String(state.year))).length} sprints in this workspace</p></div><div><button class="outline button" id="prev-year">←</button> <button class="outline button" id="next-year">→</button></div></div><div class="sprint-list">${
    state.sprints
      .filter((sprint) => sprint.start.startsWith(String(state.year)))
      .map(
        (sprint) =>
          `<div class="sprint-row"><strong>${html(sprint.name)}${sprint.goal ? ` · ${html(sprint.goal)}` : ''}</strong><span>${sprint.start} — ${sprint.end}</span><span>${pointsFor(sprint.id)} / ${sprint.commitment} pts</span><b class="pill">${sprint.status}</b></div>`,
      )
      .join('') || '<p class="subhead">No sprints recorded for this year yet.</p>'
  }</div></div>`;
export const calendar = () =>
  `${head('Calendar', 'Capacity, holidays, and important dates.', 'See the dates that change your team’s available time.', '<button class="button outline" id="add-holiday">+ Add holiday</button>')}<div class="panel"><div class="panel-head"><div><h2>September 2026</h2><p>Current sprint · ${activeSprint().name}</p></div></div><div class="calendar-grid">${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((day) => `<b>${day}</b>`).join('')}${Array.from(
    { length: 30 },
    (_, index) => {
      const day = index + 1;
      const date = `2026-09-${String(day).padStart(2, '0')}`;
      const marked = state.holidays.some((holiday) => date >= holiday.start && date <= holiday.end);
      return `<span class="${marked ? 'marked' : ''}">${day}${marked ? '<small>holiday</small>' : ''}</span>`;
    },
  ).join('')}</div></div>`;
export const team = () =>
  `${head('Team', 'The people making the work happen.', 'Roles, capacity, and contribution for everyone in this workspace.', '<button class="button dark" id="invite-team">+ Invite teammate</button>')}<div class="panel"><div class="panel-head"><div><h2>${state.members.length} people in this workspace</h2><p>${state.invites.length} pending invitations</p></div></div>${state.members
    .map((member) => {
      const m = memberStats(member);
      return `<div class="member"><div class="person"><i class="avatar">${initials(m.name)}</i><span>${html(m.name)}<small style="display:block;font-weight:400">${html(m.role)}</small></span></div><small>${html(m.focus)}</small><div class="meter"><i style="width:${Math.min(100, m.utilization)}%"></i></div><span>${m.utilization}% capacity</span></div>`;
    })
    .join('')}</div>`;
export const work = () => {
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
export const viewTemplate = () =>
  (({ overview, work, analytics, sprints, calendar, team })[state.view] || overview)();

/**
 * The burndown the server computed, as an inline SVG.
 *
 * Points outstanding per working day against a straight ideal line. The actual
 * line stops at today because the server sends null for days that have not
 * happened, and drawing a guess there would be the same lie the old hardcoded
 * bar chart told.
 */
export const burndownChart = () => {
  const series = state.summary?.burndown || [];
  if (series.length < 2) {
    return '<p class="chart-empty">A burndown appears once the sprint has working days and a commitment.</p>';
  }
  const width = 560;
  const height = 200;
  const pad = { top: 12, right: 12, bottom: 26, left: 32 };
  const ceiling = Math.max(...series.map((point) => point.ideal_remaining), 1);
  const x = (index) =>
    pad.left + (index * (width - pad.left - pad.right)) / Math.max(1, series.length - 1);
  const y = (value) => pad.top + (1 - value / ceiling) * (height - pad.top - pad.bottom);
  const path = (pick) =>
    series
      .map((point, index) => [index, pick(point)])
      .filter(([, value]) => value !== null && value !== undefined)
      .map(([index, value], position) => `${position ? 'L' : 'M'}${x(index)} ${y(value)}`)
      .join(' ');

  const elapsed = series.filter((point) => point.actual_remaining !== null);
  const last = elapsed[elapsed.length - 1];
  const label = (day) => day.slice(5).replace('-', '/');

  return `<svg class="burndown" viewBox="0 0 ${width} ${height}" role="img" aria-label="Sprint burndown: ${
    last ? `${last.actual_remaining} points remaining` : 'not started'
  }">
    <line class="axis" x1="${pad.left}" y1="${y(0)}" x2="${width - pad.right}" y2="${y(0)}" />
    <text class="tick" x="${pad.left - 8}" y="${y(ceiling) + 4}">${Math.round(ceiling)}</text>
    <text class="tick" x="${pad.left - 8}" y="${y(0) + 4}">0</text>
    <path class="ideal" d="${path((point) => point.ideal_remaining)}" />
    <path class="actual" d="${path((point) => point.actual_remaining)}" />
    ${elapsed
      .map(
        (point, index) =>
          `<circle class="dot" cx="${x(index)}" cy="${y(point.actual_remaining)}" r="3"><title>${point.day}: ${point.actual_remaining} points left</title></circle>`,
      )
      .join('')}
    <text class="tick" x="${pad.left}" y="${height - 8}">${label(series[0].day)}</text>
    <text class="tick end" x="${width - pad.right}" y="${height - 8}">${label(series[series.length - 1].day)}</text>
  </svg>
  <p class="chart-key"><b class="key-actual"></b> outstanding <b class="key-ideal"></b> ideal</p>`;
};

/** The written read on the sprint, with the signals it was written from. */
export const insightPanel = () => {
  const narrative = state.narrative;
  if (!state.sprints.length) {
    return `<div class="panel insight"><span class="star">✦</span><p class="eyebrow">Auto summary</p><h2>Your workspace is ready.</h2><p>Create your first sprint to begin turning capacity into a shared plan.</p></div>`;
  }
  if (!narrative) {
    return `<div class="panel insight"><span class="star">✦</span><p class="eyebrow">Auto summary</p><h2>Reading the sprint…</h2><p>Gathering capacity, burndown, and board state.</p></div>`;
  }
  const signals = (narrative.signals || [])
    .map(
      (signal) =>
        `<li class="signal ${signal.level}"><b>${signal.level}</b>${html(signal.message)}</li>`,
    )
    .join('');
  return `<div class="panel insight"><span class="star">✦</span><p class="eyebrow">Auto summary</p><h2>${html(narrative.headline)}</h2><p>${html(narrative.narrative)}</p>${
    signals ? `<ul class="signals">${signals}</ul>` : ''
  }<span class="refresh">${
    narrative.generated_by === 'rules'
      ? 'Written from your data'
      : `Written by ${html(narrative.generated_by)}`
  } · <button type="button" id="refresh-narrative">refresh ↻</button></span></div>`;
};
