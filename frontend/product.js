import { html, localDay, notify, paintToasts, uid, UNDO_MS } from './modules/format.js';
import {
  BACKLOG_PAGE,
  activeSprint,
  allStories,
  inBacklog,
  isLead,
  persist,
  recentWork,
  state,
} from './modules/state.js';
import {
  SYNCED,
  syncInbox,
  syncProjectFromApi,
  syncProjectsFromApi,
  toIssue,
} from './modules/sync.js';
import { askForNative, nativeSupported, showNative } from './modules/native.js';
import {
  appTemplate,
  authSubmitLabel,
  BACKLOG_ROWS,
  boardColumns,
  columnOf,
  filtered,
  icon,
  mentionPicks,
  authTemplate,
  invitationTemplate,
  reviewAsText,
  sessionTime,
  spark,
  standupStep,
  timerSeconds,
} from './modules/views.js';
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
/**
 * What someone has typed into the page and not saved: each field's value where
 * it differs from what was drawn. A repaint from a background sync puts it
 * back, or a teammate's change arriving wiped a half-written description.
 */
const typedFields = () =>
  [
    ...document.querySelectorAll(
      '.main [id]:is(input, textarea, select), .drawer [id]:is(input, textarea, select)',
    ),
  ]
    .filter((field) =>
      field.type === 'checkbox'
        ? field.checked !== field.defaultChecked
        : field.tagName === 'SELECT'
          ? [...field.options].some((option) => option.selected !== option.defaultSelected)
          : field.type !== 'file' && field.value !== field.defaultValue,
    )
    .map((field) => [field.id, field.type === 'checkbox' ? field.checked : field.value]);
const restoreTyped = (typed) => {
  for (const [id, value] of typed) {
    const field = document.getElementById(id);
    if (!field) continue;
    if (field.type === 'checkbox') field.checked = value;
    else field.value = value;
  }
};

// A sync repaints what the data says, keeping what is being typed.
document.addEventListener(SYNCED, () => render({ keepTyped: true }));

// A browser's errors reach the server's logs, a few a page at most: otherwise
// a bug in one person's browser is heard of only if they think to say.
let reported = 0;
const reportError = (message, where) => {
  if (reported >= 5 || !message) return;
  reported += 1;
  try {
    navigator.sendBeacon?.(
      '/client-errors',
      new Blob([JSON.stringify({ message: String(message).slice(0, 500), where })], {
        type: 'application/json',
      }),
    );
  } catch {
    /* Reporting must never be the next error. */
  }
};
window.addEventListener('error', (event) =>
  reportError(event.message, `${event.filename}:${event.lineno}:${event.colno}`),
);
window.addEventListener('unhandledrejection', (event) =>
  reportError(event.reason?.stack || event.reason?.message || event.reason, 'promise'),
);

const render = ({ keepTyped = false } = {}) => {
  const captured = captureFocus();
  const typed = keepTyped ? typedFields() : [];
  // Dialogs open over the page -- a form, the palette, the project picker --
  // are not part of the view, so a repaint keeps them. It closed the form
  // someone was halfway through whenever a teammate changed something.
  const overlays = state.user
    ? [...document.querySelectorAll('body > .modal-backdrop, body > .palette-backdrop')]
    : [];
  document.body.innerHTML = state.resetToken
    ? authTemplate('reset')
    : state.user
      ? state.inviteId
        ? invitationTemplate()
        : appTemplate()
      : authTemplate('signin');
  bind();
  restoreTyped(typed);
  document.body.append(...overlays);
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
/**
 * A repaint for something read in the background: skipped if the page has
 * gone by the time the answer comes back.
 */
const repaintLater = () => {
  if (typeof document !== 'undefined' && document.body) render({ keepTyped: true });
};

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
    logout: () => signOut(),
    logoutEverywhere: () => signOut({ everywhere: true }),
    ask: (question = '') => {
      state.askOpen = true;
      if (question) askAssistant(question);
      else render();
    },
    openIssue: (id) => {
      // Land on the screen the story belongs on: the backlog for one with no
      // sprint, the board for the rest -- a closed sprint's included, which
      // opens over the running board since it has no board of its own.
      const story = allStories().find((issue) => issue.id === id);
      state.view = story && inBacklog(story) ? 'backlog' : 'work';
      state.openIssue = id;
      persist();
      render();
    },
  };
  let all = commands(actions);
  let searching;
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

  // Whatever is typed can also be put to the assistant.
  const withAsk = (found) => {
    const query = input.value.trim();
    if (query.length < 3) return found;
    return [
      ...found,
      {
        id: 'ask:typed',
        group: 'Ask AI',
        label: query,
        hint: 'ask the assistant',
        run: () => actions.ask(query),
      },
    ];
  };
  input.oninput = () => {
    matches = withAsk(filterCommands(all, input.value));
    active = 0;
    repaint();
    // Then ask the server, which can see every story in the project -- the
    // page holds only the running sprint and the backlog's first page.
    clearTimeout(searching);
    const query = input.value.trim();
    if (query.length < 2 || !state.project?.id) return;
    searching = setTimeout(async () => {
      const found = await apiRequest(
        `/projects/${state.project.id}/issues?q=${encodeURIComponent(query)}&limit=20`,
        {},
        state.token,
      ).catch(() => null);
      // Typed on since, or closed: this answer is for a question nobody is asking.
      if (!found || input.value.trim() !== query || !document.querySelector('#palette')) return;
      state.found = found.map(toIssue);
      all = commands(actions);
      matches = withAsk(filterCommands(all, input.value));
      active = 0;
      repaint();
    }, 200);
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
        useProject(button.dataset.projectId);
        document.querySelector('#project-picker').remove();
        commit();
      }),
  );
};
/** Open another of your projects, leaving nothing of the last one on screen. */
const useProject = (projectId) => {
  state.project = state.projects.find((project) => project.id === projectId) || state.project;
  state.view = 'overview';
  state.members = [];
  state.sprints = [];
  state.issues = [];
  state.found = [];
  state.backlog = [];
  state.backlogTotal = 0;
  state.backlogLimit = BACKLOG_PAGE;
  state.epics = [];
  state.issueEpic = 'all';
  state.issueLabel = 'all';
  state.history = null;
  state.recentlyFinished = [];
  // One team's memory must not linger on screen in another's workspace.
  state.memories = [];
  state.memoryThread = [];
  state.memoryProposals = null;
  state.githubSetup = null;
  state.importPreview = null;
  state.journal = [];
  state.review = null;
  state.reviewMember = '';
  state.goals = [];
  state.savedReviews = [];
  state.ai = undefined;
  state.oneOnOnes = [];
};
/**
 * Open one story by its id, in whichever of your projects it belongs to --
 * which is all a link in an email or a notification knows.
 */
const openStory = async (issueId) => {
  try {
    const issue = await apiRequest(`/issues/${issueId}`, {}, state.token);
    if (issue.project_id !== state.project?.id) {
      await syncProjectsFromApi();
      useProject(issue.project_id);
    }
    const story = toIssue(issue);
    state.found = [story];
    state.openIssue = story.id;
    state.view = inBacklog(story) ? 'backlog' : 'work';
    commit();
  } catch {
    notify('That story is not one you can open. It may have been deleted.');
  }
};
/** Arrived from a story's link: open it, and take the id out of the address. */
const openLinkedStory = () => {
  const issueId = state.storyLink;
  if (!issueId || !state.token) return false;
  state.storyLink = '';
  window.history.replaceState({}, '', '/');
  openStory(issueId);
  return true;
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

/** Everything personal to you, as a JSON file. */
const exportMyData = async () => {
  try {
    const data = await apiRequest('/auth/me/export', {}, state.token);
    const link = document.createElement('a');
    link.href = URL.createObjectURL(
      new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }),
    );
    link.download = `ai-auto-scrum-${localDay()}.json`;
    link.click();
    URL.revokeObjectURL(link.href);
  } catch (error) {
    notify(error.message || 'Could not export your data.');
  }
};

const MODALS = {
  account: {
    eyebrow: 'Your account',
    title: 'Account',
    blurb: 'Your email settings, your data, and signing out.',
    submit: 'Save',
    fields: () => `
      <label class="check"><input type="checkbox" name="email_notifications"${state.user?.email_notifications === false ? '' : ' checked'} /> Email me when work is put on my name, and remind me to write up my day</label>
      <label>A summary of what changed, by email<select name="digest">${[
        ['off', 'Never'],
        ['daily', 'Every weekday morning'],
        ['weekly', 'Every Monday morning'],
      ]
        .map(
          ([value, label]) =>
            `<option value="${value}"${(state.user?.digest || 'off') === value ? ' selected' : ''}>${label}</option>`,
        )
        .join('')}</select></label>
      <section class="two-factor" aria-label="Two-step sign-in">
        <p class="field-label">Two-step sign-in</p>
        <p class="muted-note">${
          state.user?.two_factor
            ? 'On: signing in asks for a code from your authenticator app.'
            : 'Off. Turn it on and signing in also asks for a code from an app on your phone.'
        }</p>
        <div id="two-factor-area">${
          state.user?.two_factor
            ? '<button type="button" class="button" id="two-factor-off">Turn off</button>'
            : '<button type="button" class="button" id="two-factor-on">Turn on</button>'
        }</div>
      </section>
      <div class="account-actions">
        <button type="button" class="button" id="export-data">Download my data</button>
        <button type="button" class="button" id="logout">Sign out</button>
        <a class="button" href="/docs" target="_blank" rel="noopener">API docs</a>
        <button type="button" class="button" id="logout-everywhere" title="Every browser and device this account is signed in on">Sign out everywhere</button>
      </div>
      <details class="danger-zone">
        <summary>Delete my account</summary>
        <p>Your journal, goals, reviews and leave are erased. Stories you finished stay with the team. A project you own with other people in it has to be handed over first.</p>
        <label>Your password<input type="password" id="delete-password" autocomplete="current-password" /></label>
        <button type="button" class="button danger" id="delete-account">Delete my account for good</button>
      </details>`,
    run: async (data) => {
      state.user = {
        ...state.user,
        ...(await apiRequest(
          '/auth/me',
          {
            method: 'PATCH',
            body: JSON.stringify({
              email_notifications: Boolean(data.email_notifications),
              digest: data.digest,
            }),
          },
          state.token,
        )),
      };
      return data.email_notifications ? 'Emails are on.' : 'Emails are off.';
    },
    bind: (close) => {
      const area = document.querySelector('#two-factor-area');
      const failed = (error) =>
        area.insertAdjacentHTML(
          'beforeend',
          `<p class="modal-error">${html(error.message || 'That did not work.')}</p>`,
        );
      // Turning it on: the secret into the app, a code back to prove it, then
      // the recovery codes, shown this once.
      document.querySelector('#two-factor-on')?.addEventListener('click', async () => {
        try {
          const setup = await apiRequest('/auth/2fa/setup', { method: 'POST' }, state.token);
          const key = setup.secret.match(/.{1,4}/g).join(' ');
          area.innerHTML = `<ol class="two-factor-steps">
            <li>In your authenticator app, add an account with this key -- or, on your phone, <a href="${html(setup.link)}">open it in the app</a>.<code class="two-factor-key">${html(key)}</code></li>
            <li><label>Then the code it shows<input id="two-factor-code" autocomplete="one-time-code" inputmode="numeric" maxlength="6" placeholder="123456" /></label></li>
          </ol><button type="button" class="button dark" id="two-factor-confirm">Turn on</button>`;
          document.querySelector('#two-factor-confirm').onclick = async () => {
            try {
              const { recovery_codes: codes } = await apiRequest(
                '/auth/2fa/enable',
                {
                  method: 'POST',
                  body: JSON.stringify({ code: document.querySelector('#two-factor-code').value }),
                },
                state.token,
              );
              state.user = { ...state.user, two_factor: true };
              persist();
              area.innerHTML = `<p><b>It is on.</b> Keep these recovery codes somewhere safe: each signs you in once if your phone is lost. They are not shown again.</p><ul class="recovery-codes">${codes.map((code) => `<li><code>${html(code)}</code></li>`).join('')}</ul><a class="button" download="ai-auto-scrum-recovery-codes.txt" href="data:text/plain;charset=utf-8,${encodeURIComponent(codes.join('\n'))}">Download them</a>`;
            } catch (error) {
              failed(error);
            }
          };
        } catch (error) {
          failed(error);
        }
      });
      document.querySelector('#two-factor-off')?.addEventListener('click', () => {
        area.innerHTML = `<label>Your password<input type="password" id="two-factor-password" autocomplete="current-password" /></label><label>A current code, or a recovery code<input id="two-factor-code" autocomplete="one-time-code" maxlength="20" /></label><button type="button" class="button danger" id="two-factor-confirm">Turn off</button>`;
        document.querySelector('#two-factor-confirm').onclick = async () => {
          try {
            state.user = {
              ...state.user,
              ...(await apiRequest(
                '/auth/2fa/disable',
                {
                  method: 'POST',
                  body: JSON.stringify({
                    password: document.querySelector('#two-factor-password').value,
                    code: document.querySelector('#two-factor-code').value,
                  }),
                },
                state.token,
              )),
            };
            persist();
            area.innerHTML = '<p>Two-step sign-in is off.</p>';
          } catch (error) {
            failed(error);
          }
        };
      });
      document.querySelector('#logout').onclick = () => {
        close();
        signOut();
      };
      document.querySelector('#logout-everywhere').onclick = () => {
        close();
        signOut({ everywhere: true });
      };
      document.querySelector('#export-data').onclick = exportMyData;
      document.querySelector('#delete-account').onclick = async () => {
        const password = document.querySelector('#delete-password').value;
        const error = document.querySelector('#modal-error');
        if (!password) {
          error.textContent = 'Enter your password to delete your account.';
          return;
        }
        if (
          !window.confirm(
            'Delete your account and everything personal to you? This cannot be undone.',
          )
        ) {
          return;
        }
        try {
          await apiRequest(
            '/auth/me',
            { method: 'DELETE', body: JSON.stringify({ password }) },
            state.token,
          );
          close();
          await signOut();
          notify('Your account has been deleted.');
        } catch (failure) {
          error.textContent = failure.message || 'Could not delete your account.';
        }
      };
    },
  },
  project: {
    eyebrow: 'New workspace',
    title: 'Create a project',
    blurb: 'You become the project lead automatically.',
    submit: 'Create project',
    fields: () => `
      <label>Project name<input name="name" required placeholder="Atlas launch" /></label>
      <label>Project key<input name="key" required maxlength="10" placeholder="ATL" /></label>
      <button type="button" class="link-quiet" id="open-demo">or open a demo workspace to look around</button>`,
    run: async (data) => {
      state.project = await apiRequest(
        '/projects',
        {
          method: 'POST',
          body: JSON.stringify({
            name: data.name,
            key: data.key.toUpperCase(),
            // Where this browser is: the best first guess at where the team works.
            timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
          }),
        },
        state.token,
      );
      return `${state.project.name} created. You are project lead.`;
    },
    bind: (close) => {
      document.querySelector('#open-demo').onclick = async (event) => {
        event.target.disabled = true;
        event.target.textContent = 'Building it…';
        try {
          state.project = await apiRequest('/projects/demo', { method: 'POST' }, state.token);
          close();
          commit();
          notify('A demo team, sprint and history to look around.');
        } catch (error) {
          document.querySelector('#modal-error').textContent =
            error.message || 'Could not open the demo.';
          event.target.disabled = false;
          event.target.textContent = 'or open a demo workspace to look around';
        }
      };
    },
  },
  oneOnOne: {
    eyebrow: 'One-to-ones',
    title: 'Schedule a 1-on-1',
    blurb: 'Booked here, it shows on the reviews page and in the prep brief.',
    submit: 'Schedule it',
    fields: (options = {}) => {
      // Tomorrow at ten, local time, as a place to start.
      const start = new Date(Date.now() + 86400000);
      start.setHours(10, 0, 0, 0);
      const local = new Date(start.getTime() - start.getTimezoneOffset() * 60000)
        .toISOString()
        .slice(0, 16);
      return `
      ${isLead() ? `<label>With<select name="member_id">${people(options.member || state.reviewMember || state.user?.id)}</select></label>` : `<input type="hidden" name="member_id" value="${state.user?.id}" />`}
      <label>When<input name="at" type="datetime-local" required value="${local}" /></label>
      <label>Where<input name="where" maxlength="80" placeholder="Google Meet, or the small room" /></label>`;
    },
    run: async (data) => {
      await apiRequest(
        `/projects/${state.project.id}/members/${data.member_id}/one-on-ones`,
        {
          method: 'POST',
          // The browser's local time, sent with its offset.
          body: JSON.stringify({ at: new Date(data.at).toISOString(), where: data.where || '' }),
        },
        state.token,
      );
      return '1-on-1 scheduled.';
    },
  },
  holiday: {
    eyebrow: 'Time away',
    title: 'Book leave',
    blurb: 'These hours come straight out of what the planner has to work with.',
    submit: 'Book leave',
    fields: (options = {}) => {
      const start = options.start || localDay();
      return `
      <label>Person<select name="member_id"><option value="">Everyone (a team holiday)</option>${people(state.user?.id)}</select></label>
      <label>First day<input name="start_date" type="date" required value="${start}" /></label>
      <label>Last day<input name="end_date" type="date" required value="${start}" /></label>
      <label class="check"><input type="checkbox" name="half_day" /> Only half of the first day</label>
      <label>Reason<input name="reason" maxlength="120" placeholder="Annual leave" /></label>`;
    },
    run: async (data) => {
      await apiRequest(
        `/projects/${state.project.id}/holidays`,
        {
          method: 'POST',
          body: JSON.stringify({
            // Empty means everyone: a public holiday takes the day from the whole team.
            member_id: data.member_id || null,
            start_date: data.start_date,
            end_date: data.half_day ? data.start_date : data.end_date,
            half_day: Boolean(data.half_day),
            reason: data.reason || 'Leave',
          }),
        },
        state.token,
      );
      if (!data.member_id) return 'Team holiday booked. Everyone’s capacity updated.';
      return data.half_day
        ? 'Half day booked. Capacity updated.'
        : 'Leave booked. Capacity updated.';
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
      return 'Remembered.';
    },
  },
  import: {
    eyebrow: 'Bring work across',
    title: 'Import a CSV',
    blurb: 'A Jira or Trello export. Stories arrive in the backlog, and you see them first.',
    submit: 'Read the file',
    fields: () => `
      <label>CSV file<input type="file" id="import-file" accept=".csv,text/csv" /></label>
      <label>…or paste it<textarea name="csv" placeholder="Summary,Status,Story Points,Assignee"></textarea></label>`,
    run: async (data) => {
      const csv = (data.csv || '').trim();
      if (!csv) throw new Error('Choose a file or paste the CSV first.');
      state.importCsv = csv;
      state.importPreview = await apiRequest(
        `/projects/${state.project.id}/import`,
        { method: 'POST', body: JSON.stringify({ csv, dry_run: true }) },
        state.token,
      );
      state.view = 'backlog';
      return `${state.importPreview.rows.length} stories read. Nothing is saved yet.`;
    },
    bind: () => {
      document.querySelector('#import-file').onchange = async (event) => {
        const file = event.target.files?.[0];
        if (file) document.querySelector('[name="csv"]').value = await file.text();
      };
    },
  },
  issue: {
    eyebrow: 'Sprint planning',
    title: 'Create new story',
    tag: 'AI copilot',
    sheet: true,
    blurb: 'Describe the work. Leave points and owner empty and the planner will propose them.',
    submit: 'Add story',
    // Where it will land, said on the button that sends it there.
    submitLabel: (options = {}) =>
      options.backlog || !state.sprints.length
        ? 'Add to the backlog'
        : `Create story &amp; add to ${html(activeSprint().name)}`,
    fields: () => `
      <div class="sheet-row">
        <label class="pill-field">${icon('person', 18)}<span class="sr-only">Assignee</span><select name="assignee_id" aria-label="Assignee"><option value="">Let the planner decide</option>${people()}</select></label>
        <label class="pill-field"><span>Priority:</span><select name="priority" aria-label="Priority"><option value="high">High</option><option value="medium" selected>Medium</option><option value="low">Low</option></select></label>
        <label class="pill-field type"><span>Issue type:</span><select name="issue_type" aria-label="Type"><option value="story">User story</option><option value="feature">Feature</option><option value="task">Task</option><option value="bug">Bug</option></select></label>
      </div>
      <label class="caps">Story title<input name="title" required placeholder="Rebuild the checkout form" /></label>
      <section class="copilot">
        <p class="copilot-head"><i class="dot"></i>AI estimation &amp; complexity copilot</p>
        <div class="copilot-main"><p><strong id="points-shown">–</strong><span>Story points</span></p><button type="button" class="ai-inline" id="write-story">${spark(13)}Write the rest from the title</button></div>
        <p class="ai-note" id="write-note" role="status">Type the title, and the model drafts the description, the acceptance criteria and an estimate from it.</p>
        <div class="copilot-points"><span>Points</span><div role="group" aria-label="Story points">${[
          0, 1, 2, 3, 5, 8, 13,
        ]
          .map(
            (points) =>
              `<button type="button" class="point-pick${points ? '' : ' active'}" data-points="${points}" aria-label="${points ? `${points} points` : 'No estimate'}">${points || '?'}</button>`,
          )
          .join('')}</div><input name="story_points" type="hidden" value="0" /></div>
      </section>
      <label class="caps">Story description &amp; technical scope<textarea name="description" rows="5" placeholder="What needs to happen, and anything that makes it tricky."></textarea></label>
      <label class="caps">Acceptance criteria<textarea name="checklist" rows="4" placeholder="One item per line: what has to be true for it to be done"></textarea></label>`,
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
            priority: data.priority || 'medium',
            story_points: Number(data.story_points) || 0,
            assignee_id: data.assignee_id || null,
            checklist: (data.checklist || '')
              .split('\n')
              .map((line) => line.replace(/^\s*[-*]\s*/, '').trim())
              .filter(Boolean)
              .slice(0, 30)
              .map((text) => ({ text: text.slice(0, 200) })),
          }),
        },
        state.token,
      );
      const toBacklog = options.backlog || !state.sprints.length;
      const where = toBacklog ? 'the backlog' : sprint.name;
      return `Story added to ${where}.`;
    },
    // A whole story from its title: filled into the form, for a person to
    // change before anything is saved.
    bind: () => {
      const button = document.querySelector('#write-story');
      const note = document.querySelector('#write-note');
      // form.elements, not the form itself: fields.title is the form's own title
      // attribute, so writing to it left the title field untouched.
      const fields = document.querySelector('#modal-form').elements;
      // The pills and the figure follow the points field, whoever set it.
      const shown = document.querySelector('#points-shown');
      const showPoints = () => {
        const points = Number(fields.story_points.value) || 0;
        shown.textContent = points || '–';
        document
          .querySelectorAll('.point-pick')
          .forEach((pick) =>
            pick.classList.toggle('active', Number(pick.dataset.points) === points),
          );
      };
      document.querySelectorAll('.point-pick').forEach(
        (pick) =>
          (pick.onclick = () => {
            fields.story_points.value = pick.dataset.points;
            showPoints();
          }),
      );
      button.onclick = async () => {
        const idea = fields.title.value.trim();
        if (!idea) {
          note.textContent = 'Type a line about it first.';
          return;
        }
        button.disabled = true;
        note.textContent = 'Writing…';
        try {
          const draft = await apiRequest(
            `/projects/${state.project.id}/stories/draft`,
            { method: 'POST', body: JSON.stringify({ idea }) },
            state.token,
          );
          if (draft.generated_by === 'rules') {
            note.textContent = 'Writing a story needs a model.';
            return;
          }
          fields.title.value = draft.title;
          fields.description.value = draft.description;
          // Acceptance criteria become the checklist, ticked off as they are met.
          fields.checklist.value = draft.acceptance.join('\n');
          if (draft.story_points) fields.story_points.value = draft.story_points;
          showPoints();
          fields.issue_type.value = draft.issue_type;
          note.textContent = `Written by ${draft.generated_by}. Change anything before adding it.`;
        } catch (error) {
          note.textContent = error.message || 'That did not work.';
        } finally {
          button.disabled = false;
        }
      };
    },
  },
  fromNotes: {
    eyebrow: 'Backlog',
    title: 'Stories from meeting notes',
    blurb:
      'Paste the notes. The work they ask for comes back as draft stories to tick; nothing is added until you do.',
    submit: 'Read the notes',
    fields: () =>
      '<label>Notes<textarea name="notes" rows="10" required maxlength="20000" placeholder="Refinement, 26 Sept: support wants failed webhooks retried…"></textarea></label>',
    run: async (data) => {
      const drafts = await apiRequest(
        `/projects/${state.project.id}/stories/from-notes`,
        { method: 'POST', body: JSON.stringify({ notes: data.notes }) },
        state.token,
      );
      state.fromNotes = { data: drafts };
      state.view = 'backlog';
      return drafts.stories.length
        ? `${drafts.stories.length} draft ${drafts.stories.length === 1 ? 'story' : 'stories'} to look over.`
        : drafts.note || 'Nothing to add.';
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
      const today = localDay();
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
      // Straight on to looking back at it, while it is fresh.
      setTimeout(() => openRetro(options.sprintId));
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
      return `Invitation sent to ${data.email}.`;
    },
  },
};

/**
 * Deleting, with a few seconds to take it back. The thing is hidden at once and
 * only deleted on the server once Undo has had its chance -- or as the page
 * closes, so a delete is never quietly lost with the tab.
 */
const leaving = new Map();
const deleteLater = (id, path, message) => {
  state.pendingDeletes.add(id);
  const gone = (item) => item.id !== id;
  [state.backlog, state.issues, state.epics] = [
    state.backlog.filter(gone),
    state.issues.filter(gone),
    state.epics.filter(gone),
  ];
  render();
  const send = async () => {
    leaving.delete(id);
    try {
      await apiRequest(path, { method: 'DELETE' }, state.token);
    } catch (error) {
      notify(error.message || 'Could not delete that.');
    }
    state.pendingDeletes.delete(id);
    commit();
  };
  const timer = setTimeout(send, UNDO_MS);
  leaving.set(id, () =>
    fetch(path, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${state.token}` },
      keepalive: true,
    }),
  );
  notify(message, () => {
    clearTimeout(timer);
    leaving.delete(id);
    state.pendingDeletes.delete(id);
    commit();
  });
};
window.addEventListener('pagehide', () => leaving.forEach((send) => send()));
/**
 * An image pasted into a text box: uploaded, then written in as Markdown where
 * the cursor was. Anything else pasted is left to the browser.
 */
const pasteImage = async (event) => {
  const file = [...(event.clipboardData?.items || [])]
    .find((item) => item.type.startsWith('image/'))
    ?.getAsFile();
  if (!file || !state.project) return;
  event.preventDefault();
  const field = event.currentTarget;
  const at = field.selectionStart ?? field.value.length;
  notify('Attaching the image…');
  try {
    const saved = await apiRequest(
      `/projects/${state.project.id}/attachments`,
      { method: 'POST', body: file, headers: { 'Content-Type': file.type } },
      state.token,
    );
    // The page may have been repainted while it uploaded: write into the box as it is now.
    const target = (field.id && document.getElementById(field.id)) || field;
    const image = `![image](${saved.url})`;
    target.value = `${target.value.slice(0, at)}${image}${target.value.slice(at)}`;
    target.dispatchEvent(new Event('input', { bubbles: true }));
  } catch (error) {
    notify(error.message || 'Could not attach that image.');
  }
};
const modal = (type, options = {}) => {
  const spec = MODALS[type];
  if (!spec) return;
  document.body.insertAdjacentHTML(
    'beforeend',
    spec.sheet
      ? // A side sheet: a header, the form scrolling under it, and its actions pinned below.
        `<div class="modal-backdrop sheet" id="modal"><div class="modal" role="dialog" aria-modal="true" aria-label="${spec.title}"><div class="sheet-head"><i class="tile mint">${icon('add', 20)}</i><div><h2>${spec.title}${spec.tag ? `<span class="tag mint">${spec.tag}</span>` : ''}</h2><p>${html(state.project?.name || '')}${state.sprints.length && !options.backlog ? ` · ${html(activeSprint().name)}` : ' · Backlog'}</p></div><button type="button" class="icon-button" id="close-sheet" aria-label="Close">${icon('close', 20)}</button></div><form class="form-grid" id="modal-form"><div class="sheet-body">${spec.fields(options)}<p class="modal-error" id="modal-error"></p></div><div class="modal-actions"><button type="button" class="close" id="close-modal">Cancel</button><button type="submit" class="button dark">${spec.submitLabel?.(options) || spec.submit}</button></div></form></div></div>`
      : `<div class="modal-backdrop" id="modal"><div class="modal" role="dialog" aria-modal="true" aria-label="${spec.title}"><p class="eyebrow">${spec.eyebrow}</p><h2>${spec.title}</h2><p>${spec.blurb}</p><form class="form-grid" id="modal-form">${spec.fields(options)}<p class="modal-error" id="modal-error"></p><div class="modal-actions"><button type="button" class="close" id="close-modal">Cancel</button><button type="submit" class="button dark">${spec.submit}</button></div></form></div></div>`,
  );
  const backdrop = document.querySelector('#modal');
  const close = () => backdrop.remove();
  document.querySelector('#close-modal').onclick = close;
  document.querySelector('#close-sheet')?.addEventListener('click', close);
  backdrop.onclick = (event) => {
    if (event.target === backdrop) close();
  };
  document.addEventListener('keydown', function escape(event) {
    if (event.key !== 'Escape') return;
    document.removeEventListener('keydown', escape);
    close();
  });
  backdrop.querySelector('input, textarea, select')?.focus();
  // Buttons inside a modal that are not its submit: an account menu's sign out.
  spec.bind?.(close);
  backdrop.querySelector('textarea[name="description"]')?.addEventListener('paste', pasteImage);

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
      button.innerHTML = spec.submitLabel?.(options) || spec.submit;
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
  document.querySelector('#account')?.addEventListener('click', () => modal('account'));
  if (state.user) listenForChanges();
  document.querySelector('#ask-open')?.addEventListener('click', () => {
    state.askOpen = !state.askOpen;
    render();
    if (state.askOpen) document.querySelector('#ask-text')?.focus();
  });
  document.querySelector('#ask-close')?.addEventListener('click', () => {
    state.askOpen = false;
    render();
  });
  document.querySelectorAll('[data-ask]').forEach((button) => {
    button.onclick = () => askAssistant(button.dataset.ask);
  });
  document.querySelector('#ask-text')?.addEventListener('input', (event) => {
    state.askDraft = event.target.value;
  });
  document.querySelector('#ask-text')?.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      askAssistant(state.askDraft);
    }
  });
  document.querySelector('#ask-form')?.addEventListener('submit', (event) => {
    event.preventDefault();
    askAssistant(state.askDraft);
  });
  document.querySelectorAll('[data-open-story]').forEach((button) => {
    button.onclick = () => {
      state.askOpen = false;
      openStory(button.dataset.openStory);
    };
  });
  document.querySelectorAll('[data-apply]').forEach((button) => {
    button.onclick = () => {
      const [turn, at] = button.dataset.apply.split(':').map(Number);
      applyProposal(turn, at);
    };
  });
  // The newest answer in view, without the reader scrolling for it.
  const thread = document.querySelector('#ask-thread');
  if (thread) thread.scrollTop = thread.scrollHeight;
  document.querySelector('#inbox')?.addEventListener('click', () => {
    state.inboxOpen = !state.inboxOpen;
    render();
    if (state.inboxOpen) syncInbox();
  });
  document.querySelector('#inbox-read-all')?.addEventListener('click', () => readNews());
  document.querySelectorAll('[data-note]').forEach((button) => {
    button.onclick = () => {
      state.inboxOpen = false;
      readNews([button.dataset.note]);
      openStory(button.dataset.noteIssue);
    };
  });
  document.querySelector('#inbox-native')?.addEventListener('change', async (event) => {
    if (!event.target.checked) {
      state.nativeNews = false;
    } else if (!nativeSupported()) {
      notify('This browser cannot show notifications.');
      state.nativeNews = false;
    } else {
      state.nativeNews = await askForNative();
      if (!state.nativeNews) notify('Notifications are blocked for this site in your settings.');
    }
    persist();
    render();
  });
  document.querySelector('#resend-verification')?.addEventListener('click', async (event) => {
    event.currentTarget.disabled = true;
    try {
      const sent = await apiRequest('/auth/verify-email/resend', { method: 'POST' }, state.token);
      notify(sent.status);
    } catch (error) {
      notify(error.message || 'Could not send another link.');
    }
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
  document
    .querySelectorAll('#add-holiday, [data-book-leave-new]')
    .forEach((button) => (button.onclick = () => modal('holiday')));
  document.querySelector('#new-issue')?.addEventListener('click', () => modal('issue'));
  document.querySelector('[data-new-story]')?.addEventListener('click', () => modal('issue'));
  document.querySelector('#banner-close')?.addEventListener('click', () => {
    state.bannerClosed = true;
    render();
  });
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
      state.plan = null;
      state.view = 'work';
      commit();
      notify(
        `${rows.length} ${rows.length === 1 ? 'story' : 'stories'} assigned` +
          (cleared.length ? `, ${cleared.length} left without an owner.` : '.'),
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
  document.querySelectorAll('[data-backlog-page]').forEach(
    (button) =>
      (button.onclick = () => {
        state.backlogPage = Number(button.dataset.backlogPage);
        render();
      }),
  );
  document.querySelector('#backlog-more')?.addEventListener('click', (event) => {
    event.currentTarget.disabled = true;
    state.backlogPage = (state.backlogPage || 0) + 1;
    // The limit grows rather than a page being fetched on its own, so the next
    // re-read after any change keeps everything already on screen.
    state.backlogLimit += BACKLOG_PAGE;
    syncProjectFromApi();
  });
  // Ranking: drag a row, or Alt+↑/↓ on it. The new rank sits halfway between
  // its new neighbours, so only the moved story is written.
  const rankTo = async (issueId, index) => {
    const rows = state.backlog.filter(filtered);
    const issue = rows.find((item) => item.id === issueId);
    const others = rows.filter((item) => item !== issue);
    const at = Math.max(0, Math.min(index, others.length));
    const [before, after] = [others[at - 1], others[at]];
    if (
      !issue ||
      (before === rows[rows.indexOf(issue) - 1] && after === rows[rows.indexOf(issue) + 1])
    )
      return;
    const previous = issue.order;
    issue.order =
      before && after
        ? (before.order + after.order) / 2
        : before
          ? before.order + 1
          : after.order - 1;
    state.backlog.sort((a, b) => a.order - b.order);
    // Follow the story to whichever page it now falls on.
    state.backlogPage = Math.floor(
      state.backlog.filter(filtered).findIndex((item) => item.id === issueId) / BACKLOG_ROWS,
    );
    persist();
    render();
    document.querySelector(`[data-open-issue="${issueId}"]`)?.focus();
    try {
      await apiRequest(
        `/projects/${state.project.id}/issues/${issueId}`,
        { method: 'PATCH', body: JSON.stringify({ rank: issue.order }) },
        state.token,
      );
      commit();
    } catch (error) {
      issue.order = previous;
      state.backlog.sort((a, b) => a.order - b.order);
      persist();
      render();
      notify(error.message || 'Could not move that story.');
    }
  };
  document.querySelectorAll('.backlog-row').forEach((row) => {
    row.addEventListener('dragstart', (event) => {
      event.dataTransfer.setData('text/plain', row.dataset.issue);
      event.dataTransfer.effectAllowed = 'move';
      row.classList.add('dragging');
    });
    row.addEventListener('dragend', () => row.classList.remove('dragging'));
    row.addEventListener('dragover', (event) => {
      event.preventDefault();
      const below = event.offsetY > row.offsetHeight / 2;
      row.classList.toggle('drop-above', !below);
      row.classList.toggle('drop-below', below);
    });
    row.addEventListener('dragleave', () => row.classList.remove('drop-above', 'drop-below'));
    row.addEventListener('drop', (event) => {
      event.preventDefault();
      const below = row.classList.contains('drop-below');
      row.classList.remove('drop-above', 'drop-below');
      const moved = event.dataTransfer.getData('text/plain');
      const others = state.backlog.filter(filtered).filter((item) => item.id !== moved);
      const index = others.findIndex((item) => item.id === row.dataset.issue);
      if (index !== -1) rankTo(moved, index + (below ? 1 : 0));
    });
    row.querySelector('[data-open-issue]')?.addEventListener('keydown', (event) => {
      if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
      event.preventDefault();
      const rows = state.backlog.filter(filtered);
      const index = rows.findIndex((item) => item.id === row.dataset.issue);
      rankTo(row.dataset.issue, index + (event.key === 'ArrowUp' ? -1 : 1));
    });
  });
  // The backlog check, and estimates proposed for what has none.
  const checkBacklog = async () => {
    state.tidy = { ...(state.tidy || {}), review: null };
    render();
    try {
      const review = await apiRequest(
        `/projects/${state.project.id}/backlog/review`,
        {},
        state.token,
      );
      if (state.tidy) state.tidy.review = review;
    } catch (error) {
      state.tidy = null;
      notify(error.message || 'Could not check the backlog.');
    }
    render();
  };
  document.querySelector('#tidy-backlog')?.addEventListener('click', () => {
    state.tidy = {};
    checkBacklog();
  });
  document.querySelector('#tidy-close')?.addEventListener('click', () => {
    state.tidy = null;
    render();
  });
  document.querySelector('#estimate-backlog')?.addEventListener('click', async () => {
    state.tidy.estimating = true;
    render();
    try {
      const estimates = await apiRequest(
        `/projects/${state.project.id}/backlog/estimate`,
        { method: 'POST' },
        state.token,
      );
      if (state.tidy) state.tidy.estimates = estimates;
    } catch (error) {
      notify(error.message || 'Could not propose estimates.');
    }
    if (state.tidy) state.tidy.estimating = false;
    render();
  });
  document.querySelector('#estimates-apply')?.addEventListener('click', async (event) => {
    event.currentTarget.disabled = true;
    const ticked = [...document.querySelectorAll('[data-estimate]:checked')].map((box) => [
      box.dataset.estimate,
      Number(document.querySelector(`[data-estimate-points="${box.dataset.estimate}"]`).value),
    ]);
    const results = await Promise.allSettled(
      ticked
        .filter(([, points]) => points > 0)
        .map(([issueId, points]) =>
          apiRequest(
            `/projects/${state.project.id}/issues/${issueId}`,
            { method: 'PATCH', body: JSON.stringify({ story_points: points }) },
            state.token,
          ),
        ),
    );
    const failed = results.filter((result) => result.status === 'rejected').length;
    notify(
      failed
        ? `${results.length - failed} estimates saved; ${failed} could not be.`
        : `${results.length} ${results.length === 1 ? 'estimate' : 'estimates'} saved.`,
    );
    state.tidy.estimates = null;
    commit();
    checkBacklog();
  });
  document
    .querySelector('#stories-from-notes')
    ?.addEventListener('click', () => modal('fromNotes'));
  document.querySelector('#notes-close')?.addEventListener('click', () => {
    state.fromNotes = null;
    render();
  });
  document.querySelector('#notes-add')?.addEventListener('click', async (event) => {
    event.currentTarget.disabled = true;
    const ticked = [...document.querySelectorAll('[data-draft]:checked')].map(
      (box) => state.fromNotes.data.stories[Number(box.dataset.draft)],
    );
    // One at a time, so they arrive in the backlog in the order the notes gave them.
    let added = 0;
    for (const story of ticked) {
      try {
        await apiRequest(
          `/projects/${state.project.id}/issues`,
          {
            method: 'POST',
            body: JSON.stringify({
              title: story.title,
              description: story.description,
              story_points: story.story_points,
              issue_type: story.issue_type,
              checklist: story.acceptance.map((text) => ({ text })),
            }),
          },
          state.token,
        );
        added += 1;
      } catch {
        /* Counted below. */
      }
    }
    notify(
      added === ticked.length
        ? `${added} ${added === 1 ? 'story' : 'stories'} added to the backlog.`
        : `${added} of ${ticked.length} added; the rest could not be.`,
    );
    state.fromNotes = null;
    commit();
  });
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
        notify(`Moved into ${sprint.name}.`, async () => {
          await apiRequest(
            `/projects/${state.project.id}/issues/${button.dataset.toSprint}`,
            { method: 'PATCH', body: JSON.stringify({ sprint_id: null }) },
            state.token,
          ).catch((error) => notify(error.message || 'Could not move it back.'));
          commit();
        });
      } catch (error) {
        notify(error.message || 'Could not move that story.');
      }
    };
  });
  document.querySelectorAll('[data-drop-issue]').forEach((button) => {
    button.onclick = () =>
      deleteLater(
        button.dataset.dropIssue,
        `/projects/${state.project.id}/issues/${button.dataset.dropIssue}`,
        'Story deleted.',
      );
  });
  document.querySelectorAll('[data-remove-member]').forEach((button) => {
    button.onclick = async () => {
      const member = state.members.find((item) => item.id === button.dataset.removeMember);
      if (
        !window.confirm(
          `Take ${member?.name || 'this person'} off ${state.project.name}? ` +
            'Work they finished keeps their name. Anything still open loses its owner ' +
            'and shows as needing one.',
        )
      )
        return;
      try {
        await apiRequest(
          `/projects/${state.project.id}/members/${button.dataset.removeMember}`,
          { method: 'DELETE' },
          state.token,
        );
        commit();
        notify(`${member?.name || 'They'} no longer count toward the sprint.`);
      } catch (error) {
        notify(error.message || 'Could not remove that person.');
      }
    };
  });
  document.querySelectorAll('[data-cancel-invite]').forEach((button) => {
    button.onclick = async () => {
      try {
        await apiRequest(
          `/projects/${state.project.id}/invitations/${button.dataset.cancelInvite}`,
          { method: 'DELETE' },
          state.token,
        );
        commit();
        notify('Invitation cancelled. The link no longer works.');
      } catch (error) {
        notify(error.message || 'Could not cancel that invitation.');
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

  // Your own photo and title. A photo is cut to a 128px square here, so what
  // is sent is a few kilobytes whatever the camera made.
  const saveProfile = async (changes, done) => {
    try {
      await apiRequest(
        `/projects/${state.project.id}/members/${state.user.id}`,
        { method: 'PATCH', body: JSON.stringify(changes) },
        state.token,
      );
      commit();
      notify(done);
    } catch (error) {
      notify(error.message || 'Could not save that.');
    }
  };
  document.querySelector('#avatar-file')?.addEventListener('change', async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      const bitmap = await createImageBitmap(file);
      const side = Math.min(bitmap.width, bitmap.height);
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 128;
      canvas
        .getContext('2d')
        .drawImage(
          bitmap,
          (bitmap.width - side) / 2,
          (bitmap.height - side) / 2,
          side,
          side,
          0,
          0,
          128,
          128,
        );
      const photo = canvas.toDataURL('image/webp', 0.85);
      await saveProfile(
        {
          avatar: photo.startsWith('data:image/webp')
            ? photo
            : canvas.toDataURL('image/jpeg', 0.85),
        },
        'Photo saved.',
      );
    } catch {
      notify('That picture could not be read. Try a PNG or JPEG.');
    }
  });
  document
    .querySelector('#avatar-remove')
    ?.addEventListener('click', () => saveProfile({ avatar: '' }, 'Photo removed.'));
  document.querySelector('#title-form')?.addEventListener('submit', (event) => {
    event.preventDefault();
    saveProfile({ title: document.querySelector('#title-text').value.trim() }, 'Title saved.');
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
    state.month = localDay().slice(0, 7);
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
  const slack = async (method, path = '', body) => {
    try {
      const result = await apiRequest(
        `/projects/${state.project.id}/integrations/slack${path}`,
        { method, ...(body ? { body: JSON.stringify(body) } : {}) },
        state.token,
      );
      if (result) state.integrations = result;
      render();
      return true;
    } catch (error) {
      notify(error.message || 'Slack did not work.');
      return false;
    }
  };
  document.querySelector('#github-connect')?.addEventListener('click', async () => {
    try {
      state.githubSetup = await apiRequest(
        `/projects/${state.project.id}/integrations/github`,
        { method: 'POST' },
        state.token,
      );
      state.integrations = { ...state.integrations, github_connected: true };
      render();
    } catch (error) {
      notify(error.message || 'Could not connect GitHub.');
    }
  });
  document.querySelector('#github-disconnect')?.addEventListener('click', async () => {
    try {
      state.integrations = await apiRequest(
        `/projects/${state.project.id}/integrations/github`,
        { method: 'DELETE' },
        state.token,
      );
      state.githubSetup = null;
      render();
      notify('GitHub disconnected.');
    } catch (error) {
      notify(error.message || 'Could not disconnect GitHub.');
    }
  });
  document.querySelector('#github-done')?.addEventListener('click', () => {
    // The secret is not shown again: it only ever existed on this screen.
    state.githubSetup = null;
    render();
  });
  document.querySelector('#import-csv')?.addEventListener('click', () => modal('import'));
  document.querySelector('#import-cancel')?.addEventListener('click', () => {
    state.importPreview = null;
    render();
  });
  document.querySelector('#import-accept')?.addEventListener('click', async (event) => {
    event.currentTarget.disabled = true;
    try {
      const done = await apiRequest(
        `/projects/${state.project.id}/import`,
        { method: 'POST', body: JSON.stringify({ csv: state.importCsv, dry_run: false }) },
        state.token,
      );
      state.importPreview = null;
      state.importCsv = '';
      commit();
      notify(`${done.imported} stories imported into the backlog.`);
    } catch (error) {
      notify(error.message || 'Could not import those stories.');
      render();
    }
  });
  document.querySelector('#slack-connect')?.addEventListener('click', async () => {
    const url = document.querySelector('#slack-webhook').value.trim();
    if (await slack('PUT', '', { webhook_url: url })) notify('Slack connected.');
  });
  const slackCommand = async (method, body) => {
    try {
      state.integrations = await apiRequest(
        `/projects/${state.project.id}/integrations/slack-command`,
        { method, body: body ? JSON.stringify(body) : undefined },
        state.token,
      );
      render();
      notify(method === 'PUT' ? '/standup is on.' : '/standup is off.');
    } catch (error) {
      notify(error.message || 'That did not work.');
    }
  };
  document.querySelector('#slack-command-connect')?.addEventListener('click', () =>
    slackCommand('PUT', {
      signing_secret: document.querySelector('#slack-signing-secret').value,
    }),
  );
  document
    .querySelector('#slack-command-disconnect')
    ?.addEventListener('click', () => slackCommand('DELETE'));
  document.querySelector('#sentry-connect')?.addEventListener('click', async () => {
    try {
      state.integrations = await apiRequest(
        `/projects/${state.project.id}/integrations/sentry`,
        {
          method: 'PUT',
          body: JSON.stringify({ client_secret: document.querySelector('#sentry-secret').value }),
        },
        state.token,
      );
      render();
      notify('Sentry connected. Point its issue webhook at the address shown.');
    } catch (error) {
      notify(error.message || 'Could not connect Sentry.');
    }
  });
  document.querySelector('#sentry-disconnect')?.addEventListener('click', async () => {
    try {
      state.integrations = await apiRequest(
        `/projects/${state.project.id}/integrations/sentry`,
        { method: 'DELETE' },
        state.token,
      );
      render();
      notify('Sentry disconnected.');
    } catch (error) {
      notify(error.message || 'Could not disconnect Sentry.');
    }
  });
  // Triage: into the backlog as drafted, or gone.
  const triage = async (id, verdict) => {
    try {
      const taken = await apiRequest(
        `/projects/${state.project.id}/triage/${id}/${verdict}`,
        { method: 'POST', body: verdict === 'accept' ? '{}' : undefined },
        state.token,
      );
      state.triage = state.triage.filter((item) => item.id !== id);
      commit();
      notify(verdict === 'accept' ? `${taken.title} is in the backlog.` : 'Dismissed.');
    } catch (error) {
      notify(error.message || 'That did not work.');
    }
  };
  document.querySelectorAll('[data-triage-accept]').forEach((button) => {
    button.onclick = () => triage(button.dataset.triageAccept, 'accept');
  });
  document.querySelectorAll('[data-triage-dismiss]').forEach((button) => {
    button.onclick = () => triage(button.dataset.triageDismiss, 'dismiss');
  });
  document.querySelector('#slack-disconnect')?.addEventListener('click', async () => {
    if (await slack('DELETE')) notify('Slack disconnected.');
  });
  document.querySelectorAll('#slack-post, [data-slack-post]').forEach(
    (button) =>
      (button.onclick = async () => {
        if (await slack('POST', '/standup')) notify('Today’s standup is in Slack.');
      }),
  );
  document.querySelectorAll('[data-role-member]').forEach(
    (select) =>
      (select.onchange = async () => {
        try {
          state.project = await apiRequest(
            `/projects/${state.project.id}/members/${select.dataset.roleMember}/role`,
            { method: 'PUT', body: JSON.stringify({ role: select.value }) },
            state.token,
          );
          commit();
          notify(select.value === 'lead' ? 'Now a project lead.' : 'Now a member.');
        } catch (error) {
          notify(error.message || 'Could not change that role.');
          render();
        }
      }),
  );
  document.querySelector('#transfer-project')?.addEventListener('click', async () => {
    const select = document.querySelector('#transfer-to');
    const name = select.selectedOptions[0]?.textContent;
    if (!window.confirm(`Hand ${state.project.name} to ${name}? You stay on as a lead.`)) return;
    try {
      state.project = await apiRequest(
        `/projects/${state.project.id}/transfer`,
        { method: 'POST', body: JSON.stringify({ member_id: select.value }) },
        state.token,
      );
      commit();
      notify(`${name} now owns ${state.project.name}.`);
    } catch (error) {
      notify(error.message || 'Could not hand the project over.');
    }
  });
  document.querySelector('#project-settings')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const time = (id) => document.querySelector(id)?.value || null;
    try {
      state.project = await apiRequest(
        `/projects/${state.project.id}`,
        {
          method: 'PATCH',
          body: JSON.stringify({
            timezone: document.querySelector('#project-timezone').value,
            standup_post_time: time('#standup-time'),
            journal_reminder_time: time('#reminder-time'),
          }),
        },
        state.token,
      );
      state.projects = state.projects.map((project) =>
        project.id === state.project.id ? state.project : project,
      );
      commit();
      notify(`Settings saved. Today is now worked out in ${state.project.timezone}.`);
    } catch (error) {
      notify(error.message || 'Could not save the settings.');
    }
  });
  const memoryPath = () => `/projects/${state.project.id}/memories`;
  const reviewsPath = (member) => `/projects/${state.project.id}/members/${member}`;
  // A person's goals and saved reviews, fetched when they are picked. A saved
  // review for the period on screen opens straight away: it is what was
  // discussed, and writing a fresh one should be a choice.
  const loadPerson = async (member) => {
    state.goals = [];
    state.savedReviews = [];
    if (!member || member === 'team') return render();
    try {
      [state.goals, state.savedReviews] = await Promise.all([
        apiRequest(`${reviewsPath(member)}/goals`, {}, state.token),
        apiRequest(`${reviewsPath(member)}/reviews`, {}, state.token),
      ]);
      const period = document.querySelector('#review-period')?.value;
      state.review =
        state.savedReviews.find((saved) => saved.period === period)?.review || state.review;
    } catch (error) {
      notify(error.message || 'Could not load their goals and reviews.');
    }
    render();
  };
  const currentMember = () =>
    document.querySelector('#review-member')?.value || state.reviewMember || state.user.id;
  // The team's review, or one person's: the same choice as the person picker.
  document.querySelectorAll('[data-review-mode]').forEach(
    (button) =>
      (button.onclick = () => {
        const select = document.querySelector('#review-member');
        if (!select) return;
        const team = button.dataset.reviewMode === 'team';
        if (team === (select.value === 'team')) return;
        select.value = team ? 'team' : state.user.id;
        select.dispatchEvent(new Event('change'));
        if (team) document.querySelector('#write-review')?.click();
      }),
  );
  document.querySelector('#schedule-one')?.addEventListener('click', () =>
    modal('oneOnOne', {
      member: state.reviewMember && state.reviewMember !== 'team' ? state.reviewMember : '',
    }),
  );
  document.querySelector('#session-toggle')?.addEventListener('click', () => {
    const clock = state.sessionClock;
    state.sessionClock = clock.startedAt
      ? { startedAt: null, elapsed: clock.elapsed + (Date.now() - clock.startedAt) }
      : { ...clock, startedAt: Date.now() };
    render();
  });
  document.querySelector('#session-reset')?.addEventListener('click', () => {
    state.sessionClock = { startedAt: null, elapsed: 0 };
    render();
  });
  // Something agreed in the meeting: a backlog story in their name.
  document.querySelector('#agreed-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const text = document.querySelector('#agreed-text').value.trim();
    const memberId = state.review?.member_id;
    if (!text || !memberId) return;
    try {
      await apiRequest(
        `/projects/${state.project.id}/issues`,
        {
          method: 'POST',
          body: JSON.stringify({ title: text, assignee_id: memberId, labels: ['1-on-1'] }),
        },
        state.token,
      );
      document.querySelector('#agreed-text').value = '';
      commit();
      notify('Added to the backlog in their name.');
    } catch (error) {
      notify(error.message || 'Could not add that.');
    }
  });
  // From the team's review, straight to one person's.
  document.querySelectorAll('[data-review-person]').forEach(
    (button) =>
      (button.onclick = () => {
        const select = document.querySelector('#review-member');
        if (!select) return;
        select.value = button.dataset.reviewPerson;
        select.dispatchEvent(new Event('change'));
        document.querySelector('#write-review')?.click();
      }),
  );
  document.querySelectorAll('[data-memory-tab]').forEach(
    (button) =>
      (button.onclick = () => {
        state.memoryTab = button.dataset.memoryTab;
        // The sidebar's journal, reviews and memory entries are this view's tabs.
        state.view = 'memory';
        persist();
        render();
        if (state.memoryTab === 'reviews') loadPerson(currentMember());
      }),
  );
  document.querySelector('#journal-day')?.addEventListener('change', (event) => {
    state.journalDay = event.target.value;
  });
  document.querySelector('#journal-shared')?.addEventListener('change', (event) => {
    state.journalShared = event.target.checked;
  });
  document.querySelector('#journal-focus')?.addEventListener('click', () => {
    const box = document.querySelector('#journal-text');
    box?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    box?.focus();
  });
  // The last 30 days of the journal as Markdown, for one-to-one notes.
  document.querySelectorAll('#journal-copy, #journal-copy-brief').forEach(
    (button) =>
      (button.onclick = async () => {
        const days = [...new Set(state.journal.map((entry) => entry.day))];
        const text = days
          .map(
            (day) =>
              `### ${day}\n${state.journal
                .filter((entry) => entry.day === day)
                .map((entry) => `- ${entry.text}`)
                .join('\n')}`,
          )
          .join('\n\n');
        try {
          await navigator.clipboard.writeText(text || 'Nothing in the journal yet.');
          notify('Copied the last 30 days of your journal.');
        } catch {
          notify('Could not reach the clipboard.');
        }
      }),
  );
  // Another morning's standup: that day's finished and written, the board now.
  const loadStandup = async () => {
    const sprint = activeSprint();
    state.standup = null;
    render();
    try {
      state.standup = await apiRequest(
        `/projects/${state.project.id}/sprints/${sprint.id}/standup${state.standupDay ? `?day=${state.standupDay}` : ''}`,
        {},
        state.token,
      );
    } catch (error) {
      notify(error.message || 'Could not read that standup.');
    }
    render();
  };
  document.querySelector('#standup-prev')?.addEventListener('click', () => {
    state.standupDay = standupStep(state.standupDay || localDay(), -1, activeSprint());
    loadStandup();
  });
  document.querySelector('#standup-next')?.addEventListener('click', () => {
    const next = standupStep(state.standupDay, 1, activeSprint());
    state.standupDay = next && next < localDay() ? next : null;
    loadStandup();
  });
  // The words Slack would get, read when the standup is shown.
  if (state.view === 'standup' && state.slackPreview === undefined && state.project?.id) {
    state.slackPreview = null;
    apiRequest(`/projects/${state.project.id}/integrations/slack/standup`, {}, state.token)
      .then((preview) => (state.slackPreview = preview))
      .catch(() => (state.slackPreview = { text: '', connected: false }))
      .finally(() => state.view === 'standup' && repaintLater());
  }
  document.querySelectorAll('[data-journal-day]').forEach(
    (button) =>
      (button.onclick = () => {
        state.journalDay = button.dataset.journalDay;
        render();
        document.querySelector('#journal-text')?.focus();
      }),
  );
  document.querySelector('#journal-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const day = document.querySelector('#journal-day').value;
    const shared = document.querySelector('#journal-shared').checked;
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
        { method: 'POST', body: JSON.stringify(lines.map((text) => ({ day, text, shared }))) },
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
  document.querySelectorAll('[data-suggest-add]').forEach(
    (button) =>
      (button.onclick = async () => {
        const issue = recentWork().find((item) => item.id === button.dataset.suggestAdd);
        if (!issue) return;
        try {
          const added = await apiRequest(
            `/projects/${state.project.id}/work-entries`,
            {
              method: 'POST',
              body: JSON.stringify([{ day: issue.completedOn, text: issue.title, shared: true }]),
            },
            state.token,
          );
          state.journal = [...added, ...state.journal].sort(
            (a, b) => b.day.localeCompare(a.day) || a.created_at.localeCompare(b.created_at),
          );
          persist();
          render();
        } catch (error) {
          notify(error.message || 'Could not add that to your journal.');
        }
      }),
  );
  document.querySelectorAll('[data-suggest-dismiss]').forEach(
    (button) =>
      (button.onclick = () => {
        state.dismissedSuggestions = [...state.dismissedSuggestions, button.dataset.suggestDismiss];
        persist();
        render();
      }),
  );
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
    loadPerson(state.reviewMember);
  });
  document.querySelector('#review-period')?.addEventListener('change', (event) => {
    state.reviewPeriod = event.target.value;
    state.review =
      state.savedReviews.find((saved) => saved.period === state.reviewPeriod)?.review || null;
    render();
  });
  document.querySelectorAll('[data-open-review]').forEach(
    (button) =>
      (button.onclick = () => {
        state.reviewPeriod = button.dataset.openReview;
        state.review = state.savedReviews.find(
          (saved) => saved.period === state.reviewPeriod,
        )?.review;
        render();
      }),
  );
  document.querySelector('#goal-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const text = document.querySelector('#goal-text').value.trim();
    if (!text) return;
    try {
      const goal = await apiRequest(
        `${reviewsPath(currentMember())}/goals`,
        {
          method: 'POST',
          body: JSON.stringify({ period: document.querySelector('#review-period').value, text }),
        },
        state.token,
      );
      state.goals = [...state.goals, goal];
      render();
      document.querySelector('#goal-text')?.focus();
    } catch (error) {
      notify(error.message || 'Could not add that goal.');
    }
  });
  document.querySelectorAll('[data-drop-goal]').forEach(
    (button) =>
      (button.onclick = async () => {
        try {
          await apiRequest(
            `${reviewsPath(currentMember())}/goals/${button.dataset.dropGoal}`,
            { method: 'DELETE' },
            state.token,
          );
          state.goals = state.goals.filter((goal) => goal.id !== button.dataset.dropGoal);
          render();
        } catch (error) {
          notify(error.message || 'Could not remove that goal.');
        }
      }),
  );
  document.querySelector('#save-review')?.addEventListener('click', async (event) => {
    event.currentTarget.disabled = true;
    try {
      const saved = await apiRequest(
        `${reviewsPath(state.review.member_id)}/reviews/${state.review.period}`,
        { method: 'POST' },
        state.token,
      );
      state.savedReviews = [
        saved,
        ...state.savedReviews.filter((item) => item.period !== saved.period),
      ];
      state.review = saved.review;
      render();
      notify('Saved. Both of you can now write your notes on it.');
    } catch (error) {
      notify(error.message || 'Could not save the review.');
      render();
    }
  });
  document.querySelector('#save-review-notes')?.addEventListener('click', async () => {
    const notes = {};
    const self = document.querySelector('#self-review');
    const lead = document.querySelector('#lead-comment');
    if (self) notes.self_review = self.value;
    if (lead) notes.lead_comment = lead.value;
    try {
      const saved = await apiRequest(
        `${reviewsPath(state.review.member_id)}/reviews/${state.review.period}`,
        { method: 'PATCH', body: JSON.stringify(notes) },
        state.token,
      );
      state.savedReviews = state.savedReviews.map((item) =>
        item.period === saved.period ? saved : item,
      );
      render();
      notify('Notes saved.');
    } catch (error) {
      notify(error.message || 'Could not save your notes.');
    }
  });
  document.querySelector('#write-review')?.addEventListener('click', async () => {
    const member = document.querySelector('#review-member')?.value || state.user.id;
    const period = document.querySelector('#review-period').value;
    state.reviewing = true;
    render();
    try {
      const query = `review?period=${encodeURIComponent(period)}`;
      state.review = await apiRequest(
        member === 'team'
          ? `/projects/${state.project.id}/${query}`
          : `/projects/${state.project.id}/members/${member}/${query}`,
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
  document.querySelector('#memory-notes-focus')?.addEventListener('click', () => {
    const box = document.querySelector('#memory-notes-text');
    box?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    box?.focus();
  });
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
    state.backlogPage = 0;
    render();
  });
  document.querySelector('#issue-assignee')?.addEventListener('change', (event) => {
    state.issueAssignee = event.target.value;
    render();
  });
  // Editing the board's columns. What is typed is read back into the draft
  // before any row is added or removed, so nothing typed is lost.
  const readColumns = () =>
    state.columnsDraft.map((column, index) => {
      const value = (name) => document.querySelector(`[data-col-${name}="${index}"]`)?.value;
      return {
        ...column,
        name: (value('name') ?? column.name).trim(),
        status: value('status') ?? column.status,
        limit: Number(value('limit')) || null,
      };
    });
  document.querySelector('#edit-columns')?.addEventListener('click', () => {
    state.columnsDraft = boardColumns().map((column) => ({ ...column }));
    render();
  });
  document.querySelector('#columns-cancel')?.addEventListener('click', () => {
    state.columnsDraft = null;
    render();
  });
  document.querySelector('#column-add')?.addEventListener('click', () => {
    state.columnsDraft = [
      ...readColumns(),
      { id: '', name: '', status: 'in_progress', limit: null },
    ];
    render();
    document.querySelector(`[data-col-name="${state.columnsDraft.length - 1}"]`)?.focus();
  });
  document.querySelectorAll('[data-col-remove]').forEach((button) => {
    button.onclick = () => {
      state.columnsDraft = readColumns().filter(
        (_, index) => index !== Number(button.dataset.colRemove),
      );
      render();
    };
  });
  document.querySelector('#columns-save')?.addEventListener('click', async () => {
    const draft = readColumns();
    if (draft.some((column) => !column.name)) return notify('Every column needs a name.');
    // A new column's id comes from its name, made unique on this board.
    const taken = new Set(draft.map((column) => column.id).filter(Boolean));
    const columns = draft.map((column) => {
      if (column.id) return column;
      const base =
        column.name
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, '')
          .slice(0, 30) || 'column';
      let id = base;
      for (let n = 2; taken.has(id); n += 1) id = `${base}-${n}`;
      taken.add(id);
      return { ...column, id };
    });
    try {
      state.project = await apiRequest(
        `/projects/${state.project.id}`,
        { method: 'PATCH', body: JSON.stringify({ columns }) },
        state.token,
      );
      state.projects = state.projects.map((project) =>
        project.id === state.project.id ? state.project : project,
      );
      state.columnsDraft = null;
      commit();
      notify('Board columns saved.');
    } catch (error) {
      notify(error.message || 'Could not save the columns.');
    }
  });
  document.querySelector('#issue-epic')?.addEventListener('change', (event) => {
    state.issueEpic = event.target.value;
    state.backlogPage = 0;
    render();
  });
  document.querySelector('#issue-label')?.addEventListener('change', (event) => {
    state.issueLabel = event.target.value;
    state.backlogPage = 0;
    render();
  });
  document.querySelectorAll('#clear-filters, [data-clear-filters]').forEach(
    (button) =>
      (button.onclick = () => {
        state.issueEpic = 'all';
        state.issueLabel = 'all';
        state.issueQuery = '';
        render();
      }),
  );
  document.querySelectorAll('[data-filter-epic]').forEach((button) => {
    button.onclick = () => {
      const id = button.dataset.filterEpic;
      state.issueEpic = state.issueEpic === id ? 'all' : id;
      state.backlogPage = 0;
      render();
    };
  });
  document.querySelector('#epic-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const name = event.currentTarget.elements.name.value.trim();
    if (!name) return;
    try {
      await apiRequest(
        `/projects/${state.project.id}/epics`,
        { method: 'POST', body: JSON.stringify({ name }) },
        state.token,
      );
      commit();
      notify(`${name} added. Put stories in it from their panel.`);
    } catch (error) {
      notify(error.message || 'Could not add that epic.');
    }
  });
  document.querySelectorAll('[data-delete-epic]').forEach((button) => {
    button.onclick = () => {
      const epic = state.epics.find((item) => item.id === button.dataset.deleteEpic);
      if (state.issueEpic === button.dataset.deleteEpic) state.issueEpic = 'all';
      deleteLater(
        button.dataset.deleteEpic,
        `/projects/${state.project.id}/epics/${button.dataset.deleteEpic}`,
        `${epic?.name || 'Epic'} deleted. Its stories stay, in no epic.`,
      );
    };
  });
  const moveIssue = async (issueId, columnId, { undoing = false } = {}) => {
    const issue = state.issues.find((item) => item.id === issueId);
    const column = boardColumns().find((item) => item.id === columnId);
    if (!issue || !column || columnOf(issue).id === column.id) return;
    const previous = [issue.status, issue.column];
    const from = columnOf(issue).id;
    // Optimistic: the card moves now, not after the round trip.
    [issue.status, issue.column] = [column.status, column.id];
    persist();
    render();
    try {
      await apiRequest(
        `/projects/${state.project.id}/issues/${issueId}`,
        { method: 'PATCH', body: JSON.stringify({ column: column.id }) },
        state.token,
      );
      commit();
      // Moving it back is the undo, and says nothing more of its own.
      if (!undoing)
        notify(`Moved to ${column.name}.`, () => moveIssue(issueId, from, { undoing: true }));
    } catch (error) {
      [issue.status, issue.column] = previous;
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
    const issue = allStories().find((i) => i.id === state.openIssue);
    setBlockers(state.openIssue, [...(issue?.blockedBy || []), event.target.value]);
  });
  document.querySelectorAll('[data-unblock]').forEach((button) => {
    button.onclick = () => {
      const issue = allStories().find((i) => i.id === state.openIssue);
      setBlockers(
        state.openIssue,
        (issue?.blockedBy || []).filter((id) => id !== button.dataset.unblock),
      );
    };
  });

  document.querySelectorAll('[data-open-issue]').forEach((button) => {
    button.addEventListener('click', () => {
      state.openIssue = button.dataset.openIssue;
      render();
    });
  });

  // The open story's discussion: read once when it opens, forgotten when it
  // closes, so opening it again shows what was said in the meantime.
  if (state.split && state.split.issueId !== state.openIssue) state.split = null;
  if (state.threadSummary && state.threadSummary.issueId !== state.openIssue) {
    state.threadSummary = null;
  }
  if (!state.openIssue) {
    state.comments = null;
    state.commentDraft = '';
    state.mention = null;
  } else if (state.comments?.issueId !== state.openIssue) {
    const issueId = state.openIssue;
    state.comments = { issueId, items: null };
    state.commentDraft = '';
    apiRequest(`/projects/${state.project.id}/issues/${issueId}/comments`, {}, state.token)
      .then((items) => items || [])
      .catch((error) => {
        notify(error.message || 'Could not read the discussion.');
        return [];
      })
      .then((items) => {
        if (state.comments?.issueId !== issueId) return; // Closed or moved on meanwhile.
        state.comments.items = items;
        render();
      });
  }
  // The card behind the panel keeps its count without a re-read, which would
  // repaint away a half-written comment.
  const countComments = (issueId, change) => {
    const card = state.issues.find((item) => item.id === issueId);
    if (card) card.commentCount = Math.max(0, (card.commentCount || 0) + change);
  };
  document.querySelector('#catch-up')?.addEventListener('click', async () => {
    const issueId = state.openIssue;
    state.threadSummary = { issueId, data: null, loading: true };
    render();
    try {
      const data = await apiRequest(
        `/projects/${state.project.id}/issues/${issueId}/comments/summary`,
        { method: 'POST' },
        state.token,
      );
      if (state.threadSummary?.issueId === issueId) {
        state.threadSummary = { issueId, data, loading: false };
      }
    } catch (error) {
      state.threadSummary = null;
      notify(error.message || 'Could not sum that up.');
    }
    render();
  });
  document.querySelector('#digest-done')?.addEventListener('click', () => {
    state.digest = null;
    render();
  });
  if (state.view === 'overview' && state.project?.id && !digested.has(state.project.id)) {
    digested.add(state.project.id);
    loadDigest(state.project.id);
  }
  document.querySelectorAll('[data-retro]').forEach((button) => {
    button.onclick = () => openRetro(button.dataset.retro);
  });
  document.querySelector('#retro-close')?.addEventListener('click', () => {
    state.retro = null;
    render();
  });
  document.querySelector('#retro-save')?.addEventListener('click', async (event) => {
    const { data, sprintId } = state.retro || {};
    const sprint = state.sprints.find((item) => item.id === sprintId);
    const kept = [...document.querySelectorAll('[data-retro-item]:checked')].map((box) => {
      const [name, index] = box.dataset.retroItem.split(':');
      // Named for the sprint, since a memory is read long after it.
      return {
        kind: box.dataset.kind,
        summary: `${sprint?.name || 'Sprint'}: ${data[name][Number(index)]}`.slice(0, 280),
      };
    });
    if (!kept.length) return notify('Tick at least one to keep.');
    event.currentTarget.disabled = true;
    try {
      await apiRequest(
        `/projects/${state.project.id}/memories`,
        { method: 'POST', body: JSON.stringify(kept) },
        state.token,
      );
      state.retro = null;
      commit();
      notify(`${kept.length} saved to team memory.`);
    } catch (error) {
      notify(error.message || 'Could not save those.');
      event.currentTarget.disabled = false;
    }
  });
  document.querySelector('#split-issue')?.addEventListener('click', async () => {
    const issueId = state.openIssue;
    state.split = { issueId, parts: [], note: '', loading: true };
    render();
    try {
      const split = await apiRequest(
        `/projects/${state.project.id}/issues/${issueId}/split`,
        { method: 'POST' },
        state.token,
      );
      if (state.split?.issueId === issueId) state.split = { issueId, ...split, loading: false };
    } catch (error) {
      if (state.split?.issueId === issueId) {
        state.split = { issueId, parts: [], note: error.message || 'That did not work.' };
      }
    }
    render();
  });
  document.querySelector('#split-cancel')?.addEventListener('click', () => {
    state.split = null;
    render();
  });
  document.querySelector('#split-apply')?.addEventListener('click', async (event) => {
    const split = state.split;
    const original = allStories().find((item) => item.id === split?.issueId);
    if (!split || !original) return;
    const keep = document.querySelector('#split-keep')?.checked;
    event.currentTarget.disabled = true;
    try {
      for (const part of split.parts) {
        await apiRequest(
          `/projects/${state.project.id}/issues`,
          {
            method: 'POST',
            body: JSON.stringify({
              sprint_id: original.sprintId || null,
              title: part.title,
              description: part.description,
              story_points: part.story_points,
              issue_type: original.type || 'story',
            }),
          },
          state.token,
        );
      }
      if (!keep) {
        await apiRequest(
          `/projects/${state.project.id}/issues/${original.id}`,
          { method: 'DELETE' },
          state.token,
        );
      }
      notify(
        `${split.parts.length} stories added${keep ? '; the original stays' : ' in place of the original'}.`,
      );
      state.split = null;
      state.openIssue = null;
      commit();
    } catch (error) {
      notify(error.message || 'Could not split that story.');
      event.currentTarget.disabled = false;
    }
  });
  const postComment = async () => {
    const text = state.commentDraft.trim();
    const issueId = state.openIssue;
    if (!text || !issueId) return;
    const button = document.querySelector('#post-comment');
    if (button) button.disabled = true;
    try {
      const comment = await apiRequest(
        `/projects/${state.project.id}/issues/${issueId}/comments`,
        { method: 'POST', body: JSON.stringify({ text }) },
        state.token,
      );
      if (state.comments?.issueId === issueId) {
        state.comments.items = [...(state.comments.items || []), comment];
      }
      countComments(issueId, 1);
      state.commentDraft = '';
      state.mention = null;
      render();
      document.querySelector('#comment-text')?.focus();
    } catch (error) {
      notify(error.message || 'That comment did not post.');
      if (button) button.disabled = false;
    }
  };
  // Suggest names while an @ is being typed. The list is part of the page, so
  // it repaints only when what it shows changes, not on every keystroke.
  const pick = (member) => {
    // Where the typed @query ends, as recorded when it was typed: the caret
    // read back from the box is lost whenever a repaint loses its focus.
    const end = state.mention.start + 1 + state.mention.query.length;
    const inserted = `@${member.name} `;
    state.commentDraft =
      state.commentDraft.slice(0, state.mention.start) + inserted + state.commentDraft.slice(end);
    const after = state.mention.start + inserted.length;
    state.mention = null;
    render();
    const fresh = document.querySelector('#comment-text');
    fresh.focus();
    fresh.setSelectionRange(after, after);
  };
  document.querySelector('#comment-text')?.addEventListener('input', (event) => {
    // Kept in state so a repaint while typing does not wipe what is half written.
    state.commentDraft = event.target.value;
    const typed = state.commentDraft.slice(0, event.target.selectionStart);
    const match = typed.match(/(^|\s)@([^\s@]*)$/);
    const next = match ? { start: typed.length - match[2].length - 1, query: match[2] } : null;
    const before = JSON.stringify(mentionPicks().map((member) => member.id));
    state.mention = next;
    state.mentionIndex = 0;
    if (JSON.stringify(mentionPicks().map((member) => member.id)) !== before) render();
  });
  document.querySelector('#comment-text')?.addEventListener('keydown', (event) => {
    const picks = mentionPicks();
    if (picks.length && ['ArrowDown', 'ArrowUp', 'Enter', 'Tab', 'Escape'].includes(event.key)) {
      if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
        // ⌘↵ still posts, list or not.
      } else {
        event.preventDefault();
        if (event.key === 'Escape') {
          state.mention = null;
          render();
        } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          const step = event.key === 'ArrowDown' ? 1 : -1;
          state.mentionIndex = (state.mentionIndex + step + picks.length) % picks.length;
          render();
        } else {
          pick(picks[state.mentionIndex] || picks[0]);
        }
        return;
      }
    }
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      postComment();
    }
  });
  document.querySelectorAll('[data-pick]').forEach((option) => {
    // mousedown, so the box keeps its focus and caret for the insertion.
    option.addEventListener('mousedown', (event) => {
      event.preventDefault();
      const member = state.members.find((item) => item.id === option.dataset.pick);
      if (member) pick(member);
    });
  });
  document.querySelector('#post-comment')?.addEventListener('click', postComment);
  document.querySelectorAll('[data-delete-comment]').forEach((button) => {
    button.onclick = async () => {
      const issueId = state.openIssue;
      try {
        await apiRequest(
          `/projects/${state.project.id}/issues/${issueId}/comments/${button.dataset.deleteComment}`,
          { method: 'DELETE' },
          state.token,
        );
        if (state.comments?.issueId === issueId) {
          state.comments.items = state.comments.items.filter(
            (comment) => comment.id !== button.dataset.deleteComment,
          );
        }
        countComments(issueId, -1);
        render();
      } catch (error) {
        notify(error.message || 'Could not delete that comment.');
      }
    };
  });

  const closeIssue = () => {
    state.openIssue = null;
    // Found stories are held only while one is open; the next search refetches.
    state.found = [];
    render();
  };
  // The checklist saves as each box is ticked, without the rest of the panel:
  // anything else being edited there stays as typed, waiting for Save.
  const saveChecklist = async (change) => {
    const issue = allStories().find((item) => item.id === state.openIssue);
    if (!issue) return;
    const previous = issue.checklist;
    issue.checklist = change(issue.checklist || []);
    render({ keepTyped: true });
    try {
      const saved = await apiRequest(
        `/projects/${state.project.id}/issues/${issue.id}`,
        { method: 'PATCH', body: JSON.stringify({ checklist: issue.checklist }) },
        state.token,
      );
      // Its version moved on; the panel's own Save must send the new one.
      issue.version = saved.version;
      issue.checklist = saved.checklist;
      persist();
    } catch (error) {
      issue.checklist = previous;
      render({ keepTyped: true });
      notify(error.message || 'Could not save the checklist.');
    }
  };
  document.querySelectorAll('[data-check-item]').forEach((box) => {
    box.onchange = () =>
      saveChecklist((items) =>
        items.map((item) =>
          item.id === box.dataset.checkItem ? { ...item, done: box.checked } : item,
        ),
      );
  });
  document.querySelectorAll('[data-check-remove]').forEach((button) => {
    button.onclick = () =>
      saveChecklist((items) => items.filter((item) => item.id !== button.dataset.checkRemove));
  });
  document.querySelector('[data-check-new]')?.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    const text = event.target.value.trim();
    if (!text) return;
    saveChecklist((items) => [...items, { text }]).then(() =>
      document.querySelector('[data-check-new]')?.focus(),
    );
  });
  document.querySelector('#edit-description')?.addEventListener('click', () => {
    state.editingDescription = state.openIssue;
    render();
    document.querySelector('#issue-description')?.focus();
  });
  // A pasted image is uploaded and written into the text where the cursor is.
  document
    .querySelectorAll('#issue-description, #comment-text')
    .forEach((field) => field.addEventListener('paste', pasteImage));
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
      // Both lists: the drawer opens backlog stories too, and reading only the
      // sprint's left a backlog edit with no version to send, so two people
      // editing one story silently overwrote each other instead of getting 409.
      const issue = allStories().find((item) => item.id === button.dataset.issue) || {};
      const edited = {
        title: document.querySelector('#issue-title').value.trim(),
        description: document.querySelector('#issue-description')?.value ?? issue.description ?? '',
        story_points: Number(document.querySelector('#issue-points').value) || 0,
        column: document.querySelector('#issue-state').value,
        assignee_id: document.querySelector('#issue-owner').value || null,
        priority: document.querySelector('#issue-priority')?.value || issue.priority || 'medium',
        epic_id: document.querySelector('#issue-epic-pick').value || null,
        // As the server keeps them: trimmed, lower-case, each once.
        labels: [
          ...new Set(
            document
              .querySelector('#issue-labels')
              .value.split(',')
              .map((label) => label.trim().toLowerCase())
              .filter(Boolean),
          ),
        ],
      };
      const before = {
        title: issue.title,
        description: issue.description || '',
        story_points: Number(issue.points) || 0,
        column: columnOf(issue).id,
        assignee_id: issue.assignee || null,
        priority: issue.priority || 'medium',
        epic_id: issue.epicId || null,
        labels: issue.labels || [],
      };
      const changes = Object.fromEntries(
        Object.entries(edited).filter(
          ([field, value]) => JSON.stringify(value) !== JSON.stringify(before[field]),
        ),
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
  // The timer: each change comes back from the server as the timer now stands.
  const timerAction = async (path, body) => {
    try {
      const timer = await apiRequest(
        `/projects/${state.project.id}/timer${path}`,
        { method: 'POST', body: body ? JSON.stringify(body) : undefined },
        state.token,
      );
      state.timer = { ...timer, readAt: Date.now() };
      render();
    } catch (error) {
      notify(error.message || 'The timer did not respond.');
    }
  };
  document
    .querySelector('#time-issue')
    ?.addEventListener('click', (event) =>
      timerAction('', { issue_id: event.currentTarget.dataset.issue }),
    );
  document
    .querySelector('#timer-start')
    ?.addEventListener('click', () =>
      timerAction('', { issue_id: document.querySelector('#timer-story').value }),
    );
  document
    .querySelector('#timer-toggle')
    ?.addEventListener('click', () => timerAction(state.timer?.running ? '/pause' : '/resume'));
  document.querySelector('#timer-stop')?.addEventListener('click', async () => {
    try {
      const stopped = await apiRequest(
        `/projects/${state.project.id}/timer/stop`,
        { method: 'POST' },
        state.token,
      );
      state.timer = null;
      notify(
        stopped.logged_hours
          ? `${stopped.logged_hours}h logged on ${stopped.label}.`
          : 'Under a minute, so nothing was logged.',
      );
      commit();
    } catch (error) {
      notify(error.message || 'Could not stop the timer.');
    }
  });
  // The calendar as a feed to subscribe to.
  const showFeed = async (reset = false) => {
    try {
      const { url } = await apiRequest(
        `/projects/${state.project.id}/calendar-feed${reset ? '/reset' : ''}`,
        { method: reset ? 'POST' : 'GET' },
        state.token,
      );
      state.feed = url;
      render();
      if (reset) notify('A new address. The old one no longer works.');
    } catch (error) {
      notify(error.message || 'Could not get the calendar address.');
    }
  };
  document
    .querySelectorAll('#calendar-subscribe, [data-feed-app]')
    .forEach((button) => (button.onclick = () => showFeed()));
  document.querySelectorAll('[data-calendar-view]').forEach(
    (button) =>
      (button.onclick = () => {
        state.calendarView = button.dataset.calendarView;
        render();
      }),
  );
  document.querySelector('#feed-reset')?.addEventListener('click', () => showFeed(true));
  document.querySelector('#feed-close')?.addEventListener('click', () => {
    state.feed = null;
    render();
  });
  document.querySelector('#feed-copy')?.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(state.feed);
      notify('Copied. Add it to your calendar “from URL”.');
    } catch {
      document.querySelector('#feed-url').select();
      notify('Press ⌘C to copy it.');
    }
  });
  document.querySelector('#side-logout')?.addEventListener('click', () => signOut());
  document.querySelector('#open-account')?.addEventListener('click', () => modal('account'));
  document.querySelector('#export-my-data')?.addEventListener('click', exportMyData);
  // What writes for this project, and your devices: read when a page shows them.
  if (['settings', 'memory'].includes(state.view) && state.ai === undefined && state.project?.id) {
    state.ai = null;
    apiRequest(`/projects/${state.project.id}/ai`, {}, state.token)
      .then((ai) => (state.ai = ai))
      .catch(() => (state.ai = undefined))
      .finally(repaintLater);
  }
  if (state.view === 'settings' && state.sessions === undefined) {
    state.sessions = null;
    apiRequest('/auth/me/sessions', {}, state.token)
      .then((sessions) => (state.sessions = sessions))
      .catch(() => (state.sessions = []))
      .finally(repaintLater);
  }
  const endSessions = async (ids) => {
    try {
      for (const id of ids)
        await apiRequest(`/auth/me/sessions/${id}`, { method: 'DELETE' }, state.token);
      state.sessions = state.sessions.filter((session) => !ids.includes(session.id));
      notify(
        ids.length === 1 ? 'That device is signed out.' : 'Your other devices are signed out.',
      );
    } catch (error) {
      notify(error.message || 'Could not sign that device out.');
    }
    render();
  };
  document
    .querySelectorAll('[data-end-session]')
    .forEach((button) => (button.onclick = () => endSessions([button.dataset.endSession])));
  document
    .querySelector('#end-other-sessions')
    ?.addEventListener('click', () =>
      endSessions(state.sessions.filter((session) => !session.current).map((s) => s.id)),
    );
  // A lead chooses whether the model writes for this project, or rules alone.
  document.querySelectorAll('[data-use-model]').forEach(
    (button) =>
      (button.onclick = async () => {
        try {
          state.project = await apiRequest(
            `/projects/${state.project.id}`,
            {
              method: 'PATCH',
              body: JSON.stringify({ use_model: button.dataset.useModel === 'true' }),
            },
            state.token,
          );
          state.ai = undefined;
          commit();
          notify(
            state.project.use_model
              ? 'The model writes for this project again.'
              : 'Rules only: nothing is sent to a model for this project.',
          );
        } catch (error) {
          notify(error.message || 'Could not change that.');
        }
      }),
  );
  document.querySelector('#open-delete-account')?.addEventListener('click', () => {
    modal('account');
    const zone = document.querySelector('.danger-zone');
    if (zone) zone.open = true;
    document.querySelector('#delete-password')?.focus();
  });
  document.querySelectorAll('[data-scroll]').forEach(
    (button) =>
      (button.onclick = () => {
        document
          .querySelectorAll('[data-scroll]')
          .forEach((other) => other.classList.toggle('active', other === button));
        document
          .getElementById(button.dataset.scroll)
          ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }),
  );
  document.querySelector('#app-card-close')?.addEventListener('click', () => {
    state.appCardClosed = true;
    persist();
    render();
  });
  document.querySelector('#get-app')?.addEventListener('click', async () => {
    if (state.installPrompt) {
      state.installPrompt.prompt();
      const { outcome } = await state.installPrompt.userChoice;
      state.installPrompt = null;
      if (outcome === 'accepted') notify('Installed. It opens in its own window from now on.');
      render();
    } else if (state.desktopDownload) {
      window.open(state.desktopDownload, '_blank', 'noopener');
    } else {
      notify(
        'In Chrome or Edge, use the install button in the address bar. In Safari, File → Add to Dock.',
      );
    }
  });
  document.querySelector('#write-update')?.addEventListener('click', async () => {
    state.update = { loading: true };
    render();
    try {
      const data = await apiRequest(
        `/projects/${state.project.id}/stakeholder-update`,
        { method: 'POST' },
        state.token,
      );
      if (state.update) state.update = { data };
    } catch (error) {
      state.update = null;
      notify(error.message || 'Could not write the update.');
    }
    render();
  });
  document.querySelector('#update-close')?.addEventListener('click', () => {
    state.update = null;
    render();
  });
  // Sent from the reader's own email, as edited here: the product sends nothing.
  const updateText = () => ({
    subject: document.querySelector('#update-subject').value,
    body: document.querySelector('#update-body').value,
  });
  document.querySelector('#update-email')?.addEventListener('click', () => {
    const { subject, body } = updateText();
    window.location.href = `mailto:?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  });
  document.querySelector('#update-copy')?.addEventListener('click', async () => {
    const { subject, body } = updateText();
    try {
      await navigator.clipboard.writeText(`${subject}\n\n${body}`);
      notify('Copied.');
    } catch {
      notify('Could not copy. Select the text and copy it instead.');
    }
  });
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
/**
 * End this session on the server -- or, with `everywhere`, every session the
 * account has -- and forget the cached workspace.
 */
const signOut = async ({ everywhere = false } = {}) => {
  // Revoke server-side first, while the token is still valid. If that fails
  // the local session still ends -- a signed-out user must not stay signed in
  // because the network did not cooperate.
  try {
    await apiRequest(
      `/auth/logout${everywhere ? '?everywhere=true' : ''}`,
      { method: 'POST' },
      state.token,
    );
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
  state.history = null;
  state.recentlyFinished = [];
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
  state.goals = [];
  state.savedReviews = [];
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
        start_date: localDay(start),
        end_date: localDay(end),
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
      start: localDay(start),
      end: localDay(end),
      commitment: 40,
      status: 'Current',
    });
  }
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
    const mode = form.dataset.mode;
    const button = form.querySelector('.auth-submit');
    const error = form.querySelector('#auth-error');
    error.classList.remove('ok');
    button.disabled = true;
    button.textContent = 'Connecting...';
    try {
      if (mode === 'forgot') {
        // Answers the same whether or not the address has an account, so this
        // cannot be used to find out who does.
        const sent = await authRequest('forgot-password', { email: data.email });
        error.classList.add('ok');
        error.textContent = sent.status;
        button.disabled = false;
        button.innerHTML = `${authSubmitLabel(mode)}`;
        return;
      }
      const body =
        mode === '2fa'
          ? await authRequest('2fa/verify', { challenge: state.twoFactor, code: data.code })
          : mode === 'reset'
            ? await authRequest('reset-password', {
                token: state.resetToken,
                password: data.password,
              })
            : await authRequest(mode === 'signup' ? 'signup' : 'login', data);
      if (mode === 'reset') {
        state.resetToken = '';
        window.history.replaceState({}, '', '/');
        notify('Password changed. Every other device has been signed out.');
      }
      // The password was right; the code from the authenticator app is next.
      if (body.two_factor) return askForCode(body.challenge);
      state.twoFactor = '';
      await signedIn(body.user, body.access_token);
    } catch (requestError) {
      error.textContent = requestError.message;
      button.disabled = false;
      button.innerHTML = `${authSubmitLabel(mode)}`;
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
/**
 * What others did since this device last opened the project. The time of the
 * visit before is kept per device and per project; this visit becomes the
 * next one's "last time", so a reload shows what the first view showed.
 */
const digested = new Set();
const loadDigest = async (projectId) => {
  const key = `aas_seen_${projectId}`;
  let since = null;
  try {
    since = localStorage.getItem(key);
    localStorage.setItem(key, new Date().toISOString());
  } catch {
    return; // No storage, no memory of a last visit: nothing to compare with.
  }
  if (!since) return;
  try {
    const digest = await apiRequest(
      `/projects/${projectId}/digest?since=${encodeURIComponent(since)}`,
      {},
      state.token,
    );
    if (state.project?.id !== projectId) return;
    state.digest = { ...digest, projectId };
    render();
  } catch {
    /* Only ever a convenience: the activity feed below has the same news. */
  }
};
/** Draft a sprint's retrospective, on the sprints page. */
const openRetro = async (sprintId) => {
  state.retro = { sprintId, data: null, loading: true };
  state.view = 'sprints';
  render();
  try {
    const data = await apiRequest(
      `/projects/${state.project.id}/sprints/${sprintId}/retro`,
      { method: 'POST' },
      state.token,
    );
    if (state.retro?.sprintId === sprintId) state.retro = { sprintId, data, loading: false };
  } catch (error) {
    state.retro = null;
    notify(error.message || 'Could not draft the retrospective.');
  }
  render();
};
/**
 * Ask the assistant. The conversation lives for this session only: it is a
 * scratch space, and what is worth keeping is applied or saved elsewhere.
 */
const askAssistant = async (question) => {
  const text = (question || '').trim();
  if (!text || state.asking || !state.project?.id) return;
  const history = state.askThread
    .slice(-6)
    .map((turn) => ({ role: turn.role, content: turn.content.slice(0, 2000) }));
  state.askThread = [...state.askThread, { role: 'user', content: text }];
  state.askDraft = '';
  state.askOpen = true;
  state.asking = true;
  render();
  // The answer is shown as it is written. Its text is put straight into its
  // paragraph rather than repainting the page for every few words.
  const turn = { role: 'assistant', content: '', streaming: true };
  state.askThread = [...state.askThread, turn];
  render();
  try {
    let response;
    try {
      response = await fetch(`/projects/${state.project.id}/assistant/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${state.token}` },
        body: JSON.stringify({ question: text, history }),
      });
    } catch {
      throw new Error('Could not reach the server. Check your connection and try again.');
    }
    if (!response.ok || !response.body) {
      const body = await response.json().catch(() => null);
      throw new Error(body?.detail || 'That did not work.');
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let reply = null;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const events = buffer.split('\n\n');
      buffer = events.pop();
      for (const event of events) {
        if (!event.startsWith('data: ')) continue;
        const data = JSON.parse(event.slice(6));
        if (data.done) reply = data.done;
        else if (data.text) {
          turn.content += data.text;
          const live = document.querySelector('#ask-live');
          if (live) live.textContent = turn.content;
          else render();
          const thread = document.querySelector('#ask-thread');
          if (thread) thread.scrollTop = thread.scrollHeight;
        }
      }
    }
    if (!reply) throw new Error('The answer was cut off. Ask again?');
    // The checked answer replaces what was shown: it is what counts.
    Object.assign(turn, {
      content: reply.answer,
      sources: reply.sources,
      actions: reply.actions,
      generated_by: reply.generated_by,
      streaming: false,
    });
  } catch (error) {
    Object.assign(turn, {
      content: error.message || 'That did not work.',
      generated_by: 'rules',
      streaming: false,
    });
  } finally {
    state.asking = false;
    render();
    document.querySelector('#ask-text')?.focus();
  }
};
/** Make a change the assistant proposed, through the ordinary endpoints. */
const applyProposal = async (turn, at) => {
  const action = state.askThread[turn]?.actions?.[at];
  if (!action || action.applied) return;
  try {
    if (action.kind === 'reassign') {
      await apiRequest(
        `/projects/${state.project.id}/issues/${action.issue_id}`,
        { method: 'PATCH', body: JSON.stringify({ assignee_id: action.assignee_id }) },
        state.token,
      );
    } else {
      await apiRequest(
        `/projects/${state.project.id}/issues`,
        {
          method: 'POST',
          body: JSON.stringify({
            title: action.title,
            description: action.description || '',
            story_points: action.story_points || 0,
          }),
        },
        state.token,
      );
    }
    action.applied = true;
    notify('Applied.');
    commit();
  } catch (error) {
    notify(error.message || 'Could not apply that.');
  }
};
/**
 * Hear when the open project changes -- a teammate moving a card, adding a
 * story, commenting -- and re-read it. One connection per project, read with
 * fetch so the token stays in a header; the server closes each after half a
 * minute and it is opened again at once.
 */
let listening = '';
let rereading;
const listenForChanges = () => {
  const projectId = state.project?.id;
  if (!projectId || !state.token || listening === projectId) return;
  listening = projectId;
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const changed = () => {
    // A burst of changes is one re-read.
    clearTimeout(rereading);
    rereading = setTimeout(() => {
      syncProjectFromApi();
      setTimeout(checkNews, 300);
    }, 400);
  };
  (async () => {
    while (listening === projectId && state.token && state.project?.id === projectId) {
      try {
        const response = await fetch(`/projects/${projectId}/events`, {
          headers: { Authorization: `Bearer ${state.token}` },
        });
        if (!response.ok || !response.body) {
          await pause(15_000);
          continue;
        }
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        document.body.classList.add('live');
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          if (decoder.decode(value, { stream: true }).includes('data: changed')) changed();
        }
        document.body.classList.remove('live');
      } catch {
        document.body.classList.remove('live');
        await pause(5_000); // Offline or restarting: try again shortly.
      }
    }
    if (listening === projectId) listening = '';
  })();
};
/** Mark some notifications read -- or, with none named, all of them. */
const readNews = async (ids) => {
  try {
    state.inbox = await apiRequest(
      '/auth/me/notifications/read',
      { method: 'POST', body: JSON.stringify(ids ? { ids } : {}) },
      state.token,
    );
    persist();
    render();
  } catch (error) {
    notify(error.message || 'Could not update your notifications.');
  }
};
/** Check the bell, and show anything new as a system notification if asked to. */
const checkNews = async () => {
  const fresh = await syncInbox();
  if (!state.nativeNews) return;
  for (const note of fresh.slice(0, 3)) {
    showNative(note.title, note.excerpt, () => {
      readNews([note.id]);
      openStory(note.issue_id);
    });
  }
};
/** The second step of signing in: the code from the authenticator app. */
const askForCode = (challenge) => {
  state.twoFactor = challenge;
  document.body.innerHTML = authTemplate('2fa');
  bind();
  document.querySelector('#auth-form input[name="code"]')?.focus();
};
/** Signed in, by password or by a provider: take them to what they came for. */
const signedIn = async (user, token) => {
  state.user = user;
  state.token = token;
  persist();
  // Signed in to follow /standup's link: finish what it was for.
  linkSlack();
  // Ask the server which projects this account has. This browser may never
  // have seen them -- a new device, or straight after signing out -- and
  // "none here" was sending returning users to create a project they had.
  await syncProjectsFromApi();
  // Repaint before anything opens over it: the form stayed underneath,
  // frozen on "Connecting...", and a reset form resubmitted would send a
  // token that has just been spent.
  render();
  // Someone who arrived on an invitation link came to join a project, not
  // to create one. Show them the invitation rather than the setup modal.
  if (state.inviteId) return;
  checkNews();
  // Signed in to follow a link to a story: go to it.
  if (openLinkedStory()) return;
  if (!state.project) modal('project');
  else commit();
};
/**
 * Back from Google or GitHub, with a session in the address's fragment -- or a
 * reason it did not work. Taken out of the address at once either way.
 */
const finishProviderSignIn = async () => {
  const back = new URLSearchParams(location.hash.slice(1));
  if (!back.has('oauth') && !back.has('oauth-error') && !back.has('oauth-2fa')) return;
  window.history.replaceState({}, '', `${location.pathname}${location.search}`);
  if (back.has('oauth-error')) return notify(back.get('oauth-error'));
  if (back.has('oauth-2fa')) return askForCode(back.get('oauth-2fa'));
  const token = back.get('oauth');
  try {
    await signedIn(await apiRequest('/auth/me', {}, token), token);
  } catch (error) {
    notify(error.message || 'Could not finish signing in.');
  }
};
/** Which providers this server offers on its sign-in page. */
const loadProviders = async () => {
  try {
    const offered = await apiRequest('/auth/providers');
    state.providers = offered.providers || [];
    state.desktopDownload = offered.desktop_download_url || '';
    if (!state.user) render();
  } catch {
    /* Password sign-in still works. */
  }
};
/** Arrived from /standup's link: join that Slack account to this one. */
const linkSlack = async () => {
  const token = state.slackLink;
  if (!token || !state.token) return;
  state.slackLink = '';
  window.history.replaceState({}, '', '/');
  try {
    const { project } = await apiRequest(
      '/slack/link',
      { method: 'POST', body: JSON.stringify({ token }) },
      state.token,
    );
    notify(`Slack is linked for ${project}. Use /standup again.`);
  } catch (error) {
    notify(error.message || 'That link did not work.');
  }
};
/** Arrived from the link that confirms an address: confirm it, then carry on. */
const confirmEmail = async () => {
  const token = state.verifyToken;
  state.verifyToken = '';
  window.history.replaceState({}, '', '/');
  try {
    const confirmed = await authRequest('verify-email', { token });
    if (state.user?.id === confirmed.id) {
      state.user = { ...state.user, email_verified: true, confirmation_pending: false };
      persist();
    }
    notify(`${confirmed.email} is confirmed.`);
  } catch (error) {
    notify(error.message || 'That link did not work.');
  }
  render();
};
// The timer's clock counts on its own: only its digits change, once a second.
// The 1-on-1's session clock, kept in this browser: a stopwatch for the meeting.
setInterval(() => {
  const clock = document.querySelector('#session-clock');
  if (clock && state.sessionClock?.startedAt) clock.textContent = sessionTime();
}, 1000);
setInterval(() => {
  const face = document.querySelector('#timer-clock');
  if (face && state.timer?.running) {
    const seconds = timerSeconds();
    face.textContent = [Math.floor(seconds / 3600), Math.floor((seconds % 3600) / 60), seconds % 60]
      .map((part) => String(part).padStart(2, '0'))
      .join(':');
  }
}, 1000);
// The browser's own offer to install the app, kept for the sidebar's button.
window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  state.installPrompt = event;
  if (state.user) render();
});
render();
finishProviderSignIn();
linkSlack();
loadProviders();
if (state.verifyToken) confirmEmail();
openLinkedStory();
checkNews();
// A minute is soon enough to hear about a mention, and cheap: one small read.
setInterval(checkNews, 60_000);
syncProjectsFromApi();
syncProjectFromApi();
