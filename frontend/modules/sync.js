import {
  PEOPLE_PAGE,
  activeSprint,
  clearSession,
  colors,
  isLead,
  persist,
  projectDay,
  resetWorkspace,
  sprintStatus,
  state,
} from './state.js';
import { localDay } from './format.js';
import { requestJson, REQUEST_TIMEOUT_MS, SYNC_TIMEOUT_MS } from './request.js';

// Hydration from the API. Announces itself with an event rather than calling
// render directly, which would make state, views and the shell circular.
export const SYNCED = 'aas:synced';
const announce = () => document.dispatchEvent(new CustomEvent(SYNCED));

export const toIssue = (issue) => ({
  id: issue.id,
  sprintId: issue.sprint_id,
  title: issue.title,
  description: issue.description,
  type: issue.issue_type,
  priority: issue.priority || 'medium',
  points: issue.story_points,
  status: issue.status,
  assignee: issue.assignee_id,
  blockedBy: issue.blocked_by || [],
  version: issue.version,
  completedOn: issue.completed_on,
  number: issue.number,
  commentCount: issue.comment_count || 0,
  // Why it is running long, when it is. Worked out on the server from the
  // team's own pace.
  risk: issue.risk || null,
  deliveryRiskReason: issue.delivery_risk_reason || '',
  epicId: issue.epic_id || null,
  labels: issue.labels || [],
  // Where it sits in the backlog: its rank once dragged there, else its number.
  order: issue.rank ?? issue.number ?? 0,
  column: issue.column || null,
  checklist: issue.checklist || [],
  pullRequests: issue.pull_requests || [],
  splitInto: issue.split_into || [],
  splitFrom: issue.split_from || null,
});

/**
 * Reads the workspace: one sprint's worth of it, in two round trips.
 *
 * It used to read every story the project ever had, one request after another
 * -- fifteen of them, 422 KB for a year of work -- after every card drag and
 * every saved line of journal. Now everything that does not depend on which
 * sprint is running goes out at once, then the running sprint's four reads go
 * out at once. History arrives as the server's per-sprint sums, and the
 * backlog a page at a time.
 */
// The newest narrative read: an older one answering late must not replace it.
let narrativeRead = 0;
const readNarrative = async (get, path, stillHere) => {
  const mine = (narrativeRead += 1);
  state.narrativeLoading = true;
  state.narrativeError = '';
  announce();
  try {
    const narrative = await get(`${path}/narrative`).catch(() => undefined);
    if (mine !== narrativeRead || !stillHere()) return;
    if (narrative === undefined) {
      state.narrativeError =
        'Could not refresh the sprint brief. Retry when the connection is available.';
      return;
    }
    state.narrative = narrative;
    state.narrativeError = '';
    state.narrativeLoaded = true;
    persist();
  } finally {
    if (mine === narrativeRead && stillHere()) {
      state.narrativeLoading = false;
      announce();
    }
  }
};

let syncInFlight = false;
let projectListRead = 0;
// Asked for again while one was out -- a teammate's change arriving mid-read.
// Dropped, that change would sit unseen until the next one.
let wanted = false;
const workspaceSyncAnnouncement = (message, busy) => {
  const status = document.querySelector('#workspace-sync-status');
  if (status) status.textContent = message;
  document.querySelector('#workspace-content')?.setAttribute('aria-busy', String(busy));
};

export const syncProjectFromApi = async () => {
  if (syncInFlight) {
    wanted = true;
    return;
  }
  if (!state.token || !state.project?.id) return;
  const initialRead = !state.hydrated;
  syncInFlight = true;
  state.backlogLoading = true;
  state.backlogError = '';
  // A class rather than state plus a re-render: the bar is pure decoration and
  // must not cost a full repaint at the start and end of every sync.
  document.body.classList.add('syncing');
  workspaceSyncAnnouncement(
    initialRead ? 'Loading workspace data…' : 'Refreshing workspace data…',
    true,
  );
  const projectId = state.project.id;
  const token = state.token;
  const epoch = state.workspaceEpoch;
  const timerEpoch = state.timerEpoch;
  const timerReadBlocked = state.timerBusy;
  const base = `/projects/${projectId}`;
  const headers = { Authorization: `Bearer ${state.token}` };
  // Switched to another project while this was out -- from the picker, or by
  // following a link into another project. Its answers belong to the old one,
  // and applying them put one team's board under another team's name.
  let moved = false;
  const stillHere = () => {
    moved =
      moved ||
      state.project?.id !== projectId ||
      state.token !== token ||
      state.workspaceEpoch !== epoch;
    return !moved;
  };
  const failures = [];
  const peoplePages = Object.fromEntries(
    Object.entries(state.peopleFeeds).map(([key, feed]) => [key, feed.page]),
  );
  if (state.project.access_policy === 2)
    for (const feed of Object.values(state.peopleFeeds)) {
      feed.loading = true;
      feed.error = '';
    }
  const request = async (path, paged = false, timeoutMs = SYNC_TIMEOUT_MS) => {
    try {
      const {
        response,
        body: rows,
        unreadable,
      } = await requestJson(`${base}${path}`, {
        headers,
        timeoutMs,
      });
      if (!response.ok || unreadable) {
        failures.push({ path, status: response.status });
        return undefined;
      }
      if (!paged) return rows;
      const total = Number(response.headers?.get?.('X-Total-Count'));
      return { rows, total: Number.isFinite(total) && total > 0 ? total : rows.length };
    } catch {
      failures.push({ path, status: 0 });
      return undefined;
    }
  };
  const get = (path) => request(path);
  const page = async (path) => {
    return request(path, true);
  };
  const getAll = async (path) => {
    const first = await page(path);
    if (first === undefined) return undefined;
    const rows = [...(first.rows || [])];
    const pageSize = Math.max(rows.length, 100);
    const total = Math.max(first.total || 0, rows.length);
    for (let offset = rows.length; offset < total; offset += pageSize) {
      const next = await page(
        `${path}${path.includes('?') ? '&' : '?'}limit=${pageSize}&offset=${offset}`,
      );
      if (next === undefined) return undefined;
      rows.push(...(next.rows || []));
    }
    return rows;
  };
  const lostAccess = () => {
    if (failures.some((failure) => failure.status === 401)) {
      clearSession('Your session has expired. Sign in to continue.');
      announce();
      return true;
    }
    if (
      failures.some(
        ({ path, status }) =>
          ['/members', '/sprints'].includes(path) && [403, 404].includes(status),
      )
    ) {
      resetWorkspace();
      state.project = null;
      state.syncError = 'This project is no longer available. Choose another project to continue.';
      persist();
      announce();
      syncProjectsFromApi();
      return true;
    }
    return false;
  };
  // A week back: journal suggestions cover what you finished lately, which on
  // the first days of a sprint was finished in the one before it.
  const [year, month, day] = projectDay().split('-').map(Number);
  const weekAgo = localDay(new Date(year, month - 1, day - 7));
  const backlogParams = new URLSearchParams({ limit: state.backlogLimit });
  if (state.issueEpic === 'none') backlogParams.set('without_epic', 'true');
  else if (state.issueEpic !== 'all') backlogParams.set('epic_id', state.issueEpic);
  if (state.issueLabel !== 'all') backlogParams.set('label', state.issueLabel);
  try {
    const [
      members,
      integrations,
      invites,
      activities,
      memories,
      journal,
      sprints,
      holidays,
      forecast,
      backlog,
      history,
      finished,
      epics,
      timer,
      triage,
      oneOnOnes,
      access,
      leaveRequests,
      recognitions,
      completionGaps,
    ] = await Promise.all([
      getAll('/members'),
      // Every teammate can see connection status; only leads can configure it.
      get('/integrations'),
      // Leads only, and from the server: kept in this browser alone, the count
      // never fell when someone accepted, and a lead on another machine saw none.
      isLead() ? getAll('/invitations') : null,
      // The server's record, so every teammate sees the same feed.
      get('/activity'),
      get('/memories'),
      get('/work-entries'),
      getAll('/sprints'),
      get('/holidays'),
      get('/forecast'),
      page(`/backlog?${backlogParams}`),
      get('/history'),
      state.user?.id
        ? get(`/issues?assignee_id=${state.user.id}&completed_since=${weekAgo}`)
        : null,
      get('/epics'),
      get('/timer'),
      get('/triage'),
      get('/one-on-ones'),
      state.project?.access_policy === 2 ? get('/access') : null,
      state.project?.access_policy === 2
        ? page(
            `/leave-requests?limit=${PEOPLE_PAGE}&offset=${peoplePages.leaveRequests * PEOPLE_PAGE}`,
          )
        : null,
      state.project?.access_policy === 2
        ? page(
            `/recognitions?limit=${PEOPLE_PAGE}&offset=${peoplePages.recognitions * PEOPLE_PAGE}`,
          )
        : null,
      isLead() ? get('/completion-gaps') : null,
    ]);
    if (!stillHere()) return;
    if (lostAccess()) return;
    if (access !== undefined) state.access = access;
    for (const [key, result] of Object.entries({ leaveRequests, recognitions })) {
      const feed = state.peopleFeeds[key];
      if (feed.page !== peoplePages[key]) continue;
      feed.loading = false;
      if (result === undefined) {
        const endpoint = key === 'leaveRequests' ? '/leave-requests' : '/recognitions';
        const denied = failures.some(
          ({ path, status }) => path.startsWith(endpoint) && [403, 404].includes(status),
        );
        if (denied) {
          state[key] = [];
          feed.total = 0;
          feed.loaded = false;
        }
        feed.error = denied
          ? 'These records are no longer available to you. Refresh to check your access.'
          : 'Could not refresh this page. Retry to check the latest records.';
      } else {
        state[key] = result?.rows || [];
        feed.total = result?.total || 0;
        feed.loaded = true;
        feed.error = '';
        const lastPage = Math.max(0, Math.ceil(feed.total / PEOPLE_PAGE) - 1);
        if (feed.page > lastPage) {
          feed.page = lastPage;
          feed.loaded = false;
          feed.loading = true;
          wanted = true;
        }
      }
    }
    if (completionGaps !== undefined) state.completionGaps = completionGaps || [];
    if (members) {
      state.members = members.map((member, index) => ({
        id: member.id,
        name: member.name,
        role:
          state.project?.access_policy === 2
            ? [
                member.id === state.project.owner_id || state.project.lead_ids?.includes(member.id)
                  ? 'Team lead'
                  : '',
                state.project.manager_ids?.includes(member.id) ? 'Manager' : '',
              ]
                .filter(Boolean)
                .join(' · ') || 'Member'
            : member.id === state.project?.owner_id
              ? 'Owner'
              : state.project?.lead_ids?.includes(member.id)
                ? 'Lead'
                : 'Member',
        skills: member.skills || '',
        title: member.title || '',
        avatar: member.avatar || '',
        githubLogin: member.github_login || '',
        capacityPerDay: member.capacity_hours_per_day,
        focus: member.skills || 'No skills set',
        color: colors[index % colors.length],
      }));
    }
    if (integrations !== undefined) state.integrations = integrations;
    if (invites !== undefined) state.invites = invites || [];
    state.activities = activities || state.activities;
    state.memories = memories || state.memories;
    state.epics = (epics || state.epics).filter((epic) => !state.pendingDeletes.has(epic.id));
    if (backlog !== undefined && backlog !== null) {
      state.backlog = backlog.rows
        .map(toIssue)
        .filter((issue) => !state.pendingDeletes.has(issue.id));
      state.backlogTotal = backlog.total;
      state.backlogLoaded = true;
      state.backlogError = '';
    }
    if (triage !== undefined) state.triage = triage || [];
    if (oneOnOnes !== undefined) state.oneOnOnes = oneOnOnes || [];
    // When it was read, so the clock can count on from there without asking again.
    if (timer !== undefined && !timerReadBlocked && timerEpoch === state.timerEpoch)
      state.timer = timer ? { ...timer, readAt: Date.now() } : null;
    state.journal = journal || state.journal;
    if (sprints) {
      state.sprints = sprints.map((sprint) => ({
        ...sprint,
        start: sprint.start_date,
        end: sprint.end_date,
        commitment: sprint.committed_story_points,
        // Derived from the dates. Stamping every sprint 'Current' made
        // activeSprint() pick whichever was created first.
        status: sprintStatus(sprint.start_date, sprint.end_date, sprint.closed_at),
      }));
      if (holidays !== undefined) state.holidays = holidays || [];
      if (forecast !== undefined) state.forecast = forecast;
      if (history !== undefined) state.history = history;
      if (finished !== undefined) state.recentlyFinished = (finished || []).map(toIssue);
      if (state.sprints.length) {
        const current = activeSprint();
        const path = `/sprints/${current.id}`;
        const standupDay = state.standupDay;
        // What is on screen stays until its replacement arrives: blanked first,
        // any repaint meanwhile drew an empty board and a dashboard of zeros.
        // The written summary is read on its own, after: a model can take
        // seconds to write it, and the figures should not wait for the prose.
        const [issues, summary, standup] = await Promise.all([
          get(`${path}/issues`),
          get(`${path}/summary`),
          get(`${path}/standup${state.standupDay ? `?day=${state.standupDay}` : ''}`),
        ]);
        if (!stillHere()) return;
        if (lostAccess()) return;
        if (issues !== undefined) {
          state.issues = (issues || [])
            .map(toIssue)
            .filter((issue) => !state.pendingDeletes.has(issue.id));
          state.hydrated = true;
        }
        if (summary !== undefined) state.summary = summary;
        if (standup !== undefined && standupDay === state.standupDay) state.standup = standup;
        // Read again when the standup is next shown: it may have changed.
        state.slackPreview = undefined;
        // The brief waits on a model, which takes longer than a plain read:
        // at the 15-second sync deadline it was cut off every time.
        readNarrative((brief) => request(brief, false, REQUEST_TIMEOUT_MS), path, stillHere);
      } else {
        state.issues = [];
        state.summary = null;
        state.narrative = null;
        state.narrativeLoaded = true;
        state.standup = null;
        state.hydrated = true;
      }
    }
    if (backlog === undefined && failures.some((failure) => failure.path.startsWith('/backlog')))
      state.backlogError = 'Could not refresh backlog stories. Retry to check the latest list.';
    state.syncError = failures.length
      ? 'Some workspace data could not be refreshed. Your last loaded work is still here.'
      : '';
    state.backlogLoading = false;
    if (!failures.length) state.lastSyncedAt = Date.now();
    persist();
    announce();
  } catch {
    if (stillHere()) {
      for (const feed of Object.values(state.peopleFeeds)) {
        feed.loading = false;
        feed.error = 'Could not refresh this page. Check your connection and retry.';
      }
      state.syncError = 'Could not refresh this workspace. Check your connection and try again.';
      state.backlogError = 'Could not refresh backlog stories. Retry to check the latest list.';
      state.backlogLoading = false;
      announce();
    }
  } finally {
    syncInFlight = false;
    workspaceSyncAnnouncement(
      initialRead && !state.syncError && state.hydrated ? 'Workspace data loaded.' : '',
      false,
    );
    document.body.classList.remove('syncing');
    // Read the project that is open now instead, or again if asked meanwhile.
    if (moved || wanted) {
      wanted = false;
      syncProjectFromApi();
    }
  }
};
/**
 * Read the bell. Returns the notifications that are new since the last read,
 * so the shell can show them as system notifications -- none on the first
 * read of a page, which would replay everything already there.
 */
let known = null;
let knownToken = '';
let inboxRead = null;
export const syncInbox = () => {
  if (!state.token || !state.user) return Promise.resolve([]);
  const token = state.token;
  if (state.inboxOpen) {
    state.inboxLoading = true;
    state.inboxError = '';
    announce();
  }
  if (inboxRead?.token === token) return inboxRead.promise;
  if (knownToken !== token) {
    known = null;
    knownToken = token;
  }
  const promise = (async () => {
    try {
      const {
        response,
        body: inbox,
        unreadable,
      } = await requestJson('/auth/me/notifications', {
        headers: { Authorization: `Bearer ${token}` },
        timeoutMs: SYNC_TIMEOUT_MS,
      });
      if (state.token !== token) return [];
      if (response.status === 401) {
        clearSession('Your session has expired. Sign in to continue.');
        announce();
        return [];
      }
      if (!response.ok || unreadable || !Array.isArray(inbox?.items)) throw new Error();
      const fresh = known ? inbox.items.filter((note) => !note.read && !known.has(note.id)) : [];
      known = new Set(inbox.items.map((note) => note.id));
      const changed =
        inbox.unread !== state.inbox.unread || inbox.items[0]?.id !== state.inbox.items[0]?.id;
      state.inbox = inbox;
      state.inboxLoading = false;
      state.inboxError = '';
      if (changed) persist();
      if (changed || state.inboxOpen) announce();
      return fresh;
    } catch {
      if (state.token === token) {
        state.inboxLoading = false;
        state.inboxError = 'Could not load notifications. Check your connection and try again.';
        if (state.inboxOpen) announce();
      }
      return [];
    }
  })().finally(() => {
    if (inboxRead?.promise === promise) inboxRead = null;
  });
  inboxRead = { token, promise };
  return promise;
};
export const syncProjectsFromApi = async () => {
  if (!state.token || !state.user) return;
  const token = state.token;
  const mine = ++projectListRead;
  state.projectsLoading = true;
  state.projectsError = '';
  announce();
  try {
    const {
      response,
      body: projects,
      unreadable,
    } = await requestJson('/projects', {
      headers: { Authorization: `Bearer ${state.token}` },
      timeoutMs: SYNC_TIMEOUT_MS,
    });
    if (state.token !== token) return;
    if (response.status === 401) {
      clearSession('Your session has expired. Sign in to continue.');
      announce();
      return;
    }
    if (state.token !== token || mine !== projectListRead) return;
    if (!response.ok || unreadable || !Array.isArray(projects)) {
      state.projectsError =
        'Could not refresh your workspace list. Check your connection and retry.';
      return;
    }
    const allProjects = [...projects];
    const total = Number(response.headers?.get?.('X-Total-Count'));
    if (Number.isFinite(total) && total > allProjects.length) {
      for (let offset = allProjects.length; offset < total; offset += 100) {
        const next = await requestJson(`/projects?limit=100&offset=${offset}`, {
          headers: { Authorization: `Bearer ${token}` },
          timeoutMs: SYNC_TIMEOUT_MS,
        });
        if (state.token !== token) return;
        if (!next.response.ok || next.unreadable || !Array.isArray(next.body)) {
          state.projectsError =
            'Could not refresh your complete workspace list. Check your connection and retry.';
          return;
        }
        allProjects.push(...next.body);
      }
    }
    const previouslyListed = state.projects.some((project) => project.id === state.project?.id);
    state.projects = allProjects;
    state.projectsLoaded = true;
    // An unconfirmed account is re-read each time: the address may have been
    // confirmed on another device, or SMTP may have been set up since, which
    // is when a confirmation first becomes something to ask for.
    if (state.user?.email_verified === false) {
      const me = await requestJson('/auth/me', {
        headers: { Authorization: `Bearer ${state.token}` },
        timeoutMs: SYNC_TIMEOUT_MS,
      });
      const account = me.response.ok && !me.unreadable ? me.body : null;
      if (state.token !== token) return;
      // Checked after the wait: a confirmation made on this page meanwhile wins.
      if (typeof account?.email_verified === 'boolean' && state.user?.email_verified === false) {
        state.user = {
          ...state.user,
          email_verified: account.email_verified,
          confirmation_pending: account.confirmation_pending,
        };
      }
    }
    // The open project is replaced by the server's copy too. Keeping the one
    // from when it was opened meant a new role, owner or timezone set by
    // someone else never showed until the project was switched.
    const fresh = allProjects.find((project) => project.id === state.project?.id);
    if (fresh) state.project = fresh;
    else {
      // A saved selection can predate loading the project list. Its scoped
      // reads verify access; a project disappearing from a known list revokes it here.
      const changed = previouslyListed || allProjects.length > 0;
      if (changed) {
        const companyView = [
          'company',
          'operations',
          'organization',
          'actions',
          'impact',
          'personal',
        ].includes(state.view)
          ? state.view
          : null;
        resetWorkspace();
        // These pages are account/organization scoped, not project scoped.
        // Project discovery or revocation must not interrupt a company invitation.
        if (companyView) state.view = companyView;
        state.project = projects[0] || null;
        announce();
        syncProjectFromApi();
      }
    }
    persist();
    if (fresh) announce();
  } catch {
    if (state.token === token && mine === projectListRead)
      state.projectsError =
        'Could not refresh your workspace list. Check your connection and retry.';
  } finally {
    if (state.token === token && mine === projectListRead) {
      state.projectsLoading = false;
      announce();
    }
  }
};
