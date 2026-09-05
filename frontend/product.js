import { html, notify, uid } from './modules/format.js';
import { activeSprint, persist, record, state } from './modules/state.js';
import { SYNCED, syncProjectFromApi, syncProjectsFromApi } from './modules/sync.js';
import { appTemplate, authTemplate, invitationTemplate } from './modules/views.js';
import { apiRequest, authRequest } from './modules/api.js';

// The shell: renders the current state, wires the DOM to actions, and owns
// the actions themselves.
// Every render replaces the whole document, which drops focus and the caret.
// Anything with an id is restored afterwards, so typing survives a re-render.
// ponytail: a full-body rewrite per keystroke. Scope renders to the panel that
// changed if the board ever grows large enough for this to feel slow.
const captureFocus = () => {
  const active = document.activeElement;
  if (!active?.id || active === document.body) return null;
  try {
    return { id: active.id, start: active.selectionStart, end: active.selectionEnd };
  } catch {
    return { id: active.id, start: null, end: null }; // number inputs throw on selectionStart
  }
};
const restoreFocus = (captured) => {
  if (!captured) return;
  const element = document.getElementById(captured.id);
  if (!element) return;
  element.focus();
  if (captured.start === null) return;
  try {
    element.setSelectionRange(captured.start, captured.end);
  } catch {
    /* Not a field that carries a selection. */
  }
};
document.addEventListener(SYNCED, () => render());

const render = () => {
  const captured = captureFocus();
  document.body.innerHTML = state.user
    ? state.inviteId
      ? invitationTemplate()
      : appTemplate()
    : authTemplate('signin');
  bind();
  restoreFocus(captured);
};

/**
 * Data changed: cache it, repaint, and ask the API for the authoritative version.
 *
 * Use this after anything that mutates the workspace. Use render() alone when
 * only the view changed -- a tab, a filter, a closed modal -- so switching tabs
 * or typing in the search box does not refetch the whole workspace.
 */
const commit = () => {
  commit();
  syncProjectsFromApi();
  syncProjectFromApi();
};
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
        document.querySelector('#project-picker').remove();
        commit();
      }),
  );
};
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
      else commit();
    };
  document.querySelector('#logout')?.addEventListener('click', async () => {
    // Revoke server-side first, while the token is still valid. If that fails
    // the local session still ends -- a signed-out user must not stay signed in
    // because the network did not cooperate.
    try {
      await apiRequest('/auth/logout', { method: 'POST' }, state.token);
    } catch {
      /* The token expires on its own within the week. */
    }
    state.user = null;
    state.token = '';
    state.project = null;
    state.projects = [];
    state.members = [];
    state.sprints = [];
    state.issues = [];
    state.logs = [];
    state.summary = null;
    state.narrative = null;
    state.activities = [];
    persist();
    render();
  });
  document.querySelectorAll('[data-view]').forEach(
    (button) =>
      (button.onclick = (event) => {
        event.preventDefault();
        state.view = button.dataset.view;
        persist();
        render();
      }),
  );
  document.querySelector('#project-switch')?.addEventListener('click', () => modal('project'));
  document.querySelector('#invite-side')?.addEventListener('click', () => modal('invite'));
  document.querySelector('#invite-team')?.addEventListener('click', () => modal('invite'));
  document.querySelector('#add-holiday')?.addEventListener('click', () => modal('holiday'));
  document.querySelector('#new-issue')?.addEventListener('click', () => modal('issue'));
  const sprintPath = () => {
    const sprint = activeSprint();
    return state.project?.id && sprint?.id && state.sprints.length
      ? `/projects/${state.project.id}/sprints/${sprint.id}`
      : null;
  };

  const requestPlan = async (button) => {
    const path = sprintPath();
    if (!path) return notify('Create a sprint before planning it.');
    button.disabled = true;
    button.textContent = 'Planning…';
    try {
      state.plan = await apiRequest(`${path}/plan`, { method: 'POST' }, state.token);
      persist();
      render();
    } catch (error) {
      notify(error.message || 'Could not plan this sprint.');
      render();
    }
  };
  document
    .querySelector('#make-plan')
    ?.addEventListener('click', (event) => requestPlan(event.target));
  document
    .querySelector('#replan')
    ?.addEventListener('click', (event) => requestPlan(event.target));
  document.querySelector('#discard-plan')?.addEventListener('click', () => {
    state.plan = null;
    persist();
    render();
  });
  document.querySelector('#apply-plan')?.addEventListener('click', async (event) => {
    const path = sprintPath();
    if (!path || !state.plan) return;
    // Read the rows rather than the plan: the lead may have edited them.
    const rows = [...document.querySelectorAll('.plan-row[data-issue]')].map((row) => ({
      issue_id: row.dataset.issue,
      story_points: Number(row.querySelector('[data-field="points"]').value) || 0,
      assignee_id: row.querySelector('[data-field="assignee"]').value,
    }));
    event.target.disabled = true;
    event.target.textContent = 'Assigning…';
    try {
      await apiRequest(
        `${path}/plan/apply`,
        { method: 'POST', body: JSON.stringify(rows) },
        state.token,
      );
      record(`${state.user.name} assigned ${rows.length} stories`, 'success');
      state.plan = null;
      state.view = 'work';
      commit();
      notify(`${rows.length} stories assigned.`);
    } catch (error) {
      notify(error.message || 'Could not apply the plan.');
      render();
    }
  });
  document.querySelector('#refresh-narrative')?.addEventListener('click', (event) => {
    event.target.textContent = 'reading…';
    syncProjectFromApi();
  });
  document.querySelector('#issue-search')?.addEventListener('input', (event) => {
    state.issueQuery = event.target.value;
    render();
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
  commit();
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
      else commit();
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
    document.querySelector('#modal').remove();
    commit();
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
    document.querySelector('#modal').remove();
    commit();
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
    commit();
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
    commit();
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
syncProjectsFromApi();
syncProjectFromApi();
