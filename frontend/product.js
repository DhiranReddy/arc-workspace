import { html, notify, paintToasts, uid } from './modules/format.js';
import { activeSprint, persist, record, state } from './modules/state.js';
import { SYNCED, syncProjectFromApi, syncProjectsFromApi } from './modules/sync.js';
import { appTemplate, authTemplate, invitationTemplate, reviewAsText } from './modules/views.js';
import { apiRequest, authRequest } from './modules/api.js';
import { commands, filterCommands, paletteTemplate } from './modules/palette.js';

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
  paintToasts(); // The rewrite above removed them.
};

/**
 * Data changed: cache it, repaint, and ask the API for the authoritative version.
 *
 * Use this after anything that mutates the workspace. Use render() alone when
 * only the view changed -- a tab, a filter, a closed modal -- so switching tabs
 * or typing in the search box does not refetch the whole workspace.
 */
const commit = () => {
  persist();
  render();
  syncProjectsFromApi();
  syncProjectFromApi();
};
const openPalette = () => {
  if (document.querySelector('#palette')) return;
  const actions = {
    goTo: (view) => {
      state.view = view;
      persist();
      render();
    },
    modal,
    newSprint: () => newSprint(),
    plan: () => planSprint(),
    switchProject: () => projectPicker(),
    logout: () => document.querySelector('#logout')?.click(),
    openIssue: (id) => {
      state.view = 'work';
      state.openIssue = id;
      persist();
      render();
    },
  };
  const all = commands(actions);
  let active = 0;
  let matches = filterCommands(all, '');

  document.body.insertAdjacentHTML(
    'beforeend',
    `<div class="palette-backdrop" id="palette"><div class="palette" role="dialog" aria-modal="true" aria-label="Command palette">
      <input id="palette-input" placeholder="Search views, stories and actions…" autocomplete="off" aria-label="Command palette" />
      <div class="palette-list" id="palette-list">${paletteTemplate(matches, active)}</div>
      <p class="palette-foot"><kbd>↑</kbd><kbd>↓</kbd> move <kbd>↵</kbd> open <kbd>esc</kbd> close</p>
    </div></div>`,
  );
  const backdrop = document.querySelector('#palette');
  const input = document.querySelector('#palette-input');
  const list = document.querySelector('#palette-list');
  const close = () => backdrop.remove();
  const choose = (index) => {
    const command = matches[index];
    if (!command) return;
    close();
    command.run();
  };
  const repaint = () => {
    list.innerHTML = paletteTemplate(matches, active);
    list.querySelectorAll('[data-index]').forEach((item) => {
      item.onclick = () => choose(Number(item.dataset.index));
    });
    list.querySelector('.palette-item.active')?.scrollIntoView({ block: 'nearest' });
  };
  repaint();

  input.oninput = () => {
    matches = filterCommands(all, input.value);
    active = 0;
    repaint();
  };
  input.onkeydown = (event) => {
    if (event.key === 'ArrowDown' || (event.key === 'n' && event.ctrlKey)) {
      event.preventDefault();
      active = (active + 1) % Math.max(1, matches.length);
      repaint();
    } else if (event.key === 'ArrowUp' || (event.key === 'p' && event.ctrlKey)) {
      event.preventDefault();
      active = (active - 1 + matches.length) % Math.max(1, matches.length);
      repaint();
    } else if (event.key === 'Enter') {
      event.preventDefault();
      choose(active);
    } else if (event.key === 'Escape') {
      close();
    }
  };
  backdrop.onclick = (event) => {
    if (event.target === backdrop) close();
  };
  input.focus();
};

document.addEventListener('keydown', (event) => {
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '');
  if ((event.key === 'k' && (event.metaKey || event.ctrlKey)) || (event.key === '/' && !typing)) {
    if (!state.user) return;
    event.preventDefault();
    openPalette();
  }
});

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
        // One team's memory must not linger on screen in another's workspace.
        state.memories = [];
        state.memoryThread = [];
        state.memoryProposals = null;
        state.journal = [];
        state.review = null;
        state.reviewMember = '';
        document.querySelector('#project-picker').remove();
        commit();
      }),
  );
};
/**
 * Modals, one definition each.
 *
 * Every one of these writes through the API. Two of them used to write only to
 * local storage, so booked leave never reached the planner and new stories
 * never reached the board; the API-backed ones were bolted on as capturing
 * submit listeners that guessed the form's identity from its fields.
 */
const people = (selected) =>
  state.members
    .map(
      (member) =>
        `<option value="${member.id}"${member.id === selected ? ' selected' : ''}>${html(member.name)}</option>`,
    )
    .join('');

const MODALS = {
  project: {
    eyebrow: 'New workspace',
    title: 'Create a project',
    blurb: 'You become the project lead automatically.',
    submit: 'Create project',
    fields: () => `
      <label>Project name<input name="name" required placeholder="Atlas launch" /></label>
      <label>Project key<input name="key" required maxlength="10" placeholder="ATL" /></label>`,
    run: async (data) => {
      state.project = await apiRequest(
        '/projects',
        { method: 'POST', body: JSON.stringify({ name: data.name, key: data.key.toUpperCase() }) },
        state.token,
      );
      record(`${state.user.name} created ${state.project.name}`, 'success');
      return `${state.project.name} created. You are project lead.`;
    },
  },
  holiday: {
    eyebrow: 'Time away',
    title: 'Book leave',
    blurb: 'These hours come straight out of what the planner has to work with.',
    submit: 'Book leave',
    fields: (options = {}) => {
      const start = options.start || new Date().toISOString().slice(0, 10);
      return `
      <label>Person<select name="member_id">${people(state.user?.id)}</select></label>
      <label>First day<input name="start_date" type="date" required value="${start}" /></label>
      <label>Last day<input name="end_date" type="date" required value="${start}" /></label>
      <label>Reason<input name="reason" maxlength="120" placeholder="Annual leave" /></label>`;
    },
    run: async (data) => {
      await apiRequest(
        `/projects/${state.project.id}/holidays`,
        {
          method: 'POST',
          body: JSON.stringify({ ...data, reason: data.reason || 'Leave' }),
        },
        state.token,
      );
      const person = state.members.find((member) => member.id === data.member_id);
      record(`${person?.name || 'A teammate'} booked leave`, 'warning');
      return 'Leave booked. Capacity updated.';
    },
  },
  memory: {
    eyebrow: 'Work memory',
    title: 'Remember something',
    blurb: 'Write it so someone joining next quarter would understand it.',
    submit: 'Remember',
    fields: () => `
      <label>What to remember<textarea name="summary" required maxlength="280" placeholder="Only Grace can deploy the billing service."></textarea></label>
      <label>Kind<select name="kind"><option value="fact">Fact</option><option value="decision">Decision</option><option value="preference">Preference</option><option value="event">Event</option></select></label>
      <label>About<select name="member_id"><option value="">The whole team</option>${people()}</select></label>`,
    run: async (data) => {
      await apiRequest(
        `/projects/${state.project.id}/memories`,
        {
          method: 'POST',
          body: JSON.stringify([
            { summary: data.summary, kind: data.kind, member_id: data.member_id || null },
          ]),
        },
        state.token,
      );
      record(`${state.user.name} added to the team memory`, 'success');
      return 'Remembered.';
    },
  },
  issue: {
    eyebrow: 'Sprint planning',
    title: 'Add a story',
    blurb: 'Describe the work. Leave points and owner empty and the planner will propose them.',
    submit: 'Add story',
    fields: () => `
      <label>Title<input name="title" required placeholder="Rebuild the checkout form" /></label>
      <label>Description<textarea name="description" placeholder="What needs to happen, and anything that makes it tricky."></textarea></label>
      <label>Type<select name="issue_type"><option value="story">Story</option><option value="feature">Feature</option><option value="task">Task</option><option value="bug">Bug</option></select></label>
      <label>Story points<input name="story_points" type="number" min="0" value="0" /></label>
      <label>Assignee<select name="assignee_id"><option value="">Let the planner decide</option>${people()}</select></label>`,
    run: async (data, options = {}) => {
      const sprint = activeSprint();
      await apiRequest(
        `/projects/${state.project.id}/issues`,
        {
          method: 'POST',
          body: JSON.stringify({
            // Omitted for a backlog story: work is collected before it is scheduled.
            sprint_id: options.backlog || !state.sprints.length ? null : sprint.id,
            title: data.title,
            description: data.description || '',
            issue_type: data.issue_type,
            story_points: Number(data.story_points) || 0,
            assignee_id: data.assignee_id || null,
          }),
        },
        state.token,
      );
      const toBacklog = options.backlog || !state.sprints.length;
      const where = toBacklog ? 'the backlog' : sprint.name;
      record(`${state.user.name} added ${data.title} to ${where}`, 'success');
      return `Story added to ${where}.`;
    },
  },
  closeSprint: {
    eyebrow: 'End of sprint',
    title: 'Close this sprint',
    blurb: 'Unfinished stories move where you send them, or stay put and are reported.',
    submit: 'Close it',
    fields: (options = {}) => {
      // Only sprints still to come. Carrying work backwards into one that has
      // already ended would rewrite history rather than reschedule the work.
      const today = new Date().toISOString().slice(0, 10);
      const others = state.sprints.filter(
        (sprint) =>
          sprint.id !== options.sprintId &&
          !sprint.closed_at &&
          (!sprint.end || sprint.end >= today),
      );
      return `
      <label>Move unfinished work to<select name="carry_over_to">
        <option value="">Leave it where it is</option>
        ${others.map((sprint) => `<option value="${sprint.id}">${html(sprint.name)}</option>`).join('')}
      </select></label>`;
    },
    run: async (data, options) => {
      const report = await apiRequest(
        `/projects/${state.project.id}/sprints/${options.sprintId}/close`,
        { method: 'POST', body: JSON.stringify({ carry_over_to: data.carry_over_to || null }) },
        state.token,
      );
      record(`${state.user.name} closed ${report.sprint.name}`, 'success');
      return report.carried_story_points
        ? `Closed. ${report.delivered_story_points} pts delivered, ${report.carried_story_points} carried${report.carried_to ? ` to ${report.carried_to}` : ' over'}.`
        : `Closed with all ${report.delivered_story_points} points delivered.`;
    },
  },
  editSprint: {
    eyebrow: 'Sprint',
    title: 'Edit this sprint',
    blurb: 'Dates, goal and commitment.',
    submit: 'Save',
    fields: (options = {}) => {
      const sprint = state.sprints.find((item) => item.id === options.sprintId) || {};
      return `
      <label>Name<input name="name" required value="${html(sprint.name || '')}" /></label>
      <label>Goal<input name="goal" maxlength="200" value="${html(sprint.goal || '')}" /></label>
      <label>First day<input name="start_date" type="date" required value="${sprint.start || ''}" /></label>
      <label>Last day<input name="end_date" type="date" required value="${sprint.end || ''}" /></label>
      <label>Committed points<input name="committed_story_points" type="number" min="1" required value="${sprint.commitment || 20}" /></label>`;
    },
    run: async (data, options) => {
      await apiRequest(
        `/projects/${state.project.id}/sprints/${options.sprintId}`,
        {
          method: 'PATCH',
          body: JSON.stringify({
            ...data,
            committed_story_points: Number(data.committed_story_points),
          }),
        },
        state.token,
      );
      return 'Sprint updated.';
    },
  },
  work: {
    eyebrow: 'Live work log',
    title: 'Log work',
    blurb: 'Hours feed capacity, and what a point costs this team.',
    submit: 'Log it',
    fields: () => `
      <label>What did you work on<input name="title" required placeholder="Checkout flow QA" /></label>
      <label>Who<select name="member_id">${people(state.user?.id)}</select></label>
      <label>Hours worked<input name="hours_worked" type="number" min="0" step="0.5" value="4" required /></label>`,
    run: async (data) => {
      const sprint = activeSprint();
      await apiRequest(
        `/projects/${state.project.id}/work-logs`,
        {
          method: 'POST',
          body: JSON.stringify({
            sprint_id: sprint.id,
            member_id: data.member_id,
            title: data.title,
            hours_worked: Number(data.hours_worked) || 0,
          }),
        },
        state.token,
      );
      record(`${state.user.name} logged ${data.title}`, 'success');
      return 'Work logged. Capacity updated.';
    },
  },
  invite: {
    eyebrow: 'Grow the team',
    title: 'Invite a teammate',
    blurb: 'They get a link to join this workspace.',
    submit: 'Send invite',
    fields: () => `
      <label>Work email<input name="email" type="email" required placeholder="teammate@company.com" /></label>`,
    run: async (data) => {
      state.invites.push(
        await apiRequest(
          `/projects/${state.project.id}/invitations`,
          { method: 'POST', body: JSON.stringify({ email: data.email }) },
          state.token,
        ),
      );
      record(`${state.user.name} invited ${data.email}`, 'success');
      return `Invitation sent to ${data.email}.`;
    },
  },
};

const modal = (type, options = {}) => {
  const spec = MODALS[type];
  if (!spec) return;
  document.body.insertAdjacentHTML(
    'beforeend',
    `<div class="modal-backdrop" id="modal"><div class="modal" role="dialog" aria-modal="true" aria-label="${spec.title}"><p class="eyebrow">${spec.eyebrow}</p><h2>${spec.title}</h2><p>${spec.blurb}</p><form class="form-grid" id="modal-form">${spec.fields(options)}<p class="modal-error" id="modal-error"></p><div class="modal-actions"><button type="button" class="close" id="close-modal">Cancel</button><button type="submit" class="button dark">${spec.submit} <span>↗</span></button></div></form></div></div>`,
  );
  const backdrop = document.querySelector('#modal');
  const close = () => backdrop.remove();
  document.querySelector('#close-modal').onclick = close;
  backdrop.onclick = (event) => {
    if (event.target === backdrop) close();
  };
  document.addEventListener('keydown', function escape(event) {
    if (event.key !== 'Escape') return;
    document.removeEventListener('keydown', escape);
    close();
  });
  backdrop.querySelector('input, textarea, select')?.focus();

  document.querySelector('#modal-form').onsubmit = async (event) => {
    event.preventDefault();
    const button = event.target.querySelector('[type="submit"]');
    const error = document.querySelector('#modal-error');
    error.textContent = '';
    button.disabled = true;
    button.textContent = 'Saving…';
    try {
      const message = await spec.run(Object.fromEntries(new FormData(event.target)), options);
      close();
      commit();
      notify(message);
    } catch (failure) {
      error.textContent = failure.message || 'That did not save. Try again.';
      button.disabled = false;
      button.innerHTML = `${spec.submit} <span>↗</span>`;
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
      // Someone who arrived on an invitation link came to join a project, not
      // to create one. Show them the invitation rather than the setup modal.
      if (state.inviteId) render();
      else if (!state.project) modal('project');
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
    state.memories = [];
    state.memoryThread = [];
    state.memoryProposals = null;
    // A journal and its reviews are the most private thing here.
    state.journal = [];
    state.review = null;
    state.reviewMember = '';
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
  // Re-planning repeats the kind of plan on screen, so a plan drawn from the
  // backlog does not lose its backlog stories on the second run.
  document
    .querySelector('#make-plan')
    ?.addEventListener('click', () =>
      planSprint({ backlog: state.plan?.backlog, rebalance: state.plan?.rebalance }),
    );
  document
    .querySelectorAll('#rebalance, [data-rebalance]')
    .forEach((button) => (button.onclick = () => planSprint({ rebalance: true })));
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
    // A rebalance that could not fit a story has to take it off its owner.
    // Left alone, it stayed with them on top of whatever the plan had just
    // moved their way, and accepting made the overload worse.
    const cleared = state.plan.rebalance
      ? state.plan.unplanned.map((row) => ({ issue_id: row.issue_id, assignee_id: null }))
      : [];
    event.target.disabled = true;
    event.target.textContent = 'Assigning…';
    try {
      await apiRequest(
        `${path}/plan/apply`,
        { method: 'POST', body: JSON.stringify([...rows, ...cleared]) },
        state.token,
      );
      record(`${state.user.name} assigned ${rows.length} stories`, 'success');
      state.plan = null;
      state.view = 'work';
      commit();
      notify(
        cleared.length
          ? `${rows.length} stories assigned, ${cleared.length} left without an owner.`
          : `${rows.length} stories assigned.`,
      );
    } catch (error) {
      notify(error.message || 'Could not apply the plan.');
      render();
    }
  });
  document.querySelector('#dismiss-setup')?.addEventListener('click', () => {
    state.setupDismissed = true;
    persist();
    render();
    notify('Setup checklist hidden.');
  });
  document.querySelectorAll('[data-setup]').forEach((button) => {
    const go = (view) => {
      state.view = view;
      persist();
      render();
    };
    button.onclick = () =>
      ({
        'new-project': () => modal('project'),
        'go-team': () => go('team'),
        invite: () => modal('invite'),
        'new-sprint': () => newSprint(),
        'new-issue': () => modal('issue'),
        'go-plan': () => go('plan'),
      })[button.dataset.setup]?.();
  });
  document.querySelectorAll('[data-close-sprint]').forEach((button) => {
    button.onclick = () => modal('closeSprint', { sprintId: button.dataset.closeSprint });
  });
  document.querySelectorAll('[data-edit-sprint]').forEach((button) => {
    button.onclick = () => modal('editSprint', { sprintId: button.dataset.editSprint });
  });
  document.querySelectorAll('[data-delete-sprint]').forEach((button) => {
    button.onclick = async () => {
      const sprint = state.sprints.find((item) => item.id === button.dataset.deleteSprint);
      if (!window.confirm(`Delete ${sprint?.name || 'this sprint'}? It holds no stories.`)) return;
      try {
        await apiRequest(
          `/projects/${state.project.id}/sprints/${button.dataset.deleteSprint}`,
          { method: 'DELETE' },
          state.token,
        );
        commit();
        notify('Sprint deleted.');
      } catch (error) {
        notify(error.message || 'Could not delete that sprint.');
      }
    };
  });
  document.querySelector('#decline-invite')?.addEventListener('click', () => {
    // The invitation stays valid on the server; this only stops showing it.
    state.inviteId = '';
    window.history.replaceState({}, '', '/');
    if (!state.project) modal('project');
    else render();
  });
  document
    .querySelector('#new-backlog-issue')
    ?.addEventListener('click', () => modal('issue', { backlog: true }));
  document
    .querySelector('#plan-from-backlog')
    ?.addEventListener('click', () => planSprint({ backlog: true }));
  document.querySelectorAll('[data-to-sprint]').forEach((button) => {
    button.onclick = async () => {
      const sprint = activeSprint();
      if (!state.sprints.length) return notify('Create a sprint first.');
      try {
        await apiRequest(
          `/projects/${state.project.id}/issues/${button.dataset.toSprint}`,
          { method: 'PATCH', body: JSON.stringify({ sprint_id: sprint.id }) },
          state.token,
        );
        commit();
        notify(`Moved into ${sprint.name}.`);
      } catch (error) {
        notify(error.message || 'Could not move that story.');
      }
    };
  });
  document.querySelectorAll('[data-drop-issue]').forEach((button) => {
    button.onclick = async () => {
      try {
        await apiRequest(
          `/projects/${state.project.id}/issues/${button.dataset.dropIssue}`,
          { method: 'DELETE' },
          state.token,
        );
        commit();
        notify('Story deleted.');
      } catch (error) {
        notify(error.message || 'Could not delete that story.');
      }
    };
  });
  document.querySelector('#open-palette')?.addEventListener('click', () => openPalette());
  document.querySelector('#book-leave-team')?.addEventListener('click', () => modal('holiday'));
  document.querySelectorAll('[data-save-member]').forEach((button) => {
    button.onclick = async () => {
      const row = button.closest('.team-row');
      const payload = {};
      row.querySelectorAll('[data-field]').forEach((input) => {
        payload[input.dataset.field] =
          input.type === 'number' ? Number(input.value) : input.value.trim();
      });
      button.disabled = true;
      button.textContent = 'Saving…';
      try {
        await apiRequest(
          `/projects/${state.project.id}/members/${button.dataset.saveMember}`,
          { method: 'PATCH', body: JSON.stringify(payload) },
          state.token,
        );
        commit();
        notify('Saved. The planner will use these next time.');
      } catch (error) {
        notify(error.message || 'Could not save that teammate.');
        button.disabled = false;
        button.textContent = 'Save';
      }
    };
  });

  const shiftMonth = (step) => {
    const [year, month] = state.month.split('-').map(Number);
    const moved = new Date(year, month - 1 + step, 1);
    state.month = `${moved.getFullYear()}-${String(moved.getMonth() + 1).padStart(2, '0')}`;
    persist();
    render();
  };
  document.querySelector('#prev-month')?.addEventListener('click', () => shiftMonth(-1));
  document.querySelector('#next-month')?.addEventListener('click', () => shiftMonth(1));
  document.querySelector('#this-month')?.addEventListener('click', () => {
    state.month = new Date().toISOString().slice(0, 7);
    persist();
    render();
  });
  document.querySelectorAll('[data-book-leave]').forEach((cell) => {
    cell.onclick = () => modal('holiday', { start: cell.dataset.bookLeave });
  });
  document.querySelectorAll('[data-remove-leave]').forEach((button) => {
    button.onclick = async () => {
      if (!state.project?.id) return;
      try {
        await apiRequest(
          `/projects/${state.project.id}/holidays/${button.dataset.removeLeave}`,
          { method: 'DELETE' },
          state.token,
        );
        commit();
        notify('Leave removed.');
      } catch (error) {
        notify(error.message || 'Could not remove that leave.');
      }
    };
  });
  document.querySelector('#refresh-narrative')?.addEventListener('click', (event) => {
    event.target.textContent = 'reading…';
    syncProjectFromApi();
  });
  const memoryPath = () => `/projects/${state.project.id}/memories`;
  document.querySelectorAll('[data-memory-tab]').forEach(
    (button) =>
      (button.onclick = () => {
        state.memoryTab = button.dataset.memoryTab;
        render();
      }),
  );
  document.querySelector('#journal-day')?.addEventListener('change', (event) => {
    state.journalDay = event.target.value;
  });
  document.querySelector('#journal-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const day = document.querySelector('#journal-day').value;
    const lines = document
      .querySelector('#journal-text')
      .value.split('\n')
      .map((line) => line.trim().replace(/^[-*•]\s*/, ''))
      .filter(Boolean);
    if (!lines.length) return notify('Write at least one thing you did.');
    const long = lines.findIndex((line) => line.length > 280);
    if (long >= 0) return notify(`Line ${long + 1} is over 280 characters. Split it in two.`);
    if (lines.length > 30) return notify('That is more than 30 lines. Add them in two goes.');
    const button = event.target.querySelector('[type="submit"]');
    button.disabled = true;
    try {
      const added = await apiRequest(
        `/projects/${state.project.id}/work-entries`,
        { method: 'POST', body: JSON.stringify(lines.map((text) => ({ day, text }))) },
        state.token,
      );
      state.journalDay = day;
      // Newest day first, and in the order written within a day.
      state.journal = [...added, ...state.journal].sort(
        (a, b) => b.day.localeCompare(a.day) || a.created_at.localeCompare(b.created_at),
      );
      state.review = null; // it no longer matches the record
      persist();
      render();
      notify(`${lines.length} ${lines.length === 1 ? 'thing' : 'things'} added to your journal.`);
    } catch (error) {
      button.disabled = false;
      notify(error.message || 'Could not add that to your journal.');
    }
  });
  document.querySelectorAll('[data-unlog]').forEach(
    (button) =>
      (button.onclick = async () => {
        const id = button.dataset.unlog;
        const previous = state.journal;
        state.journal = previous.filter((entry) => entry.id !== id);
        persist();
        render();
        try {
          await apiRequest(
            `/projects/${state.project.id}/work-entries/${id}`,
            { method: 'DELETE' },
            state.token,
          );
        } catch (error) {
          state.journal = previous;
          persist();
          render();
          notify(error.message || 'Could not remove that entry.');
        }
      }),
  );
  document.querySelector('#review-member')?.addEventListener('change', (event) => {
    state.reviewMember = event.target.value;
    state.review = null;
    render();
  });
  document.querySelector('#review-period')?.addEventListener('change', (event) => {
    state.reviewPeriod = event.target.value;
    state.review = null;
    render();
  });
  document.querySelector('#write-review')?.addEventListener('click', async () => {
    const member = document.querySelector('#review-member')?.value || state.user.id;
    const period = document.querySelector('#review-period').value;
    state.reviewing = true;
    render();
    try {
      state.review = await apiRequest(
        `/projects/${state.project.id}/members/${member}/review?period=${encodeURIComponent(period)}`,
        {},
        state.token,
      );
      state.reviewMember = member;
      state.reviewPeriod = period;
    } catch (error) {
      notify(error.message || 'Could not write that review.');
    }
    state.reviewing = false;
    render();
  });
  document.querySelector('#copy-review')?.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(reviewAsText(state.review));
      notify('Copied. Paste it into your one-to-one notes.');
    } catch {
      notify('Your browser would not allow copying. Select the text instead.');
    }
  });
  document.querySelector('#remember')?.addEventListener('click', () => modal('memory'));
  document.querySelector('#memory-ask-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const question = document.querySelector('#memory-question').value.trim();
    if (!question || state.memoryPending) return;
    // The last three exchanges travel with the question, so a follow-up like
    // "and who else?" is read in the light of what came before.
    const history = state.memoryThread.slice(-3).flatMap((turn) => [
      { role: 'user', content: turn.question },
      { role: 'assistant', content: turn.answer.slice(0, 2000) },
    ]);
    // The thread scrolls inside its panel; without this the newest answer
    // arrives below the fold and looks like no answer at all.
    const showLatest = () => {
      const thread = document.querySelector('.memory-thread');
      if (thread) thread.scrollTop = thread.scrollHeight;
    };
    state.memoryPending = question;
    render();
    showLatest();
    try {
      const reply = await apiRequest(
        `/projects/${state.project.id}/memory/ask`,
        { method: 'POST', body: JSON.stringify({ question, history }) },
        state.token,
      );
      state.memoryThread = [...state.memoryThread, { question, ...reply }];
    } catch (error) {
      notify(error.message || 'Could not ask the team memory.');
    }
    state.memoryPending = '';
    render();
    showLatest();
    document.querySelector('#memory-question')?.focus();
  });
  document.querySelector('#extract-memory')?.addEventListener('click', async () => {
    const text = document.querySelector('#memory-notes-text').value.trim();
    if (!text) return notify('Paste some notes first.');
    state.memoryExtracting = true;
    render();
    try {
      state.memoryProposals = await apiRequest(
        `${memoryPath()}/extract`,
        { method: 'POST', body: JSON.stringify({ text }) },
        state.token,
      );
    } catch (error) {
      notify(error.message || 'Could not read those notes.');
    }
    state.memoryExtracting = false;
    render();
  });
  document.querySelector('#keep-proposals')?.addEventListener('click', async (event) => {
    const kept = [...document.querySelectorAll('[data-proposal]:checked')].map(
      (box) => state.memoryProposals[Number(box.dataset.proposal)],
    );
    if (!kept.length) return notify('Tick at least one to remember.');
    event.currentTarget.disabled = true;
    try {
      await apiRequest(memoryPath(), { method: 'POST', body: JSON.stringify(kept) }, state.token);
      state.memoryProposals = null;
      record(`${state.user.name} added ${kept.length} to the team memory`, 'success');
      commit();
      notify(`${kept.length} ${kept.length === 1 ? 'memory' : 'memories'} kept.`);
    } catch (error) {
      notify(error.message || 'Could not save those.');
      render();
    }
  });
  document.querySelector('#discard-proposals')?.addEventListener('click', () => {
    state.memoryProposals = null;
    render();
  });
  document.querySelectorAll('[data-memory-kind]').forEach(
    (button) =>
      (button.onclick = () => {
        state.memoryKind = button.dataset.memoryKind;
        render();
      }),
  );
  document.querySelector('#memory-search')?.addEventListener('input', (event) => {
    state.memoryQuery = event.target.value;
    render();
  });
  document.querySelectorAll('[data-forget]').forEach(
    (button) =>
      (button.onclick = async () => {
        const id = button.dataset.forget;
        const previous = state.memories;
        state.memories = previous.filter((item) => item.id !== id);
        persist();
        render();
        try {
          await apiRequest(`${memoryPath()}/${id}`, { method: 'DELETE' }, state.token);
          notify('Forgotten.');
        } catch (error) {
          state.memories = previous;
          persist();
          render();
          notify(error.message || 'Could not forget that.');
        }
      }),
  );
  document.querySelector('#issue-search')?.addEventListener('input', (event) => {
    state.issueQuery = event.target.value;
    render();
  });
  document.querySelector('#issue-assignee')?.addEventListener('change', (event) => {
    state.issueAssignee = event.target.value;
    render();
  });
  const moveIssue = async (issueId, status) => {
    const issue = state.issues.find((item) => item.id === issueId);
    if (!issue || issue.status === status) return;
    const previous = issue.status;
    issue.status = status; // Optimistic: the card moves now, not after the round trip.
    persist();
    render();
    try {
      await apiRequest(
        `/projects/${state.project.id}/issues/${issueId}`,
        { method: 'PATCH', body: JSON.stringify({ status }) },
        state.token,
      );
      commit();
    } catch (error) {
      issue.status = previous;
      persist();
      render();
      notify(error.message || 'Could not move that story.');
    }
  };

  document.querySelectorAll('.issue-card').forEach((card) => {
    card.addEventListener('click', () => {
      state.openIssue = card.dataset.issue;
      render();
    });
    card.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      state.openIssue = card.dataset.issue;
      render();
    });
    card.addEventListener('dragstart', (event) => {
      event.dataTransfer.setData('text/plain', card.dataset.issue);
      event.dataTransfer.effectAllowed = 'move';
      card.classList.add('dragging');
    });
    card.addEventListener('dragend', () => card.classList.remove('dragging'));
  });

  document.querySelectorAll('[data-drop]').forEach((zone) => {
    zone.addEventListener('dragover', (event) => {
      event.preventDefault(); // Without this the drop never fires.
      event.dataTransfer.dropEffect = 'move';
      zone.classList.add('drop-target');
    });
    zone.addEventListener('dragleave', () => zone.classList.remove('drop-target'));
    zone.addEventListener('drop', (event) => {
      event.preventDefault();
      zone.classList.remove('drop-target');
      moveIssue(event.dataTransfer.getData('text/plain'), zone.dataset.drop);
    });
  });

  const setBlockers = async (issueId, blockedBy) => {
    try {
      await apiRequest(
        `/projects/${state.project.id}/issues/${issueId}`,
        { method: 'PATCH', body: JSON.stringify({ blocked_by: blockedBy }) },
        state.token,
      );
      commit();
    } catch (error) {
      // A loop is refused by the server, which is the only place that can see
      // the whole graph.
      notify(error.message || 'Could not change what this waits on.');
    }
  };
  document.querySelector('#add-blocker')?.addEventListener('change', (event) => {
    if (!event.target.value) return;
    const issue = [...state.issues, ...state.backlog].find((i) => i.id === state.openIssue);
    setBlockers(state.openIssue, [...(issue?.blockedBy || []), event.target.value]);
  });
  document.querySelectorAll('[data-unblock]').forEach((button) => {
    button.onclick = () => {
      const issue = [...state.issues, ...state.backlog].find((i) => i.id === state.openIssue);
      setBlockers(
        state.openIssue,
        (issue?.blockedBy || []).filter((id) => id !== button.dataset.unblock),
      );
    };
  });

  const closeIssue = () => {
    state.openIssue = null;
    render();
  };
  document.querySelector('#close-issue')?.addEventListener('click', closeIssue);
  document.querySelector('#cancel-issue')?.addEventListener('click', closeIssue);
  document.querySelector('#save-issue')?.addEventListener('click', async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    button.textContent = 'Saving…';
    try {
      // Send only what this person actually changed. Sending every field made
      // the drawer overwrite edits it had never seen: two people on one story,
      // one renaming it and one repointing it, and the rename vanished.
      const issue = state.issues.find((item) => item.id === button.dataset.issue) || {};
      const edited = {
        title: document.querySelector('#issue-title').value.trim(),
        description: document.querySelector('#issue-description').value,
        story_points: Number(document.querySelector('#issue-points').value) || 0,
        status: document.querySelector('#issue-state').value,
        assignee_id: document.querySelector('#issue-owner').value || null,
      };
      const before = {
        title: issue.title,
        description: issue.description || '',
        story_points: Number(issue.points) || 0,
        status: issue.status,
        assignee_id: issue.assignee || null,
      };
      const changes = Object.fromEntries(
        Object.entries(edited).filter(([field, value]) => value !== before[field]),
      );
      if (!Object.keys(changes).length) {
        state.openIssue = null;
        render();
        return;
      }
      await apiRequest(
        `/projects/${state.project.id}/issues/${button.dataset.issue}`,
        // The version this drawer was opened with. If someone has saved since,
        // the server refuses rather than quietly burying their edit.
        { method: 'PATCH', body: JSON.stringify({ ...changes, expected_version: issue.version }) },
        state.token,
      );
      state.openIssue = null;
      commit();
      notify('Story updated.');
    } catch (error) {
      notify(error.message || 'Could not save that story.');
      if (/changed this story/.test(error.message || '')) {
        // Reopen on their version so the two edits can be reconciled by a person.
        state.openIssue = null;
        commit();
        return;
      }
      button.disabled = false;
      button.textContent = 'Save changes';
    }
  });
  document.querySelector('#log-work')?.addEventListener('click', () => modal('work'));
  document.querySelector('#new-sprint')?.addEventListener('click', () => newSprint());
  document.querySelector('#prev-year')?.addEventListener('click', () => {
    state.year -= 1;
    render();
  });
  document.querySelector('#next-year')?.addEventListener('click', () => {
    state.year += 1;
    render();
  });
};
const sprintPath = () => {
  const sprint = activeSprint();
  return state.project?.id && sprint?.id && state.sprints.length
    ? `/projects/${state.project.id}/sprints/${sprint.id}`
    : null;
};
/**
 * Ask for a plan and show it.
 *
 * Every way into planning comes through here. They used to open the view and
 * click its "Plan this sprint" button, which only exists while no plan is on
 * screen -- so with an old plan showing, planning from the backlog or the
 * command palette silently did nothing.
 *
 * `rebalance` puts owned, unfinished work back in the pot: the answer to leave
 * booked after the sprint was planned.
 */
const planSprint = async ({ backlog = false, rebalance = false } = {}) => {
  const path = sprintPath();
  if (!path) return notify('Create a sprint before planning it.');
  state.view = 'plan';
  state.planning = true;
  render();
  const query = new URLSearchParams();
  if (backlog) query.set('include_backlog', 'true');
  if (rebalance) query.set('rebalance', 'true');
  try {
    const plan = await apiRequest(`${path}/plan?${query}`, { method: 'POST' }, state.token);
    state.plan = { ...plan, backlog, rebalance };
  } catch (error) {
    notify(error.message || 'Could not plan this sprint.');
  }
  state.planning = false;
  persist();
  render();
};
const newSprint = async () => {
  // Numbering from the count collides after a sprint is deleted, or when a
  // team names sprints themselves. Take the next number nothing is using.
  const used = new Set(state.sprints.map((sprint) => sprint.name));
  let next = state.sprints.length + 1;
  while (used.has(`Sprint ${String(next).padStart(2, '0')}`)) next += 1;
  const name = `Sprint ${String(next).padStart(2, '0')}`;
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
      // Someone who arrived on an invitation link came to join a project, not
      // to create one. Show them the invitation rather than the setup modal.
      if (state.inviteId) render();
      else if (!state.project) modal('project');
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
