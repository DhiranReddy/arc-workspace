import { activeSprint, hoursFor, memberStats, pointsFor, state } from './state.js';
import { html, initials } from './format.js';
import { setupPending, setupSteps } from './setup.js';

// Every export here returns an HTML string and touches nothing else.
export const invitationTemplate = () =>
  `<div class="auth-page"><section class="auth-aside"><a class="brand" href="/">// <b>AI</b> Auto Scrum</a><div class="auth-art"></div><h1>Join the<br /><em>rhythm.</em></h1><p>You have been invited to collaborate on a team workspace. Your capacity and work will become part of the shared sprint signal.</p></section><section class="auth-form-side"><div class="auth-card"><p class="eyebrow">Team invitation</p><h2>Ready to join?</h2><p class="hint">Accept this invitation to open the project workspace and see the team’s sprint.</p><button class="auth-submit" id="accept-invite" type="button">Join project <span>↗</span></button><p class="auth-switch"><button type="button" id="decline-invite">Not now</button></p></div></section></div>`;
export const authTemplate = (mode) => {
  const signup = mode === 'signup';
  return `<div class="auth-page"><section class="auth-aside"><a class="brand" href="/">// <b>AI</b> Auto Scrum</a><div class="auth-art"></div><h1>Plan with<br /><em>clarity.</em></h1><p>One calm place to turn team capacity into a sprint everyone can understand.</p></section><section class="auth-form-side"><div class="auth-card"><p class="eyebrow">${signup ? 'Start a workspace' : 'Welcome back'}</p><h2>${signup ? 'Create your account.' : 'Sign in to your sprint.'}</h2><p class="hint">${signup ? 'Set up your team rhythm in less than a minute.' : 'Your team has work to do. Let’s see where it stands.'}</p><form class="auth-form" id="auth-form" data-mode="${mode}">${signup ? '<label>Full name<input name="name" required placeholder="Alex Morgan" /></label>' : ''}<label>Work email<input name="email" type="email" required placeholder="you@company.com" /></label><label>Password<input name="password" type="password" required placeholder="••••••••" /></label><p class="auth-error" id="auth-error"></p><button class="auth-submit" type="submit">${signup ? 'Create workspace' : 'Sign in'} <span>↗</span></button></form><p class="auth-switch">${signup ? 'Already have an account?' : 'New to AI Auto Scrum?'} <button type="button" data-auth="${signup ? 'signin' : 'signup'}">${signup ? 'Sign in' : 'Create an account'}</button></p></div></section></div>`;
};
export const appTemplate = () =>
  `<div class="app${state.openIssue ? ' has-drawer' : ''}"><div class="sync-bar" aria-hidden="true"></div><header class="topbar"><a class="brand" href="#"><b>A</b>Auto Scrum</a><button class="kbd-hint" id="open-palette" aria-label="Open the command palette"><span>Search or jump to…</span><kbd>⌘K</kbd></button><nav class="topnav"><a href="/docs" target="_blank">API docs ↗</a></nav><button class="user-chip" id="logout">${initials(state.user.name)} · ${html(state.user.name.split(' ')[0])}</button></header><div class="layout"><aside class="sidebar"><p class="workspace-label">Workspace</p><button class="project-select" id="project-switch">${html(state.project?.name || 'Set up project')}<span>⌄</span></button>${[
    ['overview', '◈', 'Overview'],
    ['work', '☰', 'Board'],
    ['standup', '◷', 'Standup'],
    ['backlog', '▤', 'Backlog'],
    ['plan', '✦', 'Plan sprint'],
    ['memory', '◇', 'Memory'],
    ['analytics', '◐', 'Analytics'],
    ['sprints', '⧉', 'Sprints'],
    ['calendar', '▦', 'Calendar'],
    ['team', '◎', 'Team'],
  ]
    .map(
      ([id, icon, label]) =>
        `<button class="side-link ${state.view === id ? 'active' : ''}" data-view="${id}"><span>${icon}</span>${label}</button>`,
    )
    .join(
      '',
    )}<div class="side-bottom"><p>${state.invites.length ? `${state.invites.length} invitation${state.invites.length > 1 ? 's' : ''} waiting to send.` : 'Add teammates to plan against their real capacity.'}</p><button id="invite-side">+ Invite teammate</button></div></aside><main class="content">${viewTemplate()}</main></div></div>`;
export const sprintRange = (sprint) =>
  sprint.start && sprint.end
    ? `${html(sprint.start)} to ${html(sprint.end)} · ${sprint.commitment} points committed`
    : 'No sprint running yet.';

export const onboarding = () => {
  const steps = setupSteps();
  if (!setupPending(steps)) return '';
  const done = steps.filter((step) => step.done).length;
  const next = steps.find((step) => !step.done);
  return `<section class="setup">
    <div class="setup-head">
      <div>
        <p class="eyebrow">Getting started</p>
        <h2>${done} of ${steps.length} done</h2>
      </div>
      <div class="setup-side">
        <div class="setup-bar"><i style="width:${Math.round((done / steps.length) * 100)}%"></i></div>
        <button class="link-quiet" id="dismiss-setup">Hide this</button>
      </div>
    </div>
    <ol class="setup-steps">
      ${steps
        .map(
          (
            step,
          ) => `<li class="setup-step${step.done ? ' done' : ''}${step === next ? ' next' : ''}">
        <span class="setup-tick" aria-hidden="true">${step.done ? '✓' : ''}</span>
        <span class="setup-copy"><b>${html(step.label)}</b><small>${html(step.hint)}</small></span>
        ${step.done ? '' : `<button class="button${step === next ? ' dark' : ''}" data-setup="${step.action}">${html(step.cta)}</button>`}
      </li>`,
        )
        .join('')}
    </ol>
  </section>`;
};

export const head = (label, title, copy, action = '') =>
  `<div class="page-head"><div><p class="eyebrow">${label}</p><h1>${title}</h1><p class="subhead">${copy}</p></div>${action}</div>`;
export const stats = () => {
  const sprint = activeSprint();
  const points = pointsFor(sprint.id);
  const hours = hoursFor(sprint.id);
  const capacity = state.members.reduce((sum, member) => sum + memberStats(member).available, 0);
  const scoped = state.summary?.scoped_story_points ?? 0;
  const tile = (value, label, note) =>
    `<div class="stat"><strong>${value}</strong><span>${label}</span><small>${note}</small></div>`;
  return `<div class="stats">${[
    tile(
      `${sprint.commitment ? Math.round((points / sprint.commitment) * 100) : 0}%`,
      'Complete',
      `${points} of ${sprint.commitment} points`,
    ),
    tile(scoped || '—', 'Scoped', `${state.issues.length} issues on the board`),
    tile(
      `${Math.round(capacity)}h`,
      'Capacity',
      capacity ? `${Math.round((hours / capacity) * 100)}% logged` : 'No sprint yet',
    ),
    tile(
      state.members.length,
      state.members.length === 1 ? 'Teammate' : 'Teammates',
      state.invites.length ? `${state.invites.length} invited` : 'All active',
    ),
  ].join('')}</div>`;
};
export const overview = () => {
  const sprint = activeSprint();
  const action = state.sprints.length
    ? '<button class="button dark" id="log-work">Log work <span>↗</span></button>'
    : '<button class="button dark" id="new-sprint">Create first sprint <span>↗</span></button>';
  return `${onboarding()}${head('Overview', html(sprint.name), sprintRange(sprint), action)}${stats()}<div class="grid-two"><div class="panel"><div class="panel-head"><div><h2>Burndown</h2><p>Points outstanding per working day</p></div><span class="pill">${html(sprint.name)}</span></div>${burndownChart()}</div>${insightPanel()}</div>${teamPanel()}${state.sprints.length ? sprintPanel() : ''}${state.activities.length ? activityPanel() : ''}`;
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
/** Committed against delivered, per sprint. The one chart a lead is asked about. */
const velocityChart = (rows) => {
  if (rows.length < 1) {
    return '<div class="chart-empty">Velocity appears once a sprint has finished.</div>';
  }
  const width = 560;
  const height = 210;
  const pad = { top: 12, right: 12, bottom: 34, left: 34 };
  const ceiling = Math.max(...rows.flatMap((row) => [row.committed, row.delivered]), 1);
  const band = (width - pad.left - pad.right) / rows.length;
  const barWidth = Math.min(26, (band - 10) / 2);
  const y = (value) => pad.top + (1 - value / ceiling) * (height - pad.top - pad.bottom);
  const base = y(0);

  return `<svg class="velocity" viewBox="0 0 ${width} ${height}" role="img" aria-label="Committed against delivered points per sprint">
    <line class="axis" x1="${pad.left}" y1="${base}" x2="${width - pad.right}" y2="${base}" />
    <text class="tick" x="${pad.left - 8}" y="${y(ceiling) + 4}">${ceiling}</text>
    <text class="tick" x="${pad.left - 8}" y="${base + 4}">0</text>
    ${rows
      .map((row, index) => {
        const left = pad.left + band * index + (band - barWidth * 2 - 4) / 2;
        return `<g>
          <rect class="bar-committed" x="${left}" y="${y(row.committed)}" width="${barWidth}" height="${Math.max(1, base - y(row.committed))}" rx="2"><title>${html(row.name)}: ${row.committed} committed</title></rect>
          <rect class="bar-delivered" x="${left + barWidth + 4}" y="${y(row.delivered)}" width="${barWidth}" height="${Math.max(1, base - y(row.delivered))}" rx="2"><title>${html(row.name)}: ${row.delivered} delivered</title></rect>
          <text class="tick" x="${left + barWidth + 2}" y="${height - 12}">${html(row.short)}</text>
        </g>`;
      })
      .join('')}
  </svg>
  <p class="chart-key"><b class="key-committed"></b> committed <b class="key-delivered"></b> delivered</p>`;
};

export const analytics = () => {
  // Newest last, so the chart reads left to right through time.
  const rows = state.sprints
    .slice()
    .sort((a, b) => (a.start || '').localeCompare(b.start || ''))
    .map((sprint) => {
      const stories = state.issues.filter((issue) => issue.sprintId === sprint.id);
      return {
        name: sprint.name,
        short: sprint.name.replace(/[^0-9]/g, '') || sprint.name.slice(0, 3),
        closed: Boolean(sprint.closed_at),
        committed: sprint.commitment || 0,
        delivered: stories
          .filter((issue) => issue.status === 'done')
          .reduce((sum, issue) => sum + Number(issue.points || 0), 0),
      };
    });
  // Finished means closed, not merely "has a commitment" -- which every sprint
  // has. Counting the sprint still running dragged the average down with its
  // partial delivery, so this tile and the forecast beside it disagreed about
  // the same number.
  const finished = rows.filter((row) => row.closed && row.committed > 0);
  const averageVelocity = finished.length
    ? Math.round(finished.reduce((sum, row) => sum + row.delivered, 0) / finished.length)
    : 0;
  const predictability = finished.length
    ? Math.round(
        (finished.reduce((sum, row) => sum + Math.min(1, row.delivered / row.committed), 0) /
          finished.length) *
          100,
      )
    : 0;
  const hours = state.logs.reduce((sum, log) => sum + Number(log.hours || 0), 0);
  const deliveredPoints = rows.reduce((sum, row) => sum + row.delivered, 0);
  const perPoint = deliveredPoints ? (hours / deliveredPoints).toFixed(1) : '—';

  const byPerson = state.members
    .map((member) => ({
      name: member.name,
      hours: state.logs
        .filter((log) => log.memberId === member.id)
        .reduce((sum, log) => sum + Number(log.hours || 0), 0),
    }))
    .sort((a, b) => b.hours - a.hours);
  const peak = Math.max(...byPerson.map((row) => row.hours), 1);

  const tile = (value, label, note) =>
    `<div class="stat"><strong>${value}</strong><span>${label}</span><small>${note}</small></div>`;

  return `${head('Analytics', 'How the team actually delivers', 'Measured from finished stories and logged hours, not estimates.')}
    <div class="stats">
      ${tile(averageVelocity || '—', 'Average velocity', `points per sprint across ${finished.length || 0}`)}
      ${tile(predictability ? `${predictability}%` : '—', 'Predictability', 'of what was committed')}
      ${tile(perPoint === '—' ? '—' : `${perPoint}h`, 'Hours per point', 'what the planner estimates with')}
      ${tile(Math.round(hours) || '—', 'Hours logged', 'across every sprint')}
    </div>
    ${forecastPanel()}
    <div class="grid-two">
      <div class="panel">
        <div class="panel-head"><div><h2>Velocity</h2><p>Committed against delivered, per sprint</p></div></div>
        ${velocityChart(rows)}
      </div>
      <div class="panel">
        <div class="panel-head"><div><h2>Where the hours went</h2><p>Logged work by person</p></div></div>
        ${
          byPerson.some((row) => row.hours)
            ? `<div class="hours-list">${byPerson
                .map(
                  (row) => `<div class="hours-row">
                    <span class="person"><i class="avatar">${initials(row.name)}</i>${html(row.name)}</span>
                    <span class="load-bar"><i style="width:${Math.round((row.hours / peak) * 100)}%"></i></span>
                    <span class="figure">${Math.round(row.hours)}h</span>
                  </div>`,
                )
                .join('')}</div>`
            : '<div class="chart-empty">Log work against the sprint to see where time goes.</div>'
        }
      </div>
    </div>`;
};

export const sprints = () => {
  const inYear = state.sprints
    .filter((sprint) => (sprint.start || '').startsWith(String(state.year)))
    .sort((a, b) => (b.start || '').localeCompare(a.start || ''));
  const current = activeSprint();

  const row = (sprint) => {
    const stories = state.issues.filter((issue) => issue.sprintId === sprint.id);
    const delivered = stories
      .filter((issue) => issue.status === 'done')
      .reduce((sum, issue) => sum + Number(issue.points || 0), 0);
    const open = stories.length - stories.filter((issue) => issue.status === 'done').length;
    const share = sprint.commitment
      ? Math.min(100, Math.round((delivered / sprint.commitment) * 100))
      : 0;
    const closed = Boolean(sprint.closed_at);
    const isCurrent = sprint.id === current.id && !closed;
    return `<article class="sprint-card${isCurrent ? ' current' : ''}${closed ? ' closed' : ''}">
      <div class="sprint-card-head">
        <div>
          <h3>${html(sprint.name)}</h3>
          <p>${sprint.goal ? html(sprint.goal) : 'No goal set'}</p>
        </div>
        <span class="pill${isCurrent ? ' marked' : ''}">${html(sprint.status)}</span>
      </div>
      <div class="sprint-figures">
        <span><b>${delivered}</b> of ${sprint.commitment} pts</span>
        <span>${html(sprint.start)} → ${html(sprint.end)}</span>
        <span>${open} open ${open === 1 ? 'story' : 'stories'}</span>
      </div>
      <div class="meter"><i style="width:${share}%"></i></div>
      ${
        closed
          ? '<p class="sprint-note">Closed. Kept as history.</p>'
          : `<div class="sprint-card-actions">
              <button class="button outline" data-edit-sprint="${sprint.id}">Edit</button>
              <button class="button outline" data-close-sprint="${sprint.id}">Close sprint</button>
              ${stories.length ? '' : `<button class="button outline danger" data-delete-sprint="${sprint.id}">Delete</button>`}
            </div>`
      }
    </article>`;
  };

  return `${head('Sprints', 'Sprint history', 'Every sprint this team has run, and how each one landed.', '<button class="button dark" id="new-sprint">+ New sprint</button>')}
    <div class="year-nav">
      <button class="button outline" id="prev-year" aria-label="Previous year">←</button>
      <strong>${state.year}</strong>
      <button class="button outline" id="next-year" aria-label="Next year">→</button>
      <span>${inYear.length} ${inYear.length === 1 ? 'sprint' : 'sprints'}</span>
    </div>
    ${
      inYear.length
        ? `<div class="sprint-grid">${inYear.map(row).join('')}</div>`
        : '<div class="chart-empty">No sprints ran in ' + state.year + '.</div>'
    }`;
};

export const calendar = () => {
  const cursor = new Date(`${state.month}-01T12:00:00`);
  const year = cursor.getFullYear();
  const monthIndex = cursor.getMonth();
  const monthName = cursor.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  const iso = (day) => `${state.month}-${String(day).padStart(2, '0')}`;

  // Weeks start Monday, so Sunday (0) sits at the end.
  const firstWeekday = (new Date(year, monthIndex, 1).getDay() + 6) % 7;
  const daysInMonth = new Date(year, monthIndex + 1, 0).getDate();
  const sprint = activeSprint();
  const today = new Date().toISOString().slice(0, 10);

  const byMember = new Map(state.members.map((member) => [member.id, member]));
  const leaveOn = (date) =>
    state.holidays.filter((leave) => date >= leave.start_date && date <= leave.end_date);

  const cells = [];
  for (let blank = 0; blank < firstWeekday; blank += 1) {
    cells.push('<div class="cal-cell empty"></div>');
  }
  for (let day = 1; day <= daysInMonth; day += 1) {
    const date = iso(day);
    const weekday = new Date(year, monthIndex, day).getDay();
    const weekend = weekday === 0 || weekday === 6;
    const inSprint = sprint.start && date >= sprint.start && date <= sprint.end;
    const away = leaveOn(date);
    const chips = away
      .slice(0, 3)
      .map((leave) => {
        const person = byMember.get(leave.member_id);
        const name = person ? person.name : 'Teammate';
        return `<i class="cal-away" title="${html(name)} — ${html(leave.reason || 'Leave')}">${initials(name)}</i>`;
      })
      .join('');
    const classes = [
      'cal-cell',
      weekend ? 'weekend' : '',
      inSprint ? 'in-sprint' : '',
      date === today ? 'today' : '',
      away.length ? 'has-leave' : '',
    ]
      .filter(Boolean)
      .join(' ');
    cells.push(
      `<button class="${classes}" data-book-leave="${date}" aria-label="Book leave on ${date}">
        <span class="cal-day">${day}</span>
        <span class="cal-chips">${chips}${away.length > 3 ? `<i class="cal-away more">+${away.length - 3}</i>` : ''}</span>
      </button>`,
    );
  }

  const upcoming = state.holidays
    .filter((leave) => leave.end_date >= today)
    .sort((a, b) => a.start_date.localeCompare(b.start_date))
    .slice(0, 6)
    .map((leave) => {
      const person = byMember.get(leave.member_id);
      const span =
        leave.start_date === leave.end_date
          ? leave.start_date
          : `${leave.start_date} → ${leave.end_date}`;
      return `<div class="leave-row">
        <span class="person"><i class="avatar">${initials(person ? person.name : '?')}</i>${html(person ? person.name : 'Teammate')}</span>
        <span>${html(span)}</span>
        <span class="reason">${html(leave.reason || 'Leave')}</span>
        <button class="link-danger" data-remove-leave="${leave.id}" aria-label="Remove this leave">Remove</button>
      </div>`;
    })
    .join('');

  return `${head(
    'Calendar',
    'Who is away',
    'Leave reduces the hours the planner has to work with. Click any day to book it.',
    '<button class="button dark" id="add-holiday">+ Book leave <span>↗</span></button>',
  )}
  <div class="panel">
    <div class="panel-head">
      <div><h2>${html(monthName)}</h2><p>${sprint.start ? `${html(sprint.name)} runs ${html(sprint.start)} to ${html(sprint.end)}` : 'No sprint running'}</p></div>
      <div class="month-nav">
        <button class="button outline" id="prev-month" aria-label="Previous month">←</button>
        <button class="button outline" id="this-month">Today</button>
        <button class="button outline" id="next-month" aria-label="Next month">→</button>
      </div>
    </div>
    <div class="cal-scroll"><div class="cal-grid">
      ${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((day) => `<b class="cal-head">${day}</b>`).join('')}
      ${cells.join('')}
    </div></div>
    <p class="cal-legend"><i class="swatch sprint"></i> sprint days <i class="swatch leave"></i> someone away</p>
  </div>
  <div class="section-title" style="margin-top:var(--s6)"><h2>Upcoming leave</h2></div>
  ${upcoming ? `<div class="leave-list">${upcoming}</div>` : '<div class="chart-empty">No leave booked. Click a day above to add some.</div>'}`;
};

export const team = () => {
  const away = (member) => {
    const today = new Date().toISOString().slice(0, 10);
    const days = state.holidays
      .filter((leave) => leave.member_id === member.id && leave.end_date >= today)
      .map((leave) =>
        leave.start_date === leave.end_date
          ? leave.start_date.slice(5)
          : `${leave.start_date.slice(5)}–${leave.end_date.slice(5)}`,
      );
    return days.length ? `Away ${days.slice(0, 2).join(', ')}` : 'No leave booked';
  };
  const rows = state.members
    .map((member) => {
      const stats = memberStats(member);
      return `<div class="team-row" data-member="${member.id}">
        <div class="person"><i class="avatar">${initials(member.name)}</i><span>${html(member.name)}<small>${html(member.role)}</small></span></div>
        <label class="field"><span>Hours a day</span><input type="number" min="1" max="24" step="0.5" value="${member.capacityPerDay ?? 8}" data-field="capacity_hours_per_day" /></label>
        <label class="field wide"><span>Skills the planner matches on</span><input type="text" value="${html(member.skills || '')}" placeholder="React, Postgres, CI" data-field="skills" /></label>
        <div class="team-meta">
          <span class="meter"><i style="width:${Math.min(100, stats.utilization)}%"></i></span>
          <small>${stats.utilization}% used · ${away(member)}</small>
        </div>
        <button class="button outline" data-save-member="${member.id}">Save</button>
      </div>`;
    })
    .join('');
  return `${head('Team', 'People and capacity', 'Hours and skills are what the planner assigns against. Edit them here.', '<button class="button dark" id="invite-team">+ Invite teammate</button>')}
    <div class="panel">
      <div class="panel-head"><div><h2>${state.members.length} ${state.members.length === 1 ? 'person' : 'people'}</h2><p>${state.invites.length} pending ${state.invites.length === 1 ? 'invitation' : 'invitations'}</p></div><button class="button outline" id="book-leave-team">+ Book leave</button></div>
      <div class="team-list">${rows || '<div class="chart-empty">Invite teammates to plan against their capacity.</div>'}</div>
    </div>`;
};

const COLUMNS = [
  ['todo', 'To do'],
  ['in_progress', 'In progress'],
  ['done', 'Done'],
];

const issueCard = (issue) => {
  const owner = state.members.find((member) => member.id === issue.assignee);
  const waiting = (issue.blockedBy || [])
    .map((id) => state.issues.find((item) => item.id === id))
    .filter((blocker) => blocker && blocker.status !== 'done');
  return `<article class="issue-card${waiting.length ? ' blocked' : ''}" draggable="true" data-issue="${issue.id}" tabindex="0" role="button" aria-label="Open ${html(issue.title)}">
    ${waiting.length ? `<p class="blocked-flag" title="${html(waiting.map((b) => b.title).join(', '))}">Waiting on ${html(waiting[0].title)}${waiting.length > 1 ? ` +${waiting.length - 1}` : ''}</p>` : ''}
    <div class="issue-type">${html(issue.type || 'story')}<span>${issue.points} pts</span></div>
    <h3>${html(issue.title)}</h3>
    <div class="issue-foot">
      ${
        owner
          ? `<i class="avatar" title="${html(owner.name)}">${initials(owner.name)}</i><small>${html(owner.name.split(' ')[0])}</small>`
          : '<i class="avatar none" title="Unassigned">–</i><small class="muted">Unassigned</small>'
      }
      ${issue.description ? '<span class="has-note" title="Has a description">≡</span>' : ''}
    </div>
  </article>`;
};

export const work = () => {
  const sprint = activeSprint();
  const query = state.issueQuery.toLowerCase();
  const inSprint = state.issues.filter((issue) => !issue.sprintId || issue.sprintId === sprint.id);
  const visible = inSprint.filter(
    (issue) =>
      (!query ||
        issue.title.toLowerCase().includes(query) ||
        (issue.description || '').toLowerCase().includes(query)) &&
      (state.issueAssignee === 'all' ||
        (state.issueAssignee === 'none'
          ? !issue.assignee
          : issue.assignee === state.issueAssignee)),
  );
  const committed = inSprint.reduce((sum, issue) => sum + Number(issue.points), 0);
  const done = inSprint
    .filter((issue) => issue.status === 'done')
    .reduce((sum, issue) => sum + Number(issue.points), 0);
  const coverage = sprint.commitment ? Math.round((committed / sprint.commitment) * 100) : 0;

  const columns = COLUMNS.map(([status, label]) => {
    const cards = visible.filter((issue) => issue.status === status);
    const points = cards.reduce((sum, issue) => sum + Number(issue.points), 0);
    return `<section class="board-column" data-column="${status}">
      <div class="board-column-head"><h2>${label}</h2><span>${cards.length} · ${points} pts</span></div>
      <div class="board-drop" data-drop="${status}">
        ${cards.map(issueCard).join('') || '<p class="empty-column">Drop work here.</p>'}
      </div>
    </section>`;
  }).join('');

  return `${head(
    'Board',
    'Sprint work',
    state.sprints.length
      ? `Everything committed to ${html(sprint.name)}.`
      : 'Create a sprint, then add the work it commits to.',
    '<button class="button dark" id="new-issue">+ Add story <span>↗</span></button>',
  )}
    <div class="planning-signal">
      <div><span class="eyebrow">Planning signal</span><strong>${committed} / ${sprint.commitment} pts scoped</strong><p>${coverage > 100 ? `Overcommitted by ${committed - sprint.commitment} points.` : `${sprint.commitment - committed} points of sprint room remain.`}</p></div>
      <div class="planning-meter"><i style="width:${Math.min(100, coverage)}%"></i></div>
      <span class="planning-status ${coverage > 100 ? 'warning' : ''}">${done} pts done</span>
    </div>
    <div class="board-tools">
      <label>Find work<input id="issue-search" value="${html(state.issueQuery)}" placeholder="Title or description…" /></label>
      <label>Assignee<select id="issue-assignee"><option value="all">Everyone</option><option value="none"${state.issueAssignee === 'none' ? ' selected' : ''}>Unassigned</option>${state.members
        .map(
          (member) =>
            `<option value="${member.id}"${state.issueAssignee === member.id ? ' selected' : ''}>${html(member.name)}</option>`,
        )
        .join('')}</select></label>
      <span>${visible.length} of ${inSprint.length} issues</span>
    </div>
    <div class="board">${columns}</div>
    ${issuePanel()}`;
};

/** The open story, as a side panel. Nothing else on the board moves. */
/** Every story in the project, wherever it sits. */
const allStories = () => [...state.issues, ...state.backlog];

export const issuePanel = () => {
  const all = allStories();
  const issue = all.find((item) => item.id === state.openIssue);
  if (!issue) return '';
  const blocking = (issue.blockedBy || [])
    .map((id) => {
      const other = all.find((item) => item.id === id);
      return other
        ? `<li class="blocker${other.status === 'done' ? ' done' : ''}">
             <span>${html(other.title)}</span>
             <button class="link-danger" data-unblock="${id}">Remove</button>
           </li>`
        : '';
    })
    .join('');
  const candidates = all
    .filter((item) => item.id !== issue.id && !(issue.blockedBy || []).includes(item.id))
    .map((item) => `<option value="${item.id}">${html(item.title)}</option>`)
    .join('');
  const options = state.members
    .map(
      (member) =>
        `<option value="${member.id}"${member.id === issue.assignee ? ' selected' : ''}>${html(member.name)}</option>`,
    )
    .join('');
  return `<aside class="drawer" id="issue-drawer" role="dialog" aria-modal="true" aria-label="${html(issue.title)}">
    <div class="drawer-head">
      <span class="pill">${html(issue.type || 'story')}</span>
      <button class="drawer-close" id="close-issue" aria-label="Close">✕</button>
    </div>
    <label class="drawer-title">Title<input id="issue-title" value="${html(issue.title)}" /></label>
    <label>Description<textarea id="issue-description" rows="6" placeholder="What needs to happen, and anything that makes it tricky.">${html(issue.description || '')}</textarea></label>
    <div class="drawer-grid">
      <label>Story points<input id="issue-points" type="number" min="0" value="${issue.points}" /></label>
      <label>Status<select id="issue-state">${COLUMNS.map(([status, label]) => `<option value="${status}"${issue.status === status ? ' selected' : ''}>${label}</option>`).join('')}</select></label>
    </div>
    <label>Assignee<select id="issue-owner"><option value="">Unassigned</option>${options}</select></label>
    <div class="blockers">
      <span class="field-label">Waiting on</span>
      ${blocking ? `<ul class="blocker-list">${blocking}</ul>` : '<p class="muted-note">Nothing. This can start whenever.</p>'}
      ${candidates ? `<select id="add-blocker"><option value="">Add a story it waits on…</option>${candidates}</select>` : ''}
    </div>
    <div class="drawer-actions">
      <button class="button dark" id="save-issue" data-issue="${issue.id}">Save changes</button>
      <button class="button" id="cancel-issue">Cancel</button>
    </div>
  </aside>`;
};

export const viewTemplate = () =>
  (
    ({ overview, work, standup, backlog, plan, memory, analytics, sprints, calendar, team })[
      state.view
    ] || overview
  )();

/**
 * The burndown the server computed, as an inline SVG.
 *
 * Points outstanding per working day against a straight ideal line. The actual
 * line stops at today because the server sends null for days that have not
 * happened, and drawing a guess there would be the same lie the old hardcoded
 * bar chart told.
 */
export const burndownChart = () => {
  // Nothing cached and the first sync still running: show the shape of what is
  // coming rather than an empty state that may turn out to be wrong.
  if (!state.summary && !state.hydrated) {
    return '<div class="skeleton chart-skeleton" aria-label="Loading the burndown"></div>';
  }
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
  if (!state.sprints.length && state.hydrated) {
    return `<div class="panel insight"><span class="star">✦</span><p class="eyebrow">Auto summary</p><h2>Your workspace is ready.</h2><p>Create your first sprint to begin turning capacity into a shared plan.</p></div>`;
  }
  if (!narrative) {
    return `<div class="panel insight"><span class="star">✦</span><p class="eyebrow">Auto summary</p><h2>Reading the sprint…</h2><div class="skeleton line"></div><div class="skeleton line"></div><div class="skeleton line short"></div></div>`;
  }
  const signals = (narrative.signals || [])
    .map(
      (signal) =>
        `<li class="signal ${signal.level}"><b>${signal.level}</b><span>${html(signal.message)}${
          // The one signal with a fix the product can propose in a click.
          signal.code === 'over_assigned'
            ? ' <button type="button" data-rebalance>Rebalance the sprint</button>'
            : ''
        }</span></li>`,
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

/**
 * Review a proposed sprint plan before any of it is written.
 *
 * Every estimate and owner is editable here: the plan is a proposal, and what
 * the lead accepts is what gets saved. The workload bars are the honest part --
 * they show the capacity each person actually has once their leave is removed.
 */
export const plan = () => {
  const proposal = state.plan;
  const action = state.planning
    ? '<button class="button dark" disabled>Planning…</button>'
    : `<div class="page-actions">${
        proposal
          ? '<button class="button" id="make-plan">Re-plan <span>↻</span></button>'
          : '<button class="button dark" id="make-plan">Plan this sprint <span>✦</span></button>'
      }<button class="button" id="rebalance" title="Put owned, unfinished work back in the pot and share it out around current leave">Rebalance <span>⇄</span></button></div>`;
  const intro = head(
    'Plan sprint',
    'Assign the work',
    'Estimates and owners proposed from each teammate’s real availability.',
    action,
  );
  if (!state.sprints.length) {
    return `${intro}<div class="chart-empty">Create a sprint first, then add the stories you want planned.</div>`;
  }
  if (!proposal) {
    return `${intro}<div class="chart-empty">Add stories to the board, then plan the sprint. Nothing is saved until you accept it.</div>`;
  }

  const options = (selected) =>
    state.members
      .map(
        (member) =>
          `<option value="${member.id}"${member.id === selected ? ' selected' : ''}>${html(member.name)}</option>`,
      )
      .join('');

  if (!proposal.assignments.length && !proposal.unplanned.length) {
    return `${intro}<div class="chart-empty">${
      proposal.rebalance
        ? 'Nothing on this board is unfinished, so there is no work to move.'
        : 'Every story on this board already has an owner. Rebalance to share them out again around current leave.'
    }</div>`;
  }

  const rows = proposal.assignments
    .map(
      (row) => `<div class="plan-row" data-issue="${row.issue_id}">
        <div class="title">${html(row.title)}</div>
        <input type="number" min="0" step="1" value="${row.story_points}" data-field="points" aria-label="Story points for ${html(row.title)}" />
        <select data-field="assignee" aria-label="Assignee for ${html(row.title)}">${options(row.assignee_id)}</select>
        <div class="why">${html(row.reason)}</div>
      </div>`,
    )
    .join('');

  const unplanned = proposal.unplanned.length
    ? `<div class="plan-unplanned"><p>${proposal.unplanned.length} ${
        proposal.unplanned.length === 1 ? 'story does' : 'stories do'
      } not fit this sprint</p><ul>${proposal.unplanned
        .map((row) => `<li>${html(row.title)} — ${html(row.reason)}</li>`)
        .join('')}</ul>${
        proposal.rebalance
          ? '<p class="plan-note">Accepting takes these off their current owners, so nobody is left holding work there is no time for. They stay on the board, unassigned.</p>'
          : ''
      }</div>`
    : '';

  const load = proposal.workload
    .map((row) => {
      const width = Math.min(100, Math.round(row.utilization_percent));
      // The share that was already theirs, so a plan is not blamed for a
      // backlog someone was carrying before it ran.
      const existing = row.available_hours
        ? Math.min(100, Math.round((row.existing_hours / row.available_hours) * 100))
        : 0;
      const leave = row.holiday_days ? `<em>${row.holiday_days}d leave</em>` : '';
      const note = row.over_capacity
        ? `<em class="over">${Math.round(row.assigned_hours - row.available_hours)}h over</em>`
        : '';
      return `<div class="plan-load-row">
        <span class="name">${html(row.member_name)}${leave}${note}</span>
        <span class="load-bar${row.over_capacity ? ' over' : ''}"><i style="width:${width}%"></i><b style="width:${existing}%"></b></span>
        <span class="figure">${row.assigned_hours}h of ${row.available_hours}h · ${row.assigned_points} pts</span>
      </div>`;
    })
    .join('');

  return `${intro}
    <div class="plan-summary">
      <span>Estimated by <strong>${proposal.generated_by === 'rules' ? 'capacity rules' : html(proposal.generated_by)}</strong></span>
      <span>This team averages <strong>${proposal.hours_per_point}h</strong> per point</span>
      <span><strong>${proposal.assignments.length}</strong> ${proposal.assignments.length === 1 ? 'story' : 'stories'} placed</span>
      <span><strong>${proposal.headroom_percent}%</strong> of each person's time left free</span>
      ${proposal.rebalance ? '<span><strong>Rebalanced</strong>: owned work may change hands</span>' : ''}
    </div>
    ${
      proposal.assignments.length
        ? `<div class="plan-table"><div class="plan-row head"><span>Story</span><span>Points</span><span>Owner</span><span>Why</span></div>${rows}</div>`
        : ''
    }
    ${unplanned}
    <div class="section-title" style="margin-top:var(--s6)"><h2>Resulting workload</h2></div>
    <div class="plan-load">${load}</div>
    <p class="plan-legend"><b class="key-planned"></b> total load <b class="key-existing"></b> already assigned before this plan</p>
    <div class="plan-actions">
      <button class="button dark" id="apply-plan">Accept and assign <span>↗</span></button>
      <button class="button" id="discard-plan">Discard</button>
      <span class="spacer">Nothing is written until you accept.</span>
    </div>`;
};

/** Work collected but not yet committed to a sprint. */
export const backlog = () => {
  const sprint = activeSprint();
  const points = state.backlog.reduce((sum, issue) => sum + Number(issue.points || 0), 0);
  const action = state.sprints.length
    ? `<button class="button dark" id="plan-from-backlog">Plan into ${html(sprint.name)} <span>✦</span></button>`
    : '';
  const rows = state.backlog
    .map(
      (issue) => `<div class="backlog-row" data-issue="${issue.id}">
      <span class="pill">${html(issue.type || 'story')}</span>
      <div class="backlog-title">
        <strong>${html(issue.title)}</strong>
        ${issue.description ? `<small>${html(issue.description.slice(0, 110))}${issue.description.length > 110 ? '…' : ''}</small>` : ''}
      </div>
      <span class="figure">${issue.points || '—'} pts</span>
      <button class="button outline" data-to-sprint="${issue.id}"${state.sprints.length ? '' : ' disabled'}>To sprint</button>
      <button class="link-danger" data-drop-issue="${issue.id}">Delete</button>
    </div>`,
    )
    .join('');

  return `${head('Backlog', 'Work waiting to be scheduled', `${state.backlog.length} ${state.backlog.length === 1 ? 'story' : 'stories'}, ${points} points collected.`, `<button class="button" id="new-backlog-issue">+ Add story</button>${action}`)}
    ${
      rows
        ? `<div class="backlog-list">${rows}</div>`
        : '<div class="chart-empty">Nothing waiting. Stories you add without a sprint collect here, and unfinished work returns here when a sprint closes.</div>'
    }`;
};

const MEMORY_KINDS = ['fact', 'decision', 'preference', 'event'];

/** Today as YYYY-MM-DD where the person is, not in UTC. */
export const localDay = (at = new Date()) => {
  const shifted = new Date(at.getTime() - at.getTimezoneOffset() * 60000);
  return shifted.toISOString().slice(0, 10);
};

const dayLabel = (day) =>
  new Date(`${day}T00:00:00`).toLocaleDateString(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });

/** Review periods worth offering: this and recent quarters, halves and years. */
export const periodOptions = (now = new Date()) => {
  const year = now.getFullYear();
  const quarter = Math.floor(now.getMonth() / 3) + 1;
  const half = now.getMonth() < 6 ? 1 : 2;
  const soFar = (back) => (back === 0 ? ' (so far)' : '');
  return [
    [
      'Quarter',
      [0, 1, 2, 3].map((back) => {
        const index = quarter - back + (quarter - back < 1 ? 4 : 0);
        const inYear = year - (quarter - back < 1 ? 1 : 0);
        return [`${inYear}-Q${index}`, `Q${index} ${inYear}${soFar(back)}`];
      }),
    ],
    [
      'Half year',
      [0, 1].map((back) => {
        const index = half - back || 2;
        const inYear = year - (half - back < 1 ? 1 : 0);
        return [`${inYear}-H${index}`, `H${index} ${inYear}${soFar(back)}`];
      }),
    ],
    ['Year', [0, 1].map((back) => [`${year - back}`, `${year - back}${soFar(back)}`])],
  ];
};

/** A review as plain text, to paste into one-to-one notes. */
export const reviewAsText = (review) =>
  [
    `${review.member_name}, ${review.period} (${review.start} to ${review.end})`,
    '',
    review.summary,
    review.developer && `\nAs a developer: ${review.developer}`,
    review.team_player && `As a team player: ${review.team_player}`,
    review.highlights.length &&
      `\nHighlights:\n${review.highlights.map((h) => `- ${h}`).join('\n')}`,
    `\nCounted: ${review.entries_logged} journal entries on ${review.days_logged} of ${review.working_days} working days; ${review.stories_completed} stories finished (${review.points_completed} points); ${review.hours_logged} hours logged; ${review.leave_days} days of leave.`,
    review.completed_titles.length &&
      `\nStories finished:\n${review.completed_titles.map((t) => `- ${t}`).join('\n')}`,
    review.entries.length &&
      `\nJournal:\n${review.entries.map((e) => `${e.day}  ${e.text}`).join('\n')}`,
  ]
    .filter((line) => line || line === '')
    .join('\n');

/**
 * The daily journal: what you got done, a line each.
 *
 * Private to its writer and the project lead. The point is that nothing done
 * in March is forgotten by the time a one-to-one asks about it in June.
 */
const journal = (tabs) => {
  const today = localDay();
  const days = [];
  for (const entry of state.journal) {
    const last = days.at(-1);
    if (last?.day === entry.day) last.entries.push(entry);
    else days.push({ day: entry.day, entries: [entry] });
  }
  return `${head(
    'Work memory',
    'What you got done',
    'A line for each thing you did. Your reviews are written from this, and only you and the project lead can read it.',
  )}
  ${tabs}
  <section class="panel journal-panel">
    <form id="journal-form" class="journal-form">
      <label class="journal-day-field">Day<input type="date" id="journal-day" value="${state.journalDay || today}" max="${today}" required /></label>
      <textarea id="journal-text" rows="5" aria-label="What you got done, one thing per line" placeholder="One thing per line&#10;Fixed the flaky checkout test&#10;Reviewed Grace's billing PR&#10;Paired with Ada on the search index"></textarea>
      <div class="plan-actions"><button class="button dark" type="submit">Add to journal <span>↗</span></button><span class="spacer">Each line becomes its own entry.</span></div>
    </form>
  </section>
  ${
    days.length
      ? `<div class="journal-days">${days
          .map(
            ({ day, entries }) => `<section class="journal-day">
          <h3>${html(dayLabel(day))}<small>${entries.length} ${entries.length === 1 ? 'thing' : 'things'}</small></h3>
          <ul>${entries
            .map(
              (entry) =>
                `<li><span>${html(entry.text)}</span><button class="link-danger" data-unlog="${entry.id}" aria-label="Remove: ${html(entry.text)}">Remove</button></li>`,
            )
            .join('')}</ul>
        </section>`,
          )
          .join('')}</div>`
      : '<div class="chart-empty">Nothing in the last 30 days. Add today’s work above: at review time it is the difference between remembering five things and remembering all of them.</div>'
  }`;
};

/**
 * Quarter, half and year reviews, written from the journal and the board.
 *
 * A lead can open anyone's; everyone else only their own.
 */
const reviews = (tabs) => {
  const lead = state.project?.owner_id === state.user?.id;
  const groups = periodOptions();
  const period = state.reviewPeriod || groups[0][1][0][0];
  const member = state.reviewMember || state.user?.id;
  const review = state.review;
  const controls = `<div class="board-tools review-tools">
    ${
      lead
        ? `<label>Person<select id="review-member">${state.members
            .map(
              (person) =>
                `<option value="${person.id}"${person.id === member ? ' selected' : ''}>${html(person.name)}</option>`,
            )
            .join('')}</select></label>`
        : ''
    }
    <label>Period<select id="review-period">${groups
      .map(
        ([label, options]) =>
          `<optgroup label="${label}">${options
            .map(
              ([value, name]) =>
                `<option value="${value}"${value === period ? ' selected' : ''}>${name}</option>`,
            )
            .join('')}</optgroup>`,
      )
      .join('')}</select></label>
    <button class="button dark" id="write-review"${state.reviewing ? ' disabled' : ''}>${state.reviewing ? 'Reading the record…' : 'Write review'}</button>
  </div>`;

  const intro = head(
    'Work memory',
    'Reviews',
    lead
      ? 'A quarter, half or year of anyone’s work, for a one-to-one. Written from their journal, the stories they finished, their hours and their leave.'
      : 'A quarter, half or year of your work, for your one-to-one. Only you and the project lead can open it.',
  );
  if (!review) {
    return `${intro}${tabs}${controls}<div class="chart-empty">Pick a period and write the review. Nothing is judged from the numbers alone.</div>`;
  }

  const tile = (value, label, note) =>
    `<div class="stat"><strong>${value}</strong><span>${label}</span><small>${note}</small></div>`;
  const months = [];
  for (const entry of review.entries) {
    const month = entry.day.slice(0, 7);
    const last = months.at(-1);
    if (last?.month === month) last.entries.push(entry);
    else months.push({ month, entries: [entry] });
  }
  const written = review.generated_by !== 'rules';

  return `${intro}${tabs}${controls}
  <div class="stats">${[
    tile(
      review.entries_logged,
      'Journal entries',
      `on ${review.days_logged} of ${review.working_days} working days`,
    ),
    tile(review.stories_completed, 'Stories finished', `${review.points_completed} points`),
    tile(`${review.hours_logged}h`, 'Hours logged', 'against sprints'),
    tile(review.leave_days, 'Days of leave', 'not counted as gaps'),
  ].join('')}</div>
  <section class="panel review-panel">
    <p class="eyebrow">${html(review.member_name)} · ${html(review.period)} · ${html(review.start)} to ${html(review.end)}</p>
    <h2>Summary</h2>
    <p>${html(review.summary)}</p>
    ${
      written
        ? `<div class="review-columns">
        <div><h3>As a developer</h3><p>${html(review.developer)}</p></div>
        <div><h3>As a team player</h3><p>${html(review.team_player)}</p></div>
      </div>
      ${review.highlights.length ? `<h3>Highlights</h3><ul class="review-highlights">${review.highlights.map((item) => `<li>${html(item)}</li>`).join('')}</ul>` : ''}`
        : ''
    }
    <div class="plan-actions">
      <button class="button" id="copy-review">Copy for a one-to-one</button>
      <span class="spacer">${
        written
          ? `Written by ${html(review.generated_by)} from the record below. Check it against the record before relying on it.`
          : 'Written remarks need a model to be configured. Everything counted and recorded is below.'
      }</span>
    </div>
  </section>
  ${
    review.completed_titles.length
      ? `<div class="section-title" style="margin-top:var(--s6)"><h2>Stories finished</h2></div><ul class="review-record">${review.completed_titles.map((title) => `<li>${html(title)}</li>`).join('')}</ul>`
      : ''
  }
  <div class="section-title" style="margin-top:var(--s6)"><h2>The journal</h2></div>
  ${
    months.length
      ? months
          .map(
            ({ month, entries }) => `<details class="review-month" open>
        <summary>${html(new Date(`${month}-01T00:00:00`).toLocaleDateString(undefined, { month: 'long', year: 'numeric' }))}<small>${entries.length} ${entries.length === 1 ? 'entry' : 'entries'}</small></summary>
        <ul class="review-record">${entries.map((entry) => `<li><time>${html(entry.day.slice(5))}</time>${html(entry.text)}</li>`).join('')}</ul>
      </details>`,
          )
          .join('')
      : '<div class="chart-empty">No journal entries in this period.</div>'
  }`;
};

const MEMORY_TABS = [
  ['journal', 'My journal'],
  ['reviews', 'Reviews'],
  ['knowledge', 'Team knowledge'],
];

export const memory = () => {
  const tabs = `<div class="memory-tabs" role="tablist">${MEMORY_TABS.map(
    ([id, label]) =>
      `<button type="button" role="tab" class="memory-tab${state.memoryTab === id ? ' active' : ''}" data-memory-tab="${id}" aria-selected="${state.memoryTab === id}">${label}</button>`,
  ).join('')}</div>`;
  return ({ journal, reviews, knowledge }[state.memoryTab] || journal)(tabs);
};

/**
 * The team's work memory: ask it, feed it notes, see what it holds.
 *
 * Answers show the memories they came from, so a reader can check them rather
 * than trust prose. Extracted notes are a proposal, like a sprint plan: nothing
 * is kept until someone ticks it.
 */
const knowledge = (tabs) => {
  const nameOf = (id) => state.members.find((member) => member.id === id)?.name;
  const sources = (items) =>
    items.length
      ? `<ol class="memory-sources">${items
          .map(
            (item) => `<li><span class="pill">${html(item.kind)}</span>${html(item.summary)}</li>`,
          )
          .join('')}</ol>`
      : '';
  const thread = state.memoryThread
    .map(
      (turn) => `<div class="memory-turn">
        <p class="memory-q">${html(turn.question)}</p>
        <div class="memory-a">
          <p>${html(turn.answer)}</p>
          ${sources(turn.sources)}
          ${
            turn.sources.length
              ? `<small>${turn.generated_by === 'rules' ? 'Matched from the team memory' : `Written by ${html(turn.generated_by)} from the notes above`}</small>`
              : ''
          }
        </div>
      </div>`,
    )
    .join('');
  const pending = state.memoryPending
    ? `<div class="memory-turn"><p class="memory-q">${html(state.memoryPending)}</p><div class="memory-a"><div class="skeleton line"></div><div class="skeleton line short"></div></div></div>`
    : '';

  const ask = `<section class="panel memory-ask">
    <div class="panel-head"><div><h2>Ask</h2><p>Answers come only from what the team has recorded.</p></div></div>
    ${
      thread || pending
        ? `<div class="memory-thread">${thread}${pending}</div>`
        : '<p class="muted-note">Try “why did checkout slip?” or “who knows the billing service?”</p>'
    }
    <form class="memory-ask-form" id="memory-ask-form">
      <input id="memory-question" maxlength="500" autocomplete="off" aria-label="Ask the team memory" placeholder="Ask about a decision, a person, a past sprint…" />
      <button class="button dark" type="submit"${state.memoryPending ? ' disabled' : ''}>Ask</button>
    </form>
  </section>`;

  const proposals = state.memoryProposals;
  const notes = `<section class="panel memory-notes">
    <div class="panel-head"><div><h2>From notes</h2><p>Paste retro or meeting notes. Nothing is kept until you tick it.</p></div></div>
    ${
      proposals
        ? proposals.length
          ? `<ul class="memory-proposals">${proposals
              .map(
                (item, index) => `<li><label>
                  <input type="checkbox" data-proposal="${index}" checked />
                  <span class="pill">${html(item.kind)}</span>
                  <span>${html(item.summary)}${item.member_id && nameOf(item.member_id) ? `<small>about ${html(nameOf(item.member_id))}</small>` : ''}</span>
                </label></li>`,
              )
              .join('')}</ul>
            <div class="plan-actions"><button class="button dark" id="keep-proposals">Remember ticked <span>↗</span></button><button class="button" id="discard-proposals">Discard</button></div>`
          : `<p class="muted-note">Nothing in those notes looked worth keeping.</p><div class="plan-actions"><button class="button" id="discard-proposals">Try other notes</button></div>`
        : `<textarea id="memory-notes-text" rows="6" maxlength="8000" aria-label="Notes to pull memory from" placeholder="- Grace will own the billing migration&#10;- We agreed: no releases on Fridays"></textarea>
          <div class="plan-actions"><button class="button" id="extract-memory"${state.memoryExtracting ? ' disabled' : ''}>${state.memoryExtracting ? 'Reading…' : 'Find what to remember'}</button></div>`
    }
  </section>`;

  const query = state.memoryQuery.trim().toLowerCase();
  const shown = state.memories.filter(
    (item) =>
      (state.memoryKind === 'all' || item.kind === state.memoryKind) &&
      (!query || `${item.summary} ${nameOf(item.member_id) || ''}`.toLowerCase().includes(query)),
  );
  const rows = shown
    .map(
      (item) => `<div class="backlog-row memory-row">
      <span class="pill">${html(item.kind)}</span>
      <div class="backlog-title">
        <strong>${html(item.summary)}</strong>
        <small>${[
          item.member_id && nameOf(item.member_id) ? `About ${html(nameOf(item.member_id))}` : '',
          item.author_id
            ? `recorded by ${html(nameOf(item.author_id) || 'a former member')}`
            : 'recorded automatically',
          html(item.created_at.slice(0, 10)),
        ]
          .filter(Boolean)
          .join(' · ')}</small>
      </div>
      <button class="link-danger" data-forget="${item.id}" aria-label="Forget: ${html(item.summary)}">Forget</button>
    </div>`,
    )
    .join('');

  return `${head(
    'Work memory',
    'What the team knows',
    `${state.memories.length} ${state.memories.length === 1 ? 'memory' : 'memories'}. The planner reads what is recorded about each person.`,
    '<button class="button dark" id="remember">Remember something <span>+</span></button>',
  )}
  ${tabs}
  <div class="grid-two memory-grid">${ask}${notes}</div>
  <div class="section-title" style="margin-top:var(--s6)"><h2>Recorded</h2></div>
  <div class="board-tools memory-tools">
    <div class="memory-kinds" role="group" aria-label="Filter by kind">${['all', ...MEMORY_KINDS]
      .map(
        (kind) =>
          `<button type="button" class="chip${state.memoryKind === kind ? ' active' : ''}" data-memory-kind="${kind}" aria-pressed="${state.memoryKind === kind}">${kind}</button>`,
      )
      .join('')}</div>
    <input id="memory-search" type="search" value="${html(state.memoryQuery)}" placeholder="Search memory" aria-label="Search memory" />
  </div>
  ${
    rows
      ? `<div class="backlog-list">${rows}</div>`
      : `<div class="chart-empty">${
          state.memories.length
            ? 'Nothing recorded matches that.'
            : 'Nothing recorded yet. Closing a sprint and moving work between people record themselves; add what only people know with Remember.'
        }</div>`
  }`;
};

/**
 * The daily standup.
 *
 * Read off the board rather than typed by anyone: what each person finished
 * since the last working day, what they have running, and what is in their way.
 * Nothing here is generated prose -- the value is that every line is a fact
 * somebody can check.
 */
export const standup = () => {
  const report = state.standup;
  const sprint = activeSprint();
  if (!state.sprints.length) {
    return `${head('Standup', 'Where everyone is', 'A sprint has to be running first.')}<div class="chart-empty">Start a sprint and the standup writes itself.</div>`;
  }
  if (!report) {
    return `${head('Standup', 'Where everyone is', 'Reading the board…')}<div class="skeleton chart-skeleton"></div>`;
  }

  const list = (items, className = '') =>
    items.map((item) => `<li class="${className}">${html(item)}</li>`).join('');

  const person = (row) => `<article class="standup-person${row.quiet ? ' quiet' : ''}">
    <div class="standup-who">
      <i class="avatar">${initials(row.member_name)}</i>
      <div>
        <strong>${html(row.member_name)}</strong>
        <small>${row.hours_logged ? `${row.hours_logged}h logged` : 'no hours logged'}</small>
      </div>
      ${row.quiet ? '<span class="pill">quiet</span>' : ''}
    </div>
    <div class="standup-cols">
      <div>
        <span class="standup-label">Finished</span>
        ${row.finished.length ? `<ul>${list(row.finished)}</ul>` : '<p class="muted-note">Nothing yet.</p>'}
      </div>
      <div>
        <span class="standup-label">In flight</span>
        ${row.in_flight.length ? `<ul>${list(row.in_flight)}</ul>` : '<p class="muted-note">Nothing running.</p>'}
      </div>
      <div>
        <span class="standup-label">In the way</span>
        ${
          row.blocked.length
            ? `<ul>${row.blocked
                .map(
                  (item) =>
                    `<li class="blocked-item">${html(item.title)}<small>waiting on ${html(item.waiting_on.join(', '))}</small></li>`,
                )
                .join('')}</ul>`
            : '<p class="muted-note">Nothing.</p>'
        }
      </div>
    </div>
  </article>`;

  return `${head(
    'Standup',
    'Where everyone is',
    `Since ${html(report.since)} · ${report.days_left} working ${report.days_left === 1 ? 'day' : 'days'} and ${report.points_left} points left in ${html(sprint.name)}.`,
  )}
  ${
    report.ownerless_in_flight.length
      ? `<div class="plan-unplanned"><p>${report.ownerless_in_flight.length} in flight with nobody's name on it</p><ul>${list(report.ownerless_in_flight)}</ul></div>`
      : ''
  }
  <div class="standup-list">${report.people.map(person).join('')}</div>`;
};

/**
 * How long the outstanding work is likely to take.
 *
 * Shown as a range across the team's slowest and fastest finished sprints,
 * because a single number reads as a promise. When there is not enough history
 * the caveats are the answer.
 */
export const forecastPanel = () => {
  const f = state.forecast;
  if (!f) return '';
  const caveats = f.caveats.length
    ? `<ul class="forecast-caveats">${f.caveats.map((c) => `<li>${html(c)}</li>`).join('')}</ul>`
    : '';

  if (f.sprints_if_typical === null) {
    return `<div class="panel forecast">
      <div class="panel-head"><div><h2>Forecast</h2><p>When the outstanding work lands</p></div></div>
      <p class="chart-empty">Not enough finished sprints to say yet.</p>
      ${caveats}
    </div>`;
  }

  const plural = (n) => `${n} ${n === 1 ? 'sprint' : 'sprints'}`;
  return `<div class="panel forecast">
    <div class="panel-head">
      <div><h2>Forecast</h2><p>${f.backlog_points} points outstanding</p></div>
      <span class="pill ${f.confidence === 'fair' ? 'marked' : ''}">${html(f.confidence)} confidence</span>
    </div>
    <div class="forecast-range">
      <div><span class="forecast-label">If it goes slowly</span><strong>${plural(f.sprints_if_slow)}</strong><small>${f.slowest} pts a sprint</small></div>
      <div class="likely"><span class="forecast-label">Typically</span><strong>${plural(f.sprints_if_typical)}</strong><small>${f.average_velocity} pts a sprint</small></div>
      <div><span class="forecast-label">If it goes well</span><strong>${plural(f.sprints_if_fast)}</strong><small>${f.fastest} pts a sprint</small></div>
    </div>
    ${f.finish_if_typical ? `<p class="forecast-date">At the usual pace that finishes around <strong>${html(f.finish_if_typical)}</strong>.</p>` : ''}
    ${caveats}
  </div>`;
};
