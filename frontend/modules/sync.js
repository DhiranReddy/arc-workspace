import { activeSprint, colors, isLead, persist, sprintStatus, state } from './state.js';
import { localDay } from './format.js';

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
  epicId: issue.epic_id || null,
  labels: issue.labels || [],
  // Where it sits in the backlog: its rank once dragged there, else its number.
  order: issue.rank ?? issue.number ?? 0,
  column: issue.column || null,
  checklist: issue.checklist || [],
  pullRequests: issue.pull_requests || [],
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
  const narrative = await get(`${path}/narrative`).catch(() => null);
  if (mine !== narrativeRead || !stillHere()) return;
  state.narrative = narrative;
  persist();
  announce();
};

let syncInFlight = false;
// Asked for again while one was out -- a teammate's change arriving mid-read.
// Dropped, that change would sit unseen until the next one.
let wanted = false;
export const syncProjectFromApi = async () => {
  if (syncInFlight) {
    wanted = true;
    return;
  }
  if (!state.token || !state.project?.id) return;
  syncInFlight = true;
  // A class rather than state plus a re-render: the bar is pure decoration and
  // must not cost a full repaint at the start and end of every sync.
  document.body.classList.add('syncing');
  const projectId = state.project.id;
  const base = `/projects/${projectId}`;
  const headers = { Authorization: `Bearer ${state.token}` };
  // Switched to another project while this was out -- from the picker, or by
  // following a link into another project. Its answers belong to the old one,
  // and applying them put one team's board under another team's name.
  let moved = false;
  const stillHere = () => {
    moved = moved || state.project?.id !== projectId;
    return !moved;
  };
  const get = async (path) => {
    const response = await fetch(`${base}${path}`, { headers });
    return response.ok ? response.json() : null;
  };
  const page = async (path) => {
    const response = await fetch(`${base}${path}`, { headers });
    if (!response.ok) return null;
    const rows = await response.json();
    const total = Number(response.headers?.get?.('X-Total-Count'));
    return { rows, total: Number.isFinite(total) && total > 0 ? total : rows.length };
  };
  // A week back: journal suggestions cover what you finished lately, which on
  // the first days of a sprint was finished in the one before it.
  const [year, month, day] = localDay().split('-').map(Number);
  const weekAgo = localDay(new Date(year, month - 1, day - 7));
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
    ] = await Promise.all([
      get('/members'),
      // Leads only: what is connected, never the secrets.
      isLead() ? get('/integrations') : null,
      // Leads only, and from the server: kept in this browser alone, the count
      // never fell when someone accepted, and a lead on another machine saw none.
      isLead() ? get('/invitations') : null,
      // The server's record, so every teammate sees the same feed.
      get('/activity'),
      get('/memories'),
      get('/work-entries'),
      get('/sprints'),
      get('/holidays'),
      get('/forecast'),
      page(`/backlog?limit=${state.backlogLimit}`),
      get('/history'),
      state.user?.id
        ? get(`/issues?assignee_id=${state.user.id}&completed_since=${weekAgo}`)
        : null,
      get('/epics'),
      get('/timer'),
      get('/triage'),
      get('/one-on-ones'),
    ]);
    if (!stillHere()) return;
    if (members) {
      state.members = members.map((member, index) => ({
        id: member.id,
        name: member.name,
        role:
          member.id === state.project?.owner_id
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
    state.integrations = integrations;
    state.invites = invites || [];
    state.activities = activities || state.activities;
    state.memories = memories || state.memories;
    state.epics = (epics || state.epics).filter((epic) => !state.pendingDeletes.has(epic.id));
    state.triage = triage || [];
    state.oneOnOnes = oneOnOnes || [];
    // When it was read, so the clock can count on from there without asking again.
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
      state.holidays = holidays || [];
      state.forecast = forecast;
      state.backlog = (backlog?.rows || [])
        .map(toIssue)
        .filter((issue) => !state.pendingDeletes.has(issue.id));
      state.backlogTotal = backlog?.total || 0;
      state.history = history;
      state.recentlyFinished = (finished || []).map(toIssue);
      if (state.sprints.length) {
        const current = activeSprint();
        const path = `/sprints/${current.id}`;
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
        state.issues = (issues || [])
          .map(toIssue)
          .filter((issue) => !state.pendingDeletes.has(issue.id));
        state.summary = summary;
        state.standup = standup;
        // Read again when the standup is next shown: it may have changed.
        state.slackPreview = undefined;
        readNarrative(get, path, stillHere);
      } else {
        state.issues = [];
        state.summary = null;
        state.narrative = null;
        state.standup = null;
      }
      persist();
      announce();
    }
  } catch {
    /* The last synced workspace stays on screen when the API is unreachable. */
  } finally {
    syncInFlight = false;
    state.hydrated = true;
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
export const syncInbox = async () => {
  if (!state.token || !state.user) return [];
  try {
    const response = await fetch('/auth/me/notifications', {
      headers: { Authorization: `Bearer ${state.token}` },
    });
    if (!response.ok) return [];
    const inbox = await response.json();
    const fresh = known ? inbox.items.filter((note) => !note.read && !known.has(note.id)) : [];
    known = new Set(inbox.items.map((note) => note.id));
    const changed =
      inbox.unread !== state.inbox.unread || inbox.items[0]?.id !== state.inbox.items[0]?.id;
    state.inbox = inbox;
    if (changed) {
      persist();
      announce();
    }
    return fresh;
  } catch {
    return [];
  }
};
export const syncProjectsFromApi = async () => {
  if (!state.token || syncInFlight || !state.user) return;
  try {
    const response = await fetch('/projects', {
      headers: { Authorization: `Bearer ${state.token}` },
    });
    if (!response.ok) return;
    const projects = await response.json();
    state.projects = projects;
    // An unconfirmed account is re-read each time: the address may have been
    // confirmed on another device, or SMTP may have been set up since, which
    // is when a confirmation first becomes something to ask for.
    if (state.user?.email_verified === false) {
      const me = await fetch('/auth/me', { headers: { Authorization: `Bearer ${state.token}` } });
      const account = me.ok ? await me.json() : null;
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
    const fresh = projects.find((project) => project.id === state.project?.id);
    if (fresh) state.project = fresh;
    else if (!state.project && projects.length) state.project = projects[0];
    persist();
    if (fresh) announce();
  } catch {
    /* Local project list remains available when the API is offline. */
  }
};
