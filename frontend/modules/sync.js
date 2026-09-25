import { activeSprint, colors, isLead, persist, sprintStatus, state } from './state.js';

// Hydration from the API. Announces itself with an event rather than calling
// render directly, which would make state, views and the shell circular.
export const SYNCED = 'aas:synced';
const announce = () => document.dispatchEvent(new CustomEvent(SYNCED));
let syncInFlight = false;
export const syncProjectFromApi = async () => {
  if (syncInFlight || !state.token || !state.project?.id) return;
  syncInFlight = true;
  // A class rather than state plus a re-render: the bar is pure decoration and
  // must not cost a full repaint at the start and end of every sync.
  document.body.classList.add('syncing');
  const base = `/projects/${state.project.id}`;
  const headers = { Authorization: `Bearer ${state.token}` };
  const get = async (path) => {
    const response = await fetch(`${base}${path}`, { headers });
    return response.ok ? response.json() : null;
  };
  try {
    const members = await get('/members');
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
        githubLogin: member.github_login || '',
        capacityPerDay: member.capacity_hours_per_day,
        focus: member.skills || 'No skills set',
        color: colors[index % colors.length],
      }));
    }
    // Leads only: what is connected, never the secrets.
    state.integrations = isLead() ? await get('/integrations') : null;
    // Leads only, and from the server: kept in this browser alone, the count
    // never fell when someone accepted, and a lead on another machine saw none.
    state.invites = isLead() ? (await get('/invitations')) || [] : [];
    // The server's record, so every teammate sees the same feed.
    state.activities = (await get('/activity')) || state.activities;
    state.memories = (await get('/memories')) || state.memories;
    state.journal = (await get('/work-entries')) || state.journal;
    const sprints = await get('/sprints');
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
      state.holidays = (await get('/holidays')) || [];
      state.forecast = await get('/forecast');
      state.backlog = ((await get('/backlog')) || []).map((issue) => ({
        id: issue.id,
        title: issue.title,
        description: issue.description,
        type: issue.issue_type,
        points: issue.story_points,
        status: issue.status,
        assignee: issue.assignee_id,
        blockedBy: issue.blocked_by || [],
        version: issue.version,
      }));
      const logs = await get('/work-logs');
      state.logs = (logs || []).map((log) => ({
        id: log.id,
        sprintId: log.sprint_id,
        memberId: log.member_id,
        title: log.title,
        points: log.story_points,
        hours: log.hours_worked,
        date: log.logged_at.slice(0, 10),
      }));
      // Every sprint's stories, not just the open one: analytics compares
      // sprints, and the board filters down to the current sprint itself.
      state.issues = ((await get('/issues')) || []).map((issue) => ({
        id: issue.id,
        sprintId: issue.sprint_id,
        title: issue.title,
        description: issue.description,
        type: issue.issue_type,
        points: issue.story_points,
        status: issue.status,
        assignee: issue.assignee_id,
        blockedBy: issue.blocked_by || [],
        version: issue.version,
        completedOn: issue.completed_on,
        number: issue.number,
      }));
      state.summary = null;
      state.narrative = null;
      state.standup = null;
      if (state.sprints.length) {
        const current = activeSprint();
        state.summary = await get(`/sprints/${current.id}/summary`);
        state.narrative = await get(`/sprints/${current.id}/narrative`);
        state.standup = await get(`/sprints/${current.id}/standup`);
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
