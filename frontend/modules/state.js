import { localDay } from './format.js';
import { persistKeys, persistRaw, rawStorage, storage } from './storage.js';
import { clearAccountDrafts } from './drafts.js';
import { clearAccountReviewDrafts } from './review-drafts.js';
import { clearAccountCommentDrafts } from './comment-drafts.js';
import { cancelPastedImages } from './paste-upload.js';

/** How many backlog stories the workspace reads at a time. */
export const BACKLOG_PAGE = 100;
export const PEOPLE_PAGE = 10;
const emptyPeopleFeeds = () =>
  Object.fromEntries(
    ['leaveRequests', 'recognitions'].map((key) => [
      key,
      { page: 0, total: 0, loaded: false, loading: false, error: '' },
    ]),
  );

/** The token in an emailed link, if this page is where that link landed. */
const emailedToken = (path) =>
  location.pathname === path ? new URLSearchParams(location.search).get('token') || '' : '';

// The workspace model: what is on screen, how it is cached, and the reads
// derived from it. Views read this; only actions and sync write to it.
/** Every page the workspace can show; the address names one as /app#<page>. */
export const VIEWS = [
  'overview',
  'work',
  'standup',
  'backlog',
  'plan',
  'memory',
  'analytics',
  'sprints',
  'calendar',
  'team',
  'settings',
  'organization',
  'operations',
  'company',
  'actions',
  'impact',
  'personal',
];
export const viewInAddress = () => {
  const name = location.hash.slice(1);
  return VIEWS.includes(name) ? name : '';
};

export const state = {
  user: storage('user', null),
  token: rawStorage('token'),
  project: storage('project', null),
  access: null,
  leaveRequests: [],
  recognitions: [],
  peopleFeeds: emptyPeopleFeeds(),
  // Organization data is session-only, never written to browser storage.
  organizations: null,
  organizationId: '',
  organizationData: null,
  organizationFeed: [],
  organizationError: '',
  organizationLoading: false,
  organizationSends: {},
  businessOrg: '',
  businessWeek: '',
  businessData: null,
  businessError: '',
  businessLoading: false,
  businessDrafts: {},
  businessPending: {},
  businessPreview: null,
  companyOrg: '',
  companyData: null,
  companyInvitations: [],
  companyError: '',
  companyLoading: false,
  companyDrafts: {},
  companyPending: {},
  workspaceData: null,
  workspaceError: '',
  workspaceLoading: false,
  activityFilter: '',
  impactMonth: '',
  impactEdits: {},
  focusSend: null,
  timeSuggestions: null,
  projects: storage('projects', []),
  projectsLoaded: false,
  projectsLoading: false,
  projectsError: '',
  members: storage('members', []),
  sprints: storage('sprints', []),
  holidays: storage('holidays', []),
  // The server's per-sprint sums and hours per person, which analytics and the
  // sprint list draw. It replaced every story and every work log the project
  // ever had, which is what those views used to add up here.
  history: storage('history', null),
  // Loaded only when someone opens a historical sprint's story ledger.
  sprintLedger: null,
  completionGaps: [],
  invites: storage('invites', []),
  issues: storage('issues', []),
  backlog: storage('backlog', []),
  // How many there are in all; `backlog` holds the first `backlogLimit` of them.
  backlogTotal: storage('backlogTotal', 0),
  backlogLimit: BACKLOG_PAGE,
  backlogLoaded: storage(
    'backlogLoaded',
    Boolean(storage('backlogTotal', 0) || storage('backlog', []).length),
  ),
  backlogLoading: false,
  backlogError: '',
  // Which page of the backlog table is showing.
  backlogPage: 0,
  // The morning the standup shows, or null for today.
  standupDay: null,
  // The calendar as a month, the sprint's weeks, or a row per person.
  calendarView: 'month',
  // What writes for this project and your allowance, and your signed-in
  // devices: undefined until read, null while reading.
  ai: undefined,
  aiError: '',
  sessions: undefined,
  // Booked one-to-ones, soonest first.
  oneOnOnes: [],
  // The 1-on-1 page's stopwatch: when it last started, and what ran before.
  sessionClock: { startedAt: null, elapsed: 0 },
  // Today's standup as Slack would get it: undefined until read, null while reading.
  slackPreview: undefined,
  // Your stories finished this past week, from any sprint -- for journal
  // suggestions, which the running sprint alone misses right after a close.
  recentlyFinished: storage('recentlyFinished', []),
  // Stories ⌘K found on the server that the page has not loaded -- a closed
  // sprint's, or the backlog past its first page. Held while one is open.
  found: [],
  // The bell: what has happened to you lately, across every project.
  inbox: storage('inbox', { unread: 0, items: [] }),
  inboxOpen: false,
  inboxLoading: false,
  inboxError: '',
  // The assistant: its panel, the conversation (for this session only), and
  // what is being typed.
  askOpen: false,
  askThread: [],
  askDraft: '',
  asking: false,
  askController: null,
  profileRequest: null,
  profileError: '',
  // Whether this device shows news as notifications from the system. Per
  // device on purpose: a phone and a laptop are asked separately.
  nativeNews: storage('nativeNews', false),
  summary: storage('summary', null),
  narrative: storage('narrative', null),
  narrativeLoading: false,
  narrativeError: '',
  narrativeLoaded: false,
  standup: storage('standup', null),
  forecast: storage('forecast', null),
  plan: storage('plan', null),
  planningSprintId: storage('planningSprintId', ''),
  planningIncludeBacklog: storage('planningIncludeBacklog', false),
  planningScenario: storage('planningScenario', 'balanced'),
  sprintSimulation: {
    memberId: '',
    unavailableDays: 0,
    urgentPoints: 0,
    growthPoints: 0,
    blockedPoints: 0,
  },
  applyingPlan: false,
  memories: storage('memories', []),
  journal: storage('journal', []),
  activities: storage('activities', []),
  // From the address first (a shared or bookmarked link), then the last page.
  view: viewInAddress() || storage('view', 'overview'),
  setupDismissed: storage('setupDismissed', false),
  // The month the calendar is showing, as YYYY-MM.
  month: storage('month', localDay().slice(0, 7)),
  year: Number(localDay().slice(0, 4)),
  issueQuery: '',
  issueAssignee: 'all',
  // Epics, each with how far its stories have got, and the board's filters by
  // epic and by label. The filters also narrow the backlog.
  epics: storage('epics', []),
  issueEpic: 'all',
  issueLabel: 'all',
  // The challenge a right password earned, while its code is asked for.
  twoFactor: '',
  // Google, GitHub: the sign-in providers this server offers.
  providers: [],
  // Where this server says the desktop app is downloaded, if anywhere.
  desktopDownload: '',
  // The browser's offer to install the app, when it has made one.
  installPrompt: null,
  // Closed the sidebar's "Get the app" card: not offered again on this device.
  appCardClosed: storage('appCardClosed', false),
  // Stories drafted from meeting notes, awaiting ticks: { data } or null.
  fromNotes: null,
  // The week written up for people outside the team: { data, loading } or null.
  update: null,
  // Which story's description is open for editing rather than shown as read.
  editingDescription: null,
  // The backlog check: { review, estimates, loading, estimating }, or null.
  tidy: null,
  // Reports from GitHub or Sentry waiting to be taken in or dismissed.
  triage: [],
  // Your calendar subscription address, while it is shown.
  feed: null,
  // Deleted, but still within Undo's few seconds: hidden, not yet gone.
  pendingDeletes: new Set(),
  // Your one timer across accessible projects, with its run/version and read time.
  timer: null,
  timerRequest: storage('timerRequest', null),
  timerBusy: false,
  timerEpoch: 0,
  // The board's columns while a lead edits them; null when nobody is.
  columnsDraft: null,
  // Id of the story open in the side panel, if any. Not persisted: a reload
  // should land you on the board, not inside a half-finished edit.
  openIssue: null,
  // The open story's discussion, read when it opens: { issueId, items }, with
  // items null while it loads. Not part of the workspace sync, which would
  // otherwise carry every story's comments on every re-read.
  comments: null,
  commentDraft: '',
  commentRecovery: null,
  commentBusy: false,
  deletingComments: new Set(),
  // An @ being typed in the comment box: where it starts and what follows it.
  mention: null,
  mentionIndex: 0,
  // A split of the open story being proposed: { issueId, parts, note, loading }.
  split: null,
  // Proposed acceptance criteria for the open story; never applied until selected.
  acceptanceReview: null,
  reviewDrafts: [],
  activeReview: null,
  // A sprint's retrospective being read: { sprintId, data, loading }.
  retro: null,
  // Editable, local-only sprint review narrative with linked delivered stories.
  sprintReview: null,
  // "Catch me up" on the open story's discussion: { issueId, data, loading }.
  threadSummary: null,
  // A dependency edit that failed or is waiting for a safe retry/refresh.
  blockerMutation: null,
  // What others did since this device last opened the project.
  digest: null,
  // Work memory. The conversation lives for the session only: it is a scratch
  // space, and what is worth keeping is saved as a memory.
  memoryTab: 'journal',
  // The day being written up, kept while several things are added for it.
  journalDay: '',
  journalShared: true,
  journalDraft: '',
  journalSaving: false,
  journalRecovery: null,
  sessionNotice: '',
  sessions: undefined,
  sessionsLoading: false,
  sessionsError: '',
  // Entry email is session-only. Never use its domain as authorization.
  authEmail: '',
  review: null,
  reviewPeriod: '',
  reviewMember: '',
  reviewing: false,
  goals: [],
  integrations: null,
  githubSetup: null,
  importPreview: null,
  importCsv: '',
  savedReviews: [],
  dismissedSuggestions: storage('dismissedSuggestions', []),
  memoryKind: 'all',
  memoryQuery: '',
  memoryThread: [],
  memoryPending: '',
  memoryProposals: null,
  memoryExtracting: false,
  // True while a plan request is out. Not persisted, so a reload mid-request
  // does not leave the button stuck on "Planning…".
  planning: false,
  // False until the first sync of this session finishes. Distinguishes "no data
  // yet" from "genuinely empty", which is what decides skeleton vs empty state.
  hydrated: false,
  workspaceEpoch: 0,
  syncError: '',
  lastSyncedAt: null,
  issueEdit: null,
  checklistMutation: null,
  inviteId: location.pathname.match(/^\/invitations\/([^/]+)\/accept$/)?.[1] || '',
  inviteRequest: null,
  inviteError: '',
  // From the links in emails: a password reset, and confirming an address.
  resetToken: emailedToken('/reset-password'),
  // A story a link points at: /stories/<id>. Opened once signed in.
  storyLink: location.pathname.match(/^\/stories\/([0-9a-f-]{36})$/)?.[1] || '',
  verifyToken: emailedToken('/verify-email'),
  // Arrived from /standup's link, to join a Slack account to this one.
  slackLink: emailedToken('/slack-link'),
};
export const colors = ['red', 'gold', 'blue', 'green'];
export const persist = () => {
  persistKeys(state, [
    'user',
    'project',
    'projects',
    'members',
    'sprints',
    'holidays',
    'history',
    'inbox',
    'nativeNews',
    'invites',
    'issues',
    'backlog',
    'backlogTotal',
    'backlogLoaded',
    'recentlyFinished',
    'summary',
    'narrative',
    'standup',
    'forecast',
    'plan',
    'timerRequest',
    'planningSprintId',
    'planningIncludeBacklog',
    'planningScenario',
    'memories',
    'journal',
    'epics',
    'appCardClosed',
    'dismissedSuggestions',
    'view',
    'setupDismissed',
    'month',
    'activities',
  ]);
  persistRaw('token', state.token);
};
/** Invalidate old requests and remove every project-specific view and draft. */
export const resetWorkspace = () => {
  cancelPastedImages();
  state.profileRequest?.abort();
  state.profileRequest = null;
  state.profileError = '';
  state.askController?.abort();
  state.askController = null;
  state.workspaceEpoch += 1;
  state.peopleFeeds = emptyPeopleFeeds();
  for (const key of [
    'members',
    'sprints',
    'holidays',
    'invites',
    'issues',
    'backlog',
    'recentlyFinished',
    'found',
    'memories',
    'journal',
    'activities',
    'epics',
    'oneOnOnes',
    'leaveRequests',
    'recognitions',
    'triage',
    'reviewDrafts',
    'goals',
    'savedReviews',
    'memoryThread',
    'askThread',
    'dismissedSuggestions',
  ])
    state[key] = [];
  for (const key of [
    'history',
    'sprintLedger',
    'summary',
    'narrative',
    'standup',
    'forecast',
    'plan',
    'fromNotes',
    'update',
    'tidy',
    'feed',
    'timer',
    'timerRequest',
    'columnsDraft',
    'openIssue',
    'comments',
    'commentRecovery',
    'split',
    'acceptanceReview',
    'activeReview',
    'retro',
    'sprintReview',
    'threadSummary',
    'blockerMutation',
    'checklistMutation',
    'digest',
    'review',
    'access',
    'integrations',
    'githubSetup',
    'importPreview',
    'memoryProposals',
    'editingDescription',
    'issueEdit',
    'journalRecovery',
    'lastSyncedAt',
  ])
    state[key] = null;
  state.narrativeLoading = false;
  state.narrativeError = '';
  state.narrativeLoaded = false;
  for (const key of [
    'askDraft',
    'commentDraft',
    'reviewPeriod',
    'reviewMember',
    'memoryPending',
    'journalDraft',
    'planningSprintId',
    'journalDay',
    'importCsv',
    'issueQuery',
    'syncError',
    'aiError',
  ])
    state[key] = '';
  for (const key of [
    'asking',
    'askOpen',
    'reviewing',
    'planning',
    'memoryExtracting',
    'hydrated',
    'journalSaving',
    'commentBusy',
    'applyingPlan',
    'timerBusy',
    'planningIncludeBacklog',
    'setupDismissed',
  ])
    state[key] = false;
  state.ai = undefined;
  state.planningScenario = 'balanced';
  state.sprintSimulation = {
    memberId: '',
    unavailableDays: 0,
    urgentPoints: 0,
    growthPoints: 0,
    blockedPoints: 0,
  };
  state.slackPreview = undefined;
  state.journalShared = true;
  state.standupDay = null;
  state.backlogTotal = 0;
  state.backlogLimit = BACKLOG_PAGE;
  state.backlogLoaded = false;
  state.backlogLoading = false;
  state.backlogError = '';
  state.backlogPage = 0;
  state.issueAssignee = state.issueEpic = state.issueLabel = 'all';
  state.pendingDeletes = new Set();
  state.deletingComments = new Set();
  state.sessionClock = { startedAt: null, elapsed: 0 };
  state.view = 'overview';
};
export const clearSession = (notice = '') => {
  state.inviteRequest = null;
  state.inviteError = '';
  state.workspaceData = null;
  state.workspaceLoading = false;
  document.body.classList.remove('workspace-syncing');
  state.workspaceError = '';
  state.activityFilter = '';
  state.impactMonth = '';
  state.impactEdits = {};
  state.focusSend = null;
  state.timeSuggestions = null;
  state.organizations = null;
  state.organizationId = '';
  state.organizationData = null;
  state.organizationFeed = [];
  state.organizationError = '';
  state.organizationLoading = false;
  document.body.classList.remove('organization-syncing');
  state.organizationSends = {};
  state.businessData = null;
  state.businessOrg = '';
  state.businessWeek = '';
  state.businessError = '';
  state.businessLoading = false;
  state.businessDrafts = {};
  state.businessPending = {};
  document.body.classList.remove('business-syncing');
  state.businessPreview = null;
  state.companyOrg = '';
  state.companyData = null;
  state.companyInvitations = [];
  state.companyError = '';
  state.companyLoading = false;
  state.companyDrafts = {};
  state.companyPending = {};
  clearAccountDrafts(state.user?.id);
  clearAccountReviewDrafts(state.user?.id);
  clearAccountCommentDrafts(state.user?.id);
  state.authEmail = '';
  resetWorkspace();
  state.user = null;
  state.token = '';
  state.project = null;
  state.projects = [];
  state.projectsLoaded = false;
  state.projectsLoading = false;
  state.projectsError = '';
  state.sessions = undefined;
  state.sessionsLoading = false;
  state.sessionsError = '';
  state.inbox = { unread: 0, items: [] };
  state.inboxOpen = false;
  state.inboxLoading = false;
  state.inboxError = '';
  state.twoFactor = '';
  state.sessionNotice = notice;
  persist();
};
/** The date where this team works, matching backend sprint and standup reads. */
export const projectDay = (at = new Date()) => localDay(at, state.project?.timezone);
/** The project owner: the one who hands out roles and can hand the project over. */
export const isOwner = () => Boolean(state.user && state.project?.owner_id === state.user.id);
/** A lead manages the team: settings, invitations, and anyone's review. */
export const isLead = () =>
  isOwner() || Boolean(state.user && state.project?.lead_ids?.includes(state.user.id));
export const isManager = () =>
  state.project?.access_policy === 2
    ? Boolean(state.project.manager_ids?.includes(state.user?.id))
    : isLead();
export const isOrgAdmin = () =>
  state.project?.access_policy === 2
    ? state.access?.project_id === state.project.id && state.access.roles?.includes('org_admin')
    : isOwner();
export const canReview = (memberId) =>
  memberId === state.user?.id ||
  (state.project?.access_policy === 2
    ? isManager() && state.project.reporting_lines?.[memberId] === state.user?.id
    : isLead());
/**
 * Invitations still worth chasing.
 *
 * The server keeps every invitation it ever made, and only stamps one
 * "expired" when somebody tries to use it -- so the date has to be read here
 * too, or a link that died last week still reads as waiting on a reply.
 */
export const pendingInvites = () =>
  state.invites.filter(
    (invite) =>
      (invite.status || 'pending') === 'pending' &&
      (!invite.expires_at || new Date(invite.expires_at) > new Date()),
  );
/** Where a sprint sits relative to today. */
export const sprintStatus = (start, end, closedAt = null) => {
  if (closedAt) return 'Closed';
  const today = projectDay();
  if (end && end < today) return 'Complete';
  if (start && start > today) return 'Planned';
  return 'Current';
};

/**
 * The sprint the workspace is about.
 *
 * The one running today; otherwise the most recently started, so a team
 * between sprints sees the one they just finished rather than their oldest.
 */
export const activeSprint = () => {
  const byNewest = (list) =>
    list.slice().sort((a, b) => (b.start || '').localeCompare(a.start || ''));
  // A closed sprint is history, so it is never the one the workspace is about
  // -- unless every sprint is closed, in which case show the most recent.
  const open = state.sprints.filter((sprint) => !sprint.closed_at);
  return (
    open.find((sprint) => sprint.status === 'Current') ||
    byNewest(open)[0] ||
    byNewest(state.sprints)[0] || {
      id: 'no-active-sprint',
      name: 'No active sprint',
      start: '',
      end: '',
      commitment: 0,
      status: 'Planning',
    }
  );
};
export const planningSprint = () =>
  state.sprints.find((sprint) => sprint.id === state.planningSprintId && !sprint.closed_at) ||
  activeSprint();

/** One sprint's row of the server's history: stories, done stories, points delivered. */
export const historyFor = (sprintId) =>
  state.history?.sprints?.find((row) => row.sprint_id === sprintId) || {
    stories: 0,
    done_stories: 0,
    delivered_points: 0,
  };
/** Every story the page can show: the sprint's, the loaded backlog, and any ⌘K found. */
export const allStories = () => [
  ...new Map(
    [...state.found, ...state.backlog, ...state.issues].map((issue) => [issue.id, issue]),
  ).values(),
];
/** Waiting in the backlog: loaded there, or found by ⌘K with no sprint and not on the board. */
export const inBacklog = (story) =>
  state.backlog.some((item) => item.id === story.id) ||
  (!story.sprintId && !state.issues.some((item) => item.id === story.id));
/** Every story you might have finished lately, the running sprint's and the last one's. */
export const recentWork = () => [
  ...new Map(
    [...state.issues, ...state.recentlyFinished].map((issue) => [issue.id, issue]),
  ).values(),
];
// Capacity, holidays and utilisation are computed by the server in
// app/calculations.py. This reads the numbers it sends back rather than
// recomputing them: the previous local model used a weekly capacity figure
// against a whole sprint and reported roughly double the real utilisation.
export const memberStats = (member) => {
  const row = (state.summary?.members || []).find((entry) => entry.member_id === member.id);
  return {
    ...member,
    points: row?.story_points_completed ?? 0,
    hours: row?.hours_worked ?? 0,
    available: row?.available_hours ?? 0,
    meetings: row?.meeting_hours ?? 0,
    focus: row?.focus_hours ?? 0,
    utilization: Math.round(row?.utilization_percent ?? 0),
  };
};
