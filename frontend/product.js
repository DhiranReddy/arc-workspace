import {
  html,
  localDay,
  notify,
  paintToasts,
  safeAuthenticatorUrl,
  UNDO_MS,
} from './modules/format.js';
import { prepareCompanyAccount, ensureCompany, bindCompany } from './modules/company.js';
import {
  BACKLOG_PAGE,
  activeSprint,
  allStories,
  clearSession,
  inBacklog,
  isLead,
  isManager,
  isOrgAdmin,
  canReview,
  persist,
  planningSprint,
  recentWork,
  projectDay,
  resetWorkspace,
  sprintStatus,
  state,
  viewInAddress,
} from './modules/state.js';
import {
  SYNCED,
  syncInbox,
  syncProjectFromApi,
  syncProjectsFromApi,
  toIssue,
} from './modules/sync.js';
import { askForNative, nativeSupported, showNative } from './modules/native.js';
import { enhancePickers } from './modules/pickers.js';
import {
  appTemplate,
  authSubmitLabel,
  BACKLOG_ROWS,
  boardColumns,
  plan as planTemplate,
  columnOf,
  closedSplitSource,
  filtered,
  icon,
  mentionPicks,
  authTemplate,
  invitationTemplate,
  journalDraftNotice,
  providerButtons,
  reviewAsText,
  sessionTime,
  spark,
  standupStep,
  themeIcon,
  timerSeconds,
} from './modules/views.js';
import { apiRequest, authRequest } from './modules/api.js';
import { apiUrl } from './modules/api-origin.js';
import { assistantStream } from './modules/assistant-stream.js';
import { listenToProjectEvents } from './modules/live-stream.js';
import { reviewPlan } from './modules/planning.js';
import { commands, filterCommands, paletteTemplate } from './modules/palette.js';
import { storage } from './modules/storage.js';
import { consumeEntryEmail, emailProfile } from './modules/entry.js';
import { confirmAction } from './modules/dialogs.js';
import { trapModalFocus } from './modules/modal-focus.js';
import { bindTransientPanels } from './modules/transient-panels.js';
import { saveAppearance } from './modules/appearance.js';
import { loadPrivateAttachments, releasePrivateAttachments } from './modules/attachments.js';
import { prepareAvatar } from './modules/avatar.js';
import {
  pasteImageUpload,
  refreshPastedImages,
  pendingPastedImage,
} from './modules/paste-upload.js';
import {
  bindWorkspace,
  ensureWorkspace,
  prepareWorkspaceAccount,
  refreshWorkspace,
} from './modules/workspace.js';
import { bindBusiness, ensureBusiness, prepareBusinessAccount } from './modules/business.js';
import {
  bindOrganization,
  ensureOrganization,
  refreshOrganization,
} from './modules/organization.js';
import {
  mergeJournalDraft,
  readJournalDraft,
  removeJournalDraft,
  writeJournalDraft,
} from './modules/drafts.js';
import {
  beginCommentPost,
  hasCommentDrafts,
  mergeCommentDraft,
  readCommentDraft,
  removeCommentDraft,
  settleCommentPost,
  writeCommentDraft,
} from './modules/comment-drafts.js';
import {
  getReviewDraft,
  listReviewDrafts,
  mergeReviewDraft,
  removeReviewDraft,
  reviewSourceUrl,
  saveReviewDraft,
} from './modules/review-drafts.js';

const entryEmail = consumeEntryEmail();
if (!state.user && entryEmail) state.authEmail = entryEmail;
let authMode = new URLSearchParams(location.search).get('mode') === 'signup' ? 'signup' : 'signin';
let hydratedReviewScope = '';
const reviewSyncTimers = new Map();

// New devices always begin in light mode. Once someone deliberately changes
// the theme, keep that local choice until their synced account preference loads.
document.documentElement.dataset.theme = storage('theme', 'light') === 'dark' ? 'dark' : 'light';
enhancePickers();

// The shell: renders the current state, wires the DOM to actions, and owns
// the actions themselves.
// Every render replaces the whole document, which drops focus and the caret.
// Anything with an id is restored afterwards, so typing survives a re-render.
// ponytail: a full-body rewrite per keystroke. Scope renders to the panel that
// changed if the board ever grows large enough for this to feel slow.
const captureFocus = () => {
  const active = document.activeElement;
  if (!active || active === document.body) return null;
  if (!active.id && !active.closest('.modal-backdrop, .palette-backdrop')) return null;
  try {
    return { node: active, id: active.id, start: active.selectionStart, end: active.selectionEnd };
  } catch {
    return { node: active, id: active.id, start: null, end: null };
  }
};
const restoreFocus = (captured) => {
  if (!captured) return;
  const element = captured.node?.isConnected ? captured.node : document.getElementById(captured.id);
  if (!element) return;
  element.focus({ preventScroll: true });
  if (captured.start === null) return;
  try {
    element.setSelectionRange(captured.start, captured.end);
  } catch {
    /* Not a field that carries a selection. */
  }
};
// Compare rendered content, not live form values. An unrelated background
// update should keep the same drawer node, scroll position and bindings.
const drawerContent = (drawer) => {
  if (!drawer) return '';
  const copy = drawer.cloneNode(true);
  copy.classList.remove('has-unsaved');
  copy.querySelectorAll('input, textarea, select').forEach((field) => {
    field.removeAttribute('value');
    field.removeAttribute('checked');
    if (field.tagName === 'TEXTAREA') field.textContent = '';
    field.querySelectorAll('[selected]').forEach((option) => option.removeAttribute('selected'));
  });
  return copy.outerHTML;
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
    .filter((field) => !field.matches(':disabled') && field.id !== 'comment-text')
    .filter((field) =>
      field.type === 'checkbox'
        ? field.checked !== field.defaultChecked
        : field.tagName === 'SELECT'
          ? field.options.length > 0 &&
            field.value !==
              ([...field.options].find((option) => option.defaultSelected) || field.options[0])
                ?.value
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
// Replacing the source or drop zone during a native drag silently cancels it.
// Reads may update state; repaint once the gesture ends, never underneath it.
let dragRefresh = false;
document.addEventListener('dragend', () => {
  if (dragRefresh) render({ keepTyped: true });
});

// A browser's errors reach the server's logs, a few a page at most: otherwise
// a bug in one person's browser is heard of only if they think to say.
let reported = 0;
const reportError = (kind) => {
  if (reported >= 5 || !kind) return;
  reported += 1;
  try {
    navigator.sendBeacon?.(
      apiUrl('/client-errors'),
      new Blob([JSON.stringify({ kind: String(kind).slice(0, 80), route: location.pathname })], {
        type: 'application/json',
      }),
    );
  } catch {
    /* Reporting must never be the next error. */
  }
};
window.addEventListener('error', (event) => reportError(event.error?.name || 'window-error'));
window.addEventListener('unhandledrejection', (event) =>
  reportError(event.reason?.name || 'unhandled-promise'),
);

let renderedEpoch = state.workspaceEpoch;
const workspaceContext = () => {
  const { workspaceEpoch, token, project } = state;
  return () =>
    state.workspaceEpoch === workspaceEpoch &&
    state.token === token &&
    state.project?.id === project?.id;
};
let personRead = 0;
let reviewRead = 0;
let standupRead = 0;
let planRead = 0;
const journalScope = () => ({ userId: state.user?.id, projectId: state.project?.id });
const commentScope = (issueId = state.openIssue) => ({ ...journalScope(), issueId });
const commentSends = new Set();
const commentKey = (scope) => JSON.stringify(scope);
let discussionContext = '';
let hydratedCommentScope = '';
const commentSyncTimers = new Map();
const pushCommentDraft = (scope, draft, settledOperation) => {
  if (!state.token || !scope.issueId || !draft) return;
  const key = commentKey(scope);
  const send = () => {
    commentSyncTimers.delete(key);
    if (commentKey(commentScope()) !== key) return;
    apiRequest(
      `/projects/${scope.projectId}/issues/${scope.issueId}/comment-draft`,
      {
        method: 'PUT',
        body: JSON.stringify({ ...draft, settled_operation: settledOperation || null }),
      },
      state.token,
    ).catch(() => {});
  };
  clearTimeout(commentSyncTimers.get(key));
  if (draft.pending) send();
  else commentSyncTimers.set(key, setTimeout(send, 350));
};
const discardCommentDraft = (scope, draft) => {
  if (!removeCommentDraft(scope, draft?.revision)) return false;
  if (state.token && draft)
    apiRequest(
      `/projects/${scope.projectId}/issues/${scope.issueId}/comment-draft?revision=${encodeURIComponent(draft.revision)}`,
      { method: 'DELETE' },
      state.token,
    ).catch(() => {});
  return true;
};
const syncSettledCommentDraft = (scope, pending, result, serverRevision) => {
  if (result.draft) pushCommentDraft(scope, result.draft, pending.id);
  else if (state.token)
    apiRequest(
      `/projects/${scope.projectId}/issues/${scope.issueId}/comment-draft?revision=${encodeURIComponent(serverRevision)}`,
      { method: 'DELETE' },
      state.token,
    ).catch(() => {});
};
const hydrateCommentDraft = async (scope) => {
  const key = commentKey(scope);
  if (!state.token || !scope.issueId || hydratedCommentScope === key) return;
  hydratedCommentScope = key;
  const here = workspaceContext();
  try {
    const draft = await apiRequest(
      `/projects/${scope.projectId}/issues/${scope.issueId}/comment-draft`,
      {},
      state.token,
    );
    if (!here() || commentKey(commentScope()) !== key) return;
    if (draft) mergeCommentDraft(scope, draft);
    const local = readCommentDraft(scope);
    if (local.draft && (!draft || local.draft.updatedAt > draft.updatedAt))
      pushCommentDraft(scope, local.draft);
    state.commentRecovery = local.draft ? local : null;
    state.commentDraft = local.draft?.text || '';
    render({ keepTyped: true });
  } catch {
    // Keep the local draft; a repaint must not create a retry loop.
  }
};
const restoreCommentDraft = () => {
  const scope = commentScope();
  const context = JSON.stringify([scope, state.workspaceEpoch]);
  if (context !== discussionContext) {
    discussionContext = context;
    state.comments = scope.issueId
      ? {
          issueId: scope.issueId,
          items: null,
          hasMore: false,
          loadingOlder: false,
          olderError: '',
        }
      : null;
    state.mention = null;
  }
  const saved = readCommentDraft(scope);
  state.commentRecovery = saved.draft ? saved : null;
  state.commentDraft = saved.draft?.text || '';
  state.commentBusy = commentSends.has(commentKey(scope));
  hydrateCommentDraft(scope);
};
const storeCommentDraft = () => {
  const scope = commentScope();
  const saved = writeCommentDraft(scope, state.commentDraft);
  state.commentRecovery = saved.draft ? saved : null;
  if (saved.draft) pushCommentDraft(scope, saved.draft);
};
const journalSnapshot = () => ({
  text: state.journalDraft,
  day: state.journalDay || projectDay(),
  shared: state.journalShared,
});
const sameNote = (a, b) => a?.text === b?.text && a?.day === b?.day && a?.shared === b?.shared;
let draftContext = '';
let hydratedJournalScope = '';
let journalSyncTimer;
const pushJournalDraft = (draft, settledRevision) => {
  if (!draft || !state.token || !state.project?.id) return;
  const scope = `${state.user?.id}:${state.project.id}`;
  const send = () => {
    if (`${state.user?.id}:${state.project?.id}` !== scope) return;
    apiRequest(
      `/projects/${state.project.id}/work-entry-draft`,
      {
        method: 'PUT',
        body: JSON.stringify({ ...draft, settled_revision: settledRevision || null }),
      },
      state.token,
    ).catch(() => {});
  };
  clearTimeout(journalSyncTimer);
  if (draft.pending) send();
  else journalSyncTimer = setTimeout(send, 350);
};
const discardJournalDraft = (revision) => {
  if (!revision) return false;
  if (!removeJournalDraft(journalScope(), revision)) return false;
  if (state.token && state.project?.id)
    apiRequest(
      `/projects/${state.project.id}/work-entry-draft?revision=${encodeURIComponent(revision)}`,
      { method: 'DELETE' },
      state.token,
    ).catch(() => {});
  return true;
};
const hydrateJournalDraft = async () => {
  const scope = `${state.user?.id}:${state.project?.id}`;
  if (!state.token || !state.project?.id || hydratedJournalScope === scope) return;
  hydratedJournalScope = scope;
  const here = workspaceContext();
  try {
    const remote = await apiRequest(
      `/projects/${state.project.id}/work-entry-draft`,
      {},
      state.token,
    );
    if (!here() || `${state.user?.id}:${state.project?.id}` !== scope) return;
    if (remote && !Array.isArray(remote)) mergeJournalDraft(journalScope(), remote);
    const local = readJournalDraft(journalScope());
    if (
      local.draft &&
      (!remote || Array.isArray(remote) || local.draft.updatedAt > remote.updatedAt)
    )
      pushJournalDraft(local.draft);
    draftContext = '';
    render({ keepTyped: true });
  } catch {
    // Keep the private local draft and avoid a repaint retry loop.
  }
};
const restoreJournalDraft = () => {
  const context = JSON.stringify([state.user?.id, state.project?.id, state.workspaceEpoch]);
  if (context === draftContext) return;
  draftContext = context;
  const { draft, persistent } = readJournalDraft(journalScope());
  if (draft) {
    state.journalDraft = draft.text;
    state.journalDay = draft.day;
    state.journalShared = draft.shared;
  }
  state.journalRecovery = {
    restored: Boolean(draft),
    persistent,
    pending: draft?.pending || null,
    revision: draft?.revision,
  };
  hydrateJournalDraft();
};
const saveJournalDraft = (settledRevision) => {
  const pending = state.journalRecovery?.pending || null;
  if (!state.journalDraft && !pending) {
    const revision = state.journalRecovery?.revision;
    if (revision) discardJournalDraft(revision);
    state.journalRecovery = null;
    return;
  }
  const { draft, persistent } = writeJournalDraft(journalScope(), {
    ...journalSnapshot(),
    pending,
  });
  state.journalRecovery = {
    ...state.journalRecovery,
    persistent,
    revision: draft?.revision,
  };
  if (draft) pushJournalDraft(draft, settledRevision);
};
const paintJournalDraftStatus = () => {
  const status = document.querySelector('#journal-draft-status');
  if (!status) return;
  const markup = journalDraftNotice();
  if (status.arcDraftMarkup !== markup) {
    status.innerHTML = markup;
    status.arcDraftMarkup = markup;
  }
  const discard = status.querySelector('#journal-discard');
  if (!discard) return;
  discard.onclick = async () => {
    if (state.journalSaving) return;
    const here = workspaceContext();
    const revision = state.journalRecovery?.revision;
    const approved = await confirmAction({
      title: 'Discard this draft?',
      description:
        'This removes the synced unsent note. Posted journal entries stay in your workspace.',
      details: state.journalRecovery?.pending
        ? ['The previous save may already have posted. Discarding this draft does not undo it.']
        : [],
      confirmLabel: 'Discard draft',
      cancelLabel: 'Keep writing',
      icon: icon('delete', 24),
    });
    if (!approved || !here() || revision !== state.journalRecovery?.revision) return;
    if (!discardJournalDraft(revision)) {
      notify('This draft changed in another tab. Reload to review it before discarding.');
      return;
    }
    state.journalDraft = '';
    state.journalRecovery = null;
    render();
    document.querySelector('#journal-text')?.focus();
  };
};
/**
 * The page in the address bar, as /app#<page>, so Back, refresh and a copied
 * link all land where you were. A page change is a history entry; anything
 * else only corrects the address in place.
 */
const showViewInAddress = () => {
  if (!state.user || !state.project || state.inviteId || state.resetToken) return;
  // The desktop app loads a local file, whose path must not change.
  const path = window.__TAURI__ ? location.pathname : '/app';
  if (location.pathname === path && location.hash === `#${state.view}`) return;
  const address = `${path}${location.search}#${state.view}`;
  if (location.pathname === path && viewInAddress()) history.pushState(null, '', address);
  else history.replaceState(null, '', address);
};
window.addEventListener('popstate', () => {
  const view = viewInAddress();
  if (!view || view === state.view || !state.user) return;
  state.view = view;
  state.inboxOpen = false;
  persist();
  render();
});

let renderedView;
// The app decides where each page starts; the browser restoring an old
// offset on Back is what opened pages partway down.
if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
const render = ({ keepTyped = false } = {}) => {
  if (!state.user || !state.project || state.view !== 'settings') state.profileRequest?.abort();
  releasePrivateAttachments(state.user ? state.token : '');
  if (!state.askOpen || !state.user || !state.project) state.askController?.abort();
  prepareCompanyAccount();
  prepareBusinessAccount();
  prepareWorkspaceAccount();
  if (keepTyped && renderedEpoch === state.workspaceEpoch && document.querySelector('.dragging')) {
    dragRefresh = true;
    return;
  }
  dragRefresh = false;
  if (state.view === 'organization') state.organizationNav = true;
  else if (!['operations', 'company'].includes(state.view)) state.organizationNav = false;
  restoreJournalDraft();
  restoreCommentDraft();
  if (state.split && state.split.issueId !== state.openIssue) state.split = null;
  state.reviewDrafts = listReviewDrafts(journalScope());
  hydrateReviewDrafts();
  const splitSource = allStories().find((item) => item.id === state.split?.issueId);
  if (
    splitSource &&
    state.split &&
    !state.split.request &&
    !state.split.loading &&
    (splitSource.version !== state.split.version || closedSplitSource(splitSource))
  ) {
    state.split.conflict = true;
    state.split.conflictVerified = true;
  }
  const sameWorkspace = renderedEpoch === state.workspaceEpoch;
  const navigationScroll = sameWorkspace
    ? ['.side-nav', '.mobile-more-sheet'].map((selector) => [
        selector,
        document.querySelector(selector)?.scrollTop || 0,
      ])
    : [];
  const retainedDrawer =
    keepTyped && sameWorkspace ? document.getElementById('issue-drawer') : null;
  // A repaint of the same story (a posted comment, a teammate's edit) keeps
  // the reader where they were instead of jumping the drawer to the top.
  const drawerBefore = document.getElementById('issue-drawer');
  const drawerScroll =
    sameWorkspace && drawerBefore?.arcIssueId === state.openIssue ? drawerBefore.scrollTop : 0;
  const captured = sameWorkspace ? captureFocus() : null;
  const typed = keepTyped && sameWorkspace ? typedFields() : [];
  const expanded =
    keepTyped && sameWorkspace
      ? [...document.querySelectorAll('details[id][open]')].map((details) => details.id)
      : [];
  const open = allStories().find((issue) => issue.id === state.openIssue);
  if (!open) state.issueEdit = null;
  else if (state.issueEdit?.id !== open.id) {
    state.issueEdit = {
      id: open.id,
      version: open.version,
      before: issueFields(open),
      dirty: false,
    };
  } else if (keepTyped && typed.some(([id]) => id.startsWith('issue-'))) {
    state.issueEdit.dirty = true;
  } else if (!state.issueEdit.dirty) {
    state.issueEdit = {
      id: open.id,
      version: open.version,
      before: issueFields(open),
      dirty: false,
    };
  }
  // Dialogs open over the page -- a form, the palette, the project picker --
  // are not part of the view, so a repaint keeps them. It closed the form
  // someone was halfway through whenever a teammate changed something.
  // A confirmation asks about the page it was raised on. Moving to another
  // page drops it, which answers it "no", rather than leaving "Start a new
  // claim?" floating over the Dashboard.
  const samePage = renderedView === state.view;
  const overlays =
    state.user && renderedEpoch === state.workspaceEpoch
      ? [...document.querySelectorAll('body > .modal-backdrop, body > .palette-backdrop')].filter(
          (overlay) => samePage || !overlay.classList.contains('confirmation-backdrop'),
        )
      : [];
  renderedEpoch = state.workspaceEpoch;
  renderedView = state.view;
  document.body.innerHTML = state.resetToken
    ? authTemplate('reset')
    : state.user
      ? state.inviteId
        ? invitationTemplate()
        : appTemplate()
      : authTemplate(authMode);
  bind();
  // Another page or project starts at the top, not where the last was scrolled to.
  if (!sameWorkspace || !samePage) {
    if (document.scrollingElement) document.scrollingElement.scrollTop = 0;
    document.querySelector('#workspace-content')?.scrollTo?.(0, 0);
  }
  showViewInAddress();
  restoreTyped(typed);
  const drawnDrawer = document.getElementById('issue-drawer');
  if (drawnDrawer) {
    if (retainedDrawer) {
      // A background update is not a fresh opening. Replaying the fade also
      // drops text contrast while someone is reading or typing.
      retainedDrawer.classList.add('is-retained');
      drawnDrawer.classList.add('is-retained');
    }
    drawnDrawer.arcSourceVersion = open?.version;
    drawnDrawer.arcIssueId = state.openIssue;
    if (
      retainedDrawer?.arcSourceVersion === open?.version &&
      drawerContent(retainedDrawer) === drawerContent(drawnDrawer)
    ) {
      // Bind the newly rendered shell first; the retained drawer already has
      // its own handlers. Rebinding it would duplicate posts and mutations.
      drawnDrawer.replaceWith(retainedDrawer);
    } else if (drawerScroll) drawnDrawer.scrollTop = drawerScroll;
  }
  bindOrganization(render);
  bindWorkspace(render);
  bindBusiness(render);
  bindCompany(render);
  for (const id of expanded) {
    const details = document.getElementById(id);
    if (details?.tagName === 'DETAILS') details.open = true;
  }
  for (const [selector, top] of navigationScroll) {
    const scroller = document.querySelector(selector);
    if (scroller) scroller.scrollTop = top;
  }
  if (state.issueEdit?.dirty) {
    document.querySelector('#issue-drawer')?.classList.add('has-unsaved');
    const status = document.querySelector('.drawer-save-state');
    if (status)
      status.textContent = state.issueEdit.conflict
        ? 'Story changed. Review the latest version below.'
        : state.issueEdit.version !== open?.version
          ? 'Story changed since you began editing'
          : 'Unsaved changes';
  }
  for (const overlay of overlays) {
    // Detaching/reinserting a retained dialog restarts its entry animation.
    // Background sync must not fade an already-open dialog (or its text) again.
    overlay.querySelector('.modal')?.classList.add('is-retained');
  }
  document.body.append(...overlays);
  refreshPastedImages();
  restoreFocus(captured);
  // A newly opened story takes focus, as a modal dialog must: otherwise Escape
  // and Tab acted on the card left behind it.
  const drawerNow = document.getElementById('issue-drawer');
  if (
    drawerNow &&
    drawerBefore?.arcIssueId !== state.openIssue &&
    !drawerNow.contains(document.activeElement)
  )
    drawerNow.focus({ preventScroll: true });
  paintToasts(); // The rewrite above removed them.
  loadPrivateAttachments(document, state.token);
  if (state.user) ensureOrganization();
  if (state.user) ensureBusiness();
  if (state.user) ensureCompany();
  if (state.user) ensureWorkspace();
};

const issueFields = (issue) => ({
  title: issue.title,
  description: issue.description || '',
  story_points: Number(issue.points) || 0,
  column: columnOf(issue).id,
  assignee_id: issue.assignee || null,
  priority: issue.priority || 'medium',
  epic_id: issue.epicId || null,
  labels: issue.labels || [],
  delivery_risk_reason: issue.deliveryRiskReason || null,
});

const updatePlanPreview = () => {
  const draft = document.createElement('div');
  draft.innerHTML = planTemplate();
  for (const selector of [
    '.plan-load',
    '.plan-fill',
    '.plan-summary',
    '#plan-metrics',
    '#plan-guard',
  ]) {
    const current = document.querySelector(selector);
    const replacement = draft.querySelector(selector);
    if (current && replacement) current.replaceWith(replacement);
  }
  document
    .querySelectorAll(
      '.plan-row [data-field], #planning-sprint, #planning-backlog, #discard-plan, #make-plan, #rebalance',
    )
    .forEach((control) => {
      control.disabled = state.applyingPlan || Boolean(state.plan?.retryPending);
    });
  bindPlanApproval();
};
const bindPlanApproval = () => {
  if (state.plan?.retryPending)
    document
      .querySelectorAll(
        '.plan-row [data-field], #planning-sprint, #planning-backlog, #discard-plan, #make-plan, #rebalance, #plan-overload-override',
      )
      .forEach((control) => {
        control.disabled = true;
      });
  document.querySelector('#plan-overload-override')?.addEventListener('change', (event) => {
    if (!state.plan) return;
    state.plan.allowOverCapacity = event.target.checked;
    persist();
    updatePlanPreview();
  });
  document.querySelector('#apply-plan')?.addEventListener('click', async () => {
    if (!state.plan || state.applyingPlan || state.planning) return;
    const proposal = state.plan;
    if (!proposal.revision) {
      proposal.staleReason = 'Refresh this saved draft before assigning work.';
      updatePlanPreview();
      return;
    }
    const review = reviewPlan(proposal);
    if (
      !proposal.retryPending &&
      (review.invalid || review.staleReason || (review.needsOverride && !review.allowOverCapacity))
    )
      return;
    const here = workspaceContext();
    const rows = review.assignments.map((row) => ({
      issue_id: row.issue_id,
      story_points: row.story_points,
      assignee_id: row.assignee_id,
      expected_version: row.expected_version,
    }));
    const cleared = proposal.rebalance
      ? proposal.unplanned.map((row) => ({
          issue_id: row.issue_id,
          assignee_id: null,
          expected_version: row.expected_version,
        }))
      : [];
    state.applyingPlan = true;
    proposal.approvalRequest ||= {
      operation_id: crypto.randomUUID(),
      revision: proposal.revision,
      assignments: [...rows, ...cleared],
      suggestions: proposal.assignments.map((row) => ({
        issue_id: row.issue_id,
        story_points: row.story_points,
        assignee_id: row.assignee_id,
        confidence: row.confidence || 'low',
      })),
      allow_over_capacity: Boolean(proposal.allowOverCapacity),
    };
    persist();
    updatePlanPreview();
    try {
      await apiRequest(
        `/projects/${state.project.id}/sprints/${proposal.sprint_id}/plan/apply`,
        {
          method: 'POST',
          body: JSON.stringify(proposal.approvalRequest),
        },
        state.token,
      );
      if (!here() || state.plan !== proposal) return;
      state.plan = null;
      state.view = proposal.sprint_id === activeSprint().id ? 'work' : 'sprints';
      commit();
      notify(
        `${rows.length} ${rows.length === 1 ? 'story' : 'stories'} assigned${cleared.length ? `, ${cleared.length} left without an owner.` : '.'}`,
      );
    } catch (error) {
      if (!here() || state.plan !== proposal) return;
      proposal.retryPending = Boolean(error.retryable);
      if (!error.retryable) delete proposal.approvalRequest;
      if (/out of date|story.*changed|stories.*changed/i.test(error.message))
        proposal.staleReason = error.message;
      notify(error.message || 'Could not apply the plan.');
      await syncProjectFromApi();
    } finally {
      if (here()) {
        state.applyingPlan = false;
        persist();
        render({ keepTyped: true });
      }
    }
  });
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

// A story the server just returned, put where the board shows it, so a save
// is visible at once rather than after the project refetch (seconds on Render).
const placeStory = (raw) => {
  if (!raw?.id) return;
  const before = allStories().find((item) => item.id === raw.id);
  // Counted only by the list read: keep what the board already knew.
  const story = {
    ...toIssue(raw),
    commentCount: raw.comment_count ?? before?.commentCount ?? 0,
    risk: raw.risk ?? before?.risk ?? null,
  };
  const onBoard = state.issues.some((item) => item.id === story.id);
  state.issues = state.issues.filter((item) => item.id !== story.id);
  state.backlog = state.backlog.filter((item) => item.id !== story.id);
  if (!story.sprintId) state.backlog.push(story);
  else if (onBoard || story.sprintId === activeSprint()?.id) state.issues.push(story);
};
const commit = () => {
  persist();
  render();
  syncProjectsFromApi();
  syncProjectFromApi();
};
const openPalette = () => {
  if (document.querySelector('#palette')) return;
  const opener = document.activeElement;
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
    logout: () => requestSignOut(),
    logoutEverywhere: () => requestSignOut({ everywhere: true }),
    ask: (question = '') => {
      state.askOpen = true;
      if (question) askAssistant(question);
      else render();
    },
    openPerson: (id) => {
      state.view = 'team';
      persist();
      render();
      const row = document.querySelector(`[data-member="${CSS.escape(id)}"]`);
      row?.scrollIntoView?.({ block: 'center' });
      row?.setAttribute('tabindex', '-1');
      row?.focus();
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
  const close = () => {
    clearTimeout(searching);
    backdrop.remove();
    releaseFocus();
  };
  const releaseFocus = trapModalFocus(backdrop, { opener, initial: input, dismiss: close });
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

const reflectConnection = () =>
  document.body.classList.toggle('offline', navigator.onLine === false);
window.addEventListener('online', reflectConnection);
window.addEventListener('offline', reflectConnection);
reflectConnection();

const projectPicker = () => {
  if (document.querySelector('#project-picker')) return;
  const opener = document.activeElement;
  document.body.insertAdjacentHTML(
    'beforeend',
    `<div class="modal-backdrop" id="project-picker"><div class="modal" role="dialog" aria-modal="true" aria-labelledby="project-picker-title"><p class="eyebrow">Workspace</p><h2 id="project-picker-title">Switch workspace</h2><p>Choose a workspace or create a new one.</p><div class="project-list" id="project-picker-list"></div><div id="project-picker-status" aria-live="polite" tabindex="-1"></div><div class="modal-actions"><button type="button" class="close" id="close-project-picker">Cancel</button><button type="button" class="button dark" id="new-project-from-picker">+ New workspace</button></div></div></div>`,
  );
  const backdrop = document.querySelector('#project-picker');
  const projectList = backdrop.querySelector('#project-picker-list');
  const projectStatus = backdrop.querySelector('#project-picker-status');
  let lastContent = '';
  const renderContent = () => {
    const focusedRetry = document.activeElement?.id === 'project-picker-retry';
    const projects = state.projects.length ? state.projects : state.project ? [state.project] : [];
    const content = JSON.stringify([
      projects.map(({ id, name, key }) => [id, name, key]),
      state.projectsLoaded,
      state.projectsLoading,
      state.projectsError,
    ]);
    if (content === lastContent) return;
    lastContent = content;
    const focusedProject = document.activeElement?.dataset?.projectId;
    projectList.innerHTML = projects
      .map(
        (project) =>
          `<button class="project-option ${project.id === state.project?.id ? 'selected' : ''}" data-project-id="${html(project.id)}"><span>${html(project.name)}</span><small>${html(project.key || 'PROJECT')}</small></button>`,
      )
      .join('');
    projectList.querySelectorAll('[data-project-id]').forEach(
      (button) =>
        (button.onclick = () => {
          useProject(button.dataset.projectId);
          close();
          commit();
        }),
    );
    if (focusedProject)
      [...projectList.querySelectorAll('[data-project-id]')]
        .find((button) => button.dataset.projectId === focusedProject)
        ?.focus();
    const hasSavedProjects = Boolean(projects.length);
    const status = state.projectsLoading
      ? `<p role="status">${hasSavedProjects ? 'Refreshing your workspace list… Your saved workspaces remain available.' : 'Loading your workspaces…'}</p>`
      : state.projectsError
        ? `<p role="alert">${html(state.projectsError)}${hasSavedProjects ? ' Your saved workspace list remains available.' : ''}</p><button type="button" class="button small" id="project-picker-retry">Retry</button>`
        : !state.projectsLoaded
          ? '<p role="status">Loading your workspaces…</p>'
          : !projects.length
            ? '<p class="subhead">No projects yet. Create a workspace to begin.</p>'
            : '';
    projectStatus.innerHTML = status;
    projectStatus.querySelector('#project-picker-retry')?.addEventListener('click', () => {
      const retry = projectStatus.querySelector('#project-picker-retry');
      retry.disabled = true;
      syncProjectsFromApi();
    });
    if (focusedRetry && !projectStatus.querySelector('#project-picker-retry'))
      projectStatus.focus();
  };
  const syncListener = () => renderContent();
  document.addEventListener(SYNCED, syncListener);
  renderContent();
  const close = () => {
    document.removeEventListener(SYNCED, syncListener);
    backdrop.remove();
    releaseFocus();
  };
  const releaseFocus = trapModalFocus(backdrop, {
    opener,
    initial: backdrop.querySelector('.selected') || backdrop.querySelector('button'),
    dismiss: close,
  });
  backdrop.onclick = (event) => {
    if (event.target === backdrop) close();
  };
  document.querySelector('#close-project-picker').onclick = close;
  document.querySelector('#new-project-from-picker').onclick = () => {
    close();
    modal('project');
  };
};
/** Open another of your projects, leaving nothing of the last one on screen. */
const useProject = (projectId) => {
  const project = state.projects.find((item) => item.id === projectId);
  if (!project || project.id === state.project?.id) return;
  resetWorkspace();
  state.project = project;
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
document.addEventListener('arc:open-action', async ({ detail: item }) => {
  const token = state.token;
  if (item.issue_id) return openStory(item.issue_id);
  if (item.project_id && item.project_id !== state.project?.id) {
    await syncProjectsFromApi();
    if (state.token !== token) return;
    if (!state.projects.some((project) => project.id === item.project_id)) {
      return notify('This workspace is no longer available to you.');
    }
    useProject(item.project_id);
  }
  state.view = item.view;
  state.inboxOpen = false;
  if (item.tab) {
    state.memoryTab = item.tab;
    state.reviewMember = state.user.id;
  }
  persist();
  render();
  if (item.project_id) await syncProjectFromApi();
});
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
const people = (selected, members = state.members) =>
  members
    .map(
      (member) =>
        `<option value="${member.id}"${member.id === selected ? ' selected' : ''}>${html(member.name)}</option>`,
    )
    .join('');

const triageFields = (item) => {
  const draft = item.draft || {
    title: item.title,
    description: item.body || '',
    story_points: 0,
    issue_type: item.source === 'sentry' ? 'bug' : 'story',
    acceptance: [],
  };
  return {
    title: draft.title.slice(0, 200),
    description: draft.description || '',
    story_points: String(draft.story_points || 0),
    issue_type: draft.issue_type,
    acceptance: (draft.acceptance || []).join('\n'),
  };
};
const reviewScopeKey = () =>
  state.user?.id && state.project?.id ? `${state.user.id}:${state.project.id}` : '';
const pushReviewDraft = (record, settledOperation) => {
  const scope = reviewScopeKey();
  if (!scope || !record || !state.token) return;
  const send = async () => {
    reviewSyncTimers.delete(`${scope}:${record.kind}:${record.entityId}`);
    if (reviewScopeKey() !== scope) return;
    try {
      await apiRequest(
        `/projects/${state.project.id}/review-drafts/${record.kind}/${record.entityId}`,
        {
          method: 'PUT',
          body: JSON.stringify({
            record,
            settled_operation: settledOperation || null,
          }),
        },
        state.token,
      );
    } catch {
      // The device copy remains authoritative until connectivity returns.
    }
  };
  const key = `${scope}:${record.kind}:${record.entityId}`;
  clearTimeout(reviewSyncTimers.get(key));
  if (record.request) send();
  else reviewSyncTimers.set(key, setTimeout(send, 350));
};
const discardReviewDraft = (record) => {
  if (!removeReviewDraft(journalScope(), record)) return false;
  if (state.token && state.project?.id)
    apiRequest(
      `/projects/${state.project.id}/review-drafts/${record.kind}/${record.entityId}?revision=${encodeURIComponent(record.revision)}`,
      { method: 'DELETE' },
      state.token,
    ).catch(() => {});
  return true;
};
const hydrateReviewDrafts = async () => {
  const scope = reviewScopeKey();
  if (!scope || hydratedReviewScope === scope || !state.token) return;
  hydratedReviewScope = scope;
  const context = workspaceContext();
  try {
    const records = await apiRequest(
      `/projects/${state.project.id}/review-drafts`,
      {},
      state.token,
    );
    if (!context() || reviewScopeKey() !== scope) return;
    const serverTimes = new Map(
      records.map((record) => [`${record.kind}:${record.entityId}`, record.updatedAt]),
    );
    records.forEach((record) => mergeReviewDraft(journalScope(), record));
    state.reviewDrafts = listReviewDrafts(journalScope());
    state.reviewDrafts.forEach(({ record }) => {
      const serverTime = serverTimes.get(`${record.kind}:${record.entityId}`) ?? -1;
      if (record.updatedAt > serverTime) pushReviewDraft(record);
    });
    render({ keepTyped: true });
  } catch {
    // A normal repaint must not turn a failed hydration into a request loop.
  }
};
const storeTriageReview = (options, fields, settledOperation) => {
  if (fields.title === undefined)
    fields = options.reviewRecord?.fields || triageFields(options.item);
  const saved = saveReviewDraft(
    journalScope(),
    {
      kind: 'triage',
      entityId: options.item.id,
      title: options.item.title,
      version:
        options.reviewVersion === undefined
          ? (options.item.version ?? null)
          : options.reviewVersion,
      source: options.item.source,
      url: options.item.url || '',
      fields,
      request: options.request || null,
      error: options.reviewRecord?.error || '',
    },
    { settledOperation },
  );
  if (saved.record) options.reviewRecord = saved.record;
  options.persistent = saved.persistent;
  options.blocked = Boolean(saved.blocked);
  if (saved.record) pushReviewDraft(saved.record, settledOperation);
  state.reviewDrafts = listReviewDrafts(journalScope());
};
const storeSplitReview = (split, settledOperation) => {
  const source = allStories().find((item) => item.id === split.issueId);
  const saved = saveReviewDraft(
    journalScope(),
    {
      kind: 'split',
      entityId: split.issueId,
      title: source?.title || split.reviewRecord?.title || 'Story split',
      version: split.version,
      parts: split.parts,
      keepOriginal: Boolean(split.keepOriginal),
      request: split.request || null,
    },
    { settledOperation },
  );
  if (saved.record) split.reviewRecord = saved.record;
  split.persistent = saved.persistent;
  split.blocked = Boolean(saved.blocked);
  if (saved.record) pushReviewDraft(saved.record, settledOperation);
  state.reviewDrafts = listReviewDrafts(journalScope());
};
const reviewParts = (record) => {
  const content =
    record.request ||
    (record.kind === 'split'
      ? { parts: record.parts }
      : { ...record.fields, acceptance: record.fields.acceptance.split('\n').filter(Boolean) });
  return (record.kind === 'split' ? content.parts : [content])
    .map(
      (part, index) =>
        `<section class="recovery-part"><h3>${record.kind === 'split' ? `${index + 1}. ` : ''}${html(part.title)}</h3><p>${html(part.story_points)} ${Number(part.story_points) === 1 ? 'point' : 'points'}${part.issue_type ? ` · ${html(part.issue_type)}` : ''}</p><div class="recovery-description">${html(part.description || 'No description')}</div>${part.acceptance?.length ? `<ul>${part.acceptance.map((text) => `<li>${html(text)}</li>`).join('')}</ul>` : ''}</section>`,
    )
    .join('');
};
let reviewOpening = 0;
const resumeReview = async (record) => {
  if (document.querySelector('#modal') || state.split?.applying) return;
  const mine = ++reviewOpening;
  if (record.request) return modal('recovery', { record, backlog: true });
  const here = workspaceContext();
  const stillCurrent = () =>
    getReviewDraft(journalScope(), record.kind, record.entityId)?.record.revision ===
    record.revision;
  try {
    if (record.kind === 'triage') {
      const waiting = await apiRequest(`/projects/${state.project.id}/triage`, {}, state.token);
      if (!here() || mine !== reviewOpening || document.querySelector('#modal')) return;
      if (!stillCurrent()) {
        render({ keepTyped: true });
        return notify('This review changed in another tab. Reopen its current draft.');
      }
      const item = waiting.find((item) => item.id === record.entityId);
      state.triage = waiting;
      modal('triage', {
        item: item || {
          id: record.entityId,
          title: record.title,
          version: record.version,
          source: record.source,
          url: record.url,
        },
        reviewRecord: record,
        reviewVersion: record.version,
        unavailable: !item,
        conflict: Boolean(item && (item.version ?? null) !== record.version),
        backlog: true,
      });
    } else {
      const source = await apiRequest(`/issues/${record.entityId}`, {}, state.token);
      if (!here() || mine !== reviewOpening) return;
      if (!stillCurrent()) {
        render({ keepTyped: true });
        return notify('This review changed in another tab. Reopen its current draft.');
      }
      if (source.project_id !== state.project.id)
        throw new Error('That story is not in this workspace.');
      const issue = toIssue(source);
      for (const key of ['issues', 'backlog', 'found'])
        state[key] = state[key].filter((item) => item.id !== issue.id);
      state.found.push(issue);
      state.openIssue = issue.id;
      state.view = inBacklog(issue) ? 'backlog' : 'work';
      const saved = getReviewDraft(journalScope(), record.kind, record.entityId);
      state.split = {
        issueId: issue.id,
        version: record.version,
        parts: structuredClone(record.parts),
        keepOriginal: record.keepOriginal,
        note: '',
        reviewRecord: record,
        persistent: Boolean(saved?.persistent),
        conflictVerified: true,
        conflict: issue.version !== record.version || closedSplitSource(issue),
      };
      render();
      document.querySelector('[data-split-field="title"]')?.focus();
    }
  } catch (error) {
    if (!here() || mine !== reviewOpening) return;
    if (here() && record.kind === 'split' && error.status === 404 && stillCurrent()) {
      return modal('savedReview', { record, backlog: true });
    }
    if (here())
      notify(error.message || 'Could not reopen that review. Your device draft is still here.');
  }
};

/** Everything personal to you, as a JSON file. */
const exportMyData = async () => {
  const token = state.token;
  const userId = state.user?.id;
  const sameAccount = () => state.token === token && state.user?.id === userId;
  try {
    const data = await apiRequest('/auth/me/export', {}, token);
    if (!sameAccount()) return;
    const link = document.createElement('a');
    link.href = URL.createObjectURL(
      new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }),
    );
    link.download = `arc-${localDay()}.json`;
    link.click();
    URL.revokeObjectURL(link.href);
  } catch (error) {
    if (!sameAccount()) return;
    notify(error.message || 'Could not export your data.');
  }
};

const MODALS = {
  triage: {
    sheet: true,
    sheetIcon: 'rule',
    title: 'Review incoming report',
    submit: 'Add to backlog',
    freezeOnSubmit: true,
    fields: ({ item, reviewRecord }) => {
      const draft = reviewRecord?.fields || triageFields(item);
      const sourceUrl = reviewSourceUrl(item.url);
      return `<p class="muted-note">From ${html(item.source === 'github' ? 'GitHub' : 'Sentry')}. Review the work, not just the alert.${!item.draft ? ' You can write the story yourself while the AI draft is pending.' : ''}</p>
        ${sourceUrl ? `<a class="triage-review-link" href="${html(sourceUrl)}" target="_blank" rel="noopener noreferrer">Open original report</a>` : ''}
        <label>Title<input name="title" maxlength="200" required value="${html(draft.title)}" /></label>
        <label>Description<textarea name="description" rows="5" maxlength="3800">${html(draft.description)}</textarea></label>
        <div class="sprint-date-fields"><label>Points<input name="story_points" type="number" min="0" max="100" step="1" required value="${html(draft.story_points)}" /></label><label>Type<select name="issue_type">${['story', 'bug', 'task', 'feature'].map((type) => `<option ${draft.issue_type === type ? 'selected' : ''}>${type}</option>`).join('')}</select></label></div>
        <label>Acceptance criteria<textarea name="acceptance" rows="4" maxlength="12000" placeholder="One criterion per line">${html(draft.acceptance)}</textarea></label>
        <p class="muted-note">The source link stays with the story. Nothing enters the backlog until you confirm.</p>`;
    },
    run: async (data, options) => {
      const here = workspaceContext();
      options.request ||= {
        operation_id: crypto.randomUUID(),
        expected_version: options.reviewVersion ?? options.item.version,
        title: data.title.trim(),
        description: data.description,
        story_points: Number(data.story_points),
        issue_type: data.issue_type,
        acceptance: data.acceptance
          .split('\n')
          .map((text) => text.trim())
          .filter(Boolean),
      };
      storeTriageReview(options, data);
      if (options.blocked) {
        delete options.request;
        throw new Error(
          'Another tab is confirming this review. Close it and check the saved result before making a new change.',
        );
      }
      const operationId = options.request.operation_id;
      try {
        const issue = await apiRequest(
          `/projects/${state.project.id}/triage/${options.item.id}/accept`,
          { method: 'POST', body: JSON.stringify(options.request) },
          state.token,
        );
        if (!here()) return;
        options.completed = true;
        if (options.reviewRecord) discardReviewDraft(options.reviewRecord);
        state.triage = state.triage.filter((item) => item.id !== options.item.id);
        return `${issue.title} is in the backlog.`;
      } catch (error) {
        if (!here()) throw error;
        if (!error.retryable && ![401, 403, 408].includes(error.status)) delete options.request;
        if ([404, 409].includes(error.status)) {
          try {
            const waiting = await apiRequest(
              `/projects/${state.project.id}/triage`,
              {},
              state.token,
            );
            if (!here()) throw error;
            const latest = waiting.find((item) => item.id === options.item.id);
            options.unavailable = !latest;
            options.conflict = Boolean(latest);
            if (latest) options.item = latest;
            state.triage = waiting;
          } catch {
            if (here()) options.unavailable = true;
          }
        }
        storeTriageReview(options, data, options.request ? undefined : operationId);
        if (error.retryable)
          error.message +=
            ' Retry this exact review safely; already-added stories will not be duplicated.';
        throw error;
      }
    },
  },
  recovery: {
    sheet: true,
    sheetIcon: 'rule',
    title: 'Confirm your saved review',
    submit: 'Check saved result / retry',
    fields: ({ record }) =>
      `<p class="muted-note">The previous save wasn’t confirmed. This checks the same operation; it does not create a new request.</p><p class="review-device-note">${record.kind === 'split' ? 'Story split' : 'Incoming report'} · ${html(record.title)}</p>${reviewParts(record)}${record.kind === 'split' ? `<p class="muted-note">${record.request.keep_original ? 'Keep the original story.' : 'Replace the original, preserving its history.'}</p>` : ''}`,
    run: async (_, options) => {
      const { record } = options;
      if (!record.request) return;
      const here = workspaceContext();
      const endpoint =
        record.kind === 'split'
          ? `issues/${record.entityId}/split/apply`
          : `triage/${record.entityId}/accept`;
      try {
        const result = await apiRequest(
          `/projects/${state.project.id}/${endpoint}`,
          { method: 'POST', body: JSON.stringify(record.request) },
          state.token,
        );
        if (!here()) return;
        if (
          record.kind === 'split'
            ? !Array.isArray(result?.issues) ||
              result.operation_id !== record.request.operation_id ||
              result.original_id !== record.entityId ||
              result.kept_original !== record.request.keep_original ||
              result.issues.length !== record.request.parts.length ||
              result.issues.some((issue) => issue.project_id !== state.project.id)
            : typeof result?.title !== 'string' ||
              typeof result?.id !== 'string' ||
              result.project_id !== state.project.id
        )
          throw Object.assign(
            new Error('The saved result could not be verified. Retry this same review.'),
            { retryable: true },
          );
        discardReviewDraft(record);
        if (record.kind === 'triage')
          state.triage = state.triage.filter((item) => item.id !== record.entityId);
        return record.kind === 'split'
          ? `${result.issues.length} replacement stories confirmed. No duplicate split was created.`
          : `${result.title} is in the backlog. No duplicate story was created.`;
      } catch (error) {
        if (here() && !error.retryable && ![401, 403, 408].includes(error.status)) {
          const saved = saveReviewDraft(
            journalScope(),
            {
              ...record,
              request: null,
              error: error.message,
            },
            { settledOperation: record.request.operation_id },
          );
          if (saved.record) options.record = saved.record;
          error.message += ' Close this check and continue your saved review to resolve it.';
        }
        throw error;
      }
    },
  },
  savedReview: {
    sheet: true,
    sheetIcon: 'rule',
    title: 'Your saved review',
    submit: 'Done',
    fields: ({ record }) =>
      `<p class="muted-note">The source story is no longer available. Your review is preserved below so you can select and copy the work. It cannot be applied to a missing story.</p><p class="review-device-note">${html(record.title)}</p>${reviewParts(record)}`,
    run: async () => undefined,
  },
  account: {
    className: 'account-modal',
    eyebrow: 'Your account',
    title: 'Account',
    blurb: 'Manage notifications, security, and active sessions.',
    submit: 'Save',
    fields: () => `
      <section class="account-section" aria-labelledby="account-email-heading">
        <div class="account-section-head"><div><p class="account-section-title" id="account-email-heading">Email notifications</p><p>Choose what reaches your inbox.</p></div></div>
        <label class="check account-check"><input type="checkbox" name="email_notifications"${state.user?.email_notifications === false ? '' : ' checked'} /><span><b>Assignments and reminders</b><small>Email me when work is assigned to me or my journal needs an update.</small></span></label>
        <label class="account-field"><span>Activity summary</span><select name="digest">${[
          ['off', 'Never'],
          ['daily', 'Every weekday morning'],
          ['weekly', 'Every Monday morning'],
        ]
          .map(
            ([value, label]) =>
              `<option value="${value}"${(state.user?.digest || 'off') === value ? ' selected' : ''}>${label}</option>`,
          )
          .join('')}</select></label>
      </section>
      <section class="two-factor account-section" aria-label="Two-step sign-in">
        <div class="account-section-head"><div><p class="account-section-title">Two-step sign-in</p><p>${
          state.user?.two_factor
            ? 'Your account asks for an authenticator code when you sign in.'
            : 'Add an authenticator code after your password for extra security.'
        }</p></div><span class="account-status ${state.user?.two_factor ? 'on' : ''}">${state.user?.two_factor ? 'On' : 'Off'}</span></div>
        <div id="two-factor-area">${
          state.user?.two_factor
            ? '<button type="button" class="button" id="two-factor-off">Turn off</button>'
            : '<button type="button" class="button" id="two-factor-on">Turn on</button>'
        }</div>
      </section>
      <section class="account-section account-utilities" aria-labelledby="account-utilities-heading">
        <div class="account-section-head"><div><p class="account-section-title" id="account-utilities-heading">Data and sessions</p><p>Export your information or manage where you are signed in.</p></div></div>
        <div class="account-actions">
          <button type="button" class="button" id="export-data">${icon('download', 16)}Export my data</button>
          <a class="button" href="${apiUrl('/docs')}" target="_blank" rel="noopener">API docs</a>
          <button type="button" class="button" id="logout">Sign out</button>
          <button type="button" class="button" id="logout-everywhere" title="Every browser and device this account is signed in on">Sign out everywhere</button>
        </div>
      </section>
      <details class="danger-zone">
        <summary><span>Delete account</span><small>Permanently remove your personal data</small></summary>
        <p>Your journal, goals, reviews and leave are erased. Stories you finished stay with the team. A project you own with other people in it has to be handed over first.</p>
        <label>Your password<input type="password" id="delete-password" autocomplete="current-password" /></label>
        <button type="button" class="button danger" id="delete-account">Delete my account for good</button>
      </details>`,
    run: async (data) => {
      const token = state.token;
      const saved = await apiRequest(
        '/auth/me',
        {
          method: 'PATCH',
          body: JSON.stringify({
            email_notifications: Boolean(data.email_notifications),
            digest: data.digest,
          }),
        },
        token,
      );
      if (state.token !== token) return;
      state.user = { ...state.user, ...saved };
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
          const appLink = safeAuthenticatorUrl(setup.link);
          area.innerHTML = `<ol class="two-factor-steps">
            <li>In your authenticator app, add an account with this key${appLink ? ` -- or, on your phone, <a href="${html(appLink)}">open it in the app</a>` : ''}.<code class="two-factor-key">${html(key)}</code></li>
            <li><label>Then the code it shows<input id="two-factor-code" autocomplete="one-time-code" inputmode="numeric" maxlength="6" placeholder="123456" /></label></li>
            <li><label>Confirm your password<input type="password" id="two-factor-password" autocomplete="current-password" /></label></li>
          </ol><button type="button" class="button dark" id="two-factor-confirm">Turn on</button>`;
          document.querySelector('#two-factor-confirm').onclick = async () => {
            try {
              const { recovery_codes: codes } = await apiRequest(
                '/auth/2fa/enable',
                {
                  method: 'POST',
                  body: JSON.stringify({
                    code: document.querySelector('#two-factor-code').value,
                    password: document.querySelector('#two-factor-password').value,
                  }),
                },
                state.token,
              );
              state.user = { ...state.user, two_factor: true };
              persist();
              area.innerHTML = `<p><b>It is on.</b> Keep these recovery codes somewhere safe: each signs you in once if your phone is lost. They are not shown again.</p><ul class="recovery-codes">${codes.map((code) => `<li><code>${html(code)}</code></li>`).join('')}</ul><a class="button" download="arc-recovery-codes.txt" href="data:text/plain;charset=utf-8,${encodeURIComponent(codes.join('\n'))}">Download them</a>`;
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
        requestSignOut();
      };
      document.querySelector('#logout-everywhere').onclick = () => {
        requestSignOut({ everywhere: true });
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
          !(await confirmAction({
            title: 'Delete your account?',
            description: 'Everything personal to you is deleted. This cannot be undone.',
            confirmLabel: 'Delete account',
            danger: true,
          }))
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
          clearSession();
          render();
          notify('Your account has been deleted.');
        } catch (failure) {
          error.textContent = failure.message || 'Could not delete your account.';
        }
      };
    },
  },
  project: {
    eyebrow: 'New workspace',
    title: 'Create a workspace',
    blurb: 'You become its team lead automatically.',
    submit: 'Create workspace',
    fields: () => `
      <label>Workspace name<input name="name" required maxlength="120" pattern=".*\\S.*" title="Enter a workspace name containing more than spaces" placeholder="Atlas launch" /></label>
      <label>Workspace key<input name="key" required minlength="2" maxlength="10" pattern="[A-Za-z0-9]{2,10}" title="Use 2–10 letters or numbers" aria-describedby="project-key-hint" autocapitalize="characters" spellcheck="false" placeholder="KEY" /></label>
      <p class="muted-note" id="project-key-hint">2–10 letters or numbers, suggested from the name. It becomes the prefix of your story keys, such as KEY-1.</p>
      <button type="button" class="link-quiet" id="open-demo">or open a demo workspace to look around</button>`,
    run: async (data) => {
      const here = workspaceContext();
      const project = await apiRequest(
        '/projects',
        {
          method: 'POST',
          body: JSON.stringify({
            name: data.name,
            key: data.key.toUpperCase(),
            ...(isOrgAdmin() && state.project?.organization_id
              ? { organization_id: state.project.organization_id }
              : {}),
            // Where this browser is: the best first guess at where the team works.
            timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
          }),
        },
        state.token,
      );
      if (!here()) return;
      resetWorkspace();
      state.project = project;
      return `${state.project.name} created. You are project lead.`;
    },
    bind: (close) => {
      // Suggest a key from the name (initials, or the first letters of one word) until the user types their own.
      const name = document.querySelector('#modal-form [name="name"]');
      const key = document.querySelector('#modal-form [name="key"]');
      let typed = false;
      key?.addEventListener('input', () => (typed = Boolean(key.value)));
      name?.addEventListener('input', () => {
        if (typed) return;
        const words = name.value.toUpperCase().match(/[A-Z0-9]+/g) || [];
        key.value = (
          words.length > 1 ? words.map((word) => word[0]).join('') : words[0] || ''
        ).slice(0, 4);
      });
      document.querySelector('#open-demo').onclick = async (event) => {
        const here = workspaceContext();
        event.target.disabled = true;
        event.target.textContent = 'Building it…';
        try {
          const project = await apiRequest('/projects/demo', { method: 'POST' }, state.token);
          if (!here()) return;
          resetWorkspace();
          state.project = project;
          close();
          commit();
          notify('A demo team, sprint and history to look around.');
        } catch (error) {
          if (!here()) return;
          document.querySelector('#modal-error').textContent =
            error.message || 'Could not open the demo.';
          event.target.disabled = false;
          event.target.textContent = 'or open a demo workspace to look around';
        }
      };
    },
  },
  sprint: {
    freezeOnSubmit: true,
    eyebrow: 'Sprint planning',
    title: 'Make room for what matters',
    blurb: 'Set a clear goal, choose the dates, and decide how much work to commit to.',
    submit: 'Create sprint',
    fields: (options) => `
      <label>Sprint name<input name="name" required maxlength="120" value="${html(options.name)}" /></label>
      <label>Goal<textarea name="goal" maxlength="200" rows="2" placeholder="What should be different when this sprint ends?"></textarea></label>
      <div class="sprint-date-fields"><label>Starts<input name="start_date" type="date" required value="${options.start}" /></label><label>Ends<input name="end_date" type="date" required min="${options.start}" value="${options.end}" /></label></div>
      <label>Commitment (story points)<input name="committed_story_points" type="number" required min="1" step="1" value="${options.commitment}" /></label>
      <p class="subhead">You can review capacity and assign work after creating the sprint.</p>`,
    bind: () => {
      const start = document.querySelector('[name="start_date"]');
      const end = document.querySelector('[name="end_date"]');
      start.onchange = () => {
        end.min = start.value;
      };
    },
    run: async (data, options) => {
      const here = workspaceContext();
      // Inputs are frozen after an uncertain save. Use the captured request on
      // retry because disabled form controls are intentionally absent from
      // FormData.
      const source = options.request || data;
      const name = String(source.name || '').trim();
      if (!name) throw new Error('Give this sprint a name.');
      if (source.end_date < source.start_date)
        throw new Error('The end date must be on or after the start date.');
      const days = (Date.parse(source.end_date) - Date.parse(source.start_date)) / 86400000 + 1;
      if (days > 90) throw new Error('Keep this sprint within 90 days.');
      options.request ||= {
        ...source,
        name,
        goal: String(source.goal || '').trim(),
        committed_story_points: Number(source.committed_story_points),
        operation_id: crypto.randomUUID(),
      };
      let sprint;
      try {
        sprint = await apiRequest(
          `/projects/${state.project.id}/sprints`,
          {
            method: 'POST',
            body: JSON.stringify(options.request),
          },
          state.token,
        );
      } catch (error) {
        if (!error.retryable) options.request = null;
        throw error;
      }
      options.request = null;
      if (!here()) return;
      state.sprints = state.sprints.filter((item) => item.id !== sprint.id);
      state.sprints.unshift({
        ...sprint,
        start: sprint.start_date,
        end: sprint.end_date,
        commitment: sprint.committed_story_points,
        status: sprintStatus(sprint.start_date, sprint.end_date),
      });
      state.planningSprintId = sprint.id;
      return `${sprint.name} created. Review capacity in Plan sprint.`;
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
      ${
        isManager()
          ? `<label>With<select name="member_id">${people(
              options.member || state.reviewMember || state.user?.id,
              state.members.filter((member) => canReview(member.id)),
            )}</select></label>`
          : `<input type="hidden" name="member_id" value="${state.user?.id}" />`
      }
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
      ${state.project?.access_policy === 2 && !isOrgAdmin() ? `<input name="member_id" type="hidden" value="${html(state.user?.id)}" /><p class="muted-note">Request your own leave. It changes capacity only after your manager approves it.</p>` : `<label>Person<select name="member_id"><option value="">Everyone (a team holiday)</option>${people(state.user?.id)}</select></label>${state.project?.access_policy === 2 ? '<p class="muted-note">As an organization admin you book this directly; it skips leave approval.</p>' : ''}`}
      <label>First day<input name="start_date" type="date" required value="${start}" /></label>
      <label>Last day<input name="end_date" type="date" required value="${start}" /></label>
      <label class="check"><input type="checkbox" name="half_day" /> Only half of the first day</label>
      <label>Reason<input name="reason" maxlength="120" placeholder="Annual leave" /></label>`;
    },
    run: async (data) => {
      const request = state.project?.access_policy === 2 && !isOrgAdmin();
      const organization = state.organizations?.find(
        (item) => item.id === state.project?.organization_id,
      );
      if (request && organization?.leave_requests_enabled === false)
        throw new Error(
          'Leave requests are not enabled. Ask an organization admin to configure the policy.',
        );
      const saved = await apiRequest(
        `/projects/${state.project.id}/${request ? 'leave-requests' : 'holidays'}`,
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
      if (request) return 'Leave requested. Your manager will review it before capacity changes.';
      // Counted at once: the reload that follows took seconds on a slow server,
      // while the toast already said capacity had changed.
      if (saved?.id)
        state.holidays = [...(state.holidays || []).filter((item) => item.id !== saved.id), saved];
      if (!data.member_id) return 'Team holiday booked. Everyone’s capacity updated.';
      return data.half_day
        ? 'Half day booked. Capacity updated.'
        : 'Leave booked. Capacity updated.';
    },
  },
  appreciation: {
    eyebrow: 'Recognition',
    title: 'Appreciate a teammate',
    blurb:
      'Be specific about the impact. It stays private until the recipient chooses to share it.',
    submit: 'Send appreciation',
    fields: (options = {}) =>
      `<input type="hidden" name="member_id" value="${html(options.member || '')}" /><label>What stood out<select name="kind"><option value="impact">Impact</option><option value="craft">Craft</option><option value="collaboration">Collaboration</option></select></label><label>Your appreciation<textarea name="message" required maxlength="600" rows="4" placeholder="What did they do, and why did it matter?"></textarea></label>`,
    run: async (data) => {
      await apiRequest(
        `/projects/${state.project.id}/recognitions`,
        { method: 'POST', body: JSON.stringify(data) },
        state.token,
      );
      return 'Appreciation sent privately to your teammate.';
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
      <label>…or paste it<textarea name="csv" placeholder="Summary,Status,Story Points,Assignee,Labels"></textarea></label>`,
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
        ${
          state.epics.length
            ? `<label class="pill-field">${icon('category', 18)}<span class="sr-only">Epic</span><select name="epic_id" aria-label="Epic"><option value="">No epic</option>${state.epics.map((epic) => `<option value="${html(epic.id)}">${html(epic.name)}</option>`).join('')}</select></label>`
            : ''
        }
        <label class="pill-field type"><span>Issue type:</span><select name="issue_type" aria-label="Type"><option value="story">User story</option><option value="feature">Feature</option><option value="task">Task</option><option value="bug">Bug</option></select></label>
        <label class="pill-field">${icon('person', 18)}<span class="sr-only">Assignee</span><select name="assignee_id" aria-label="Assignee"><option value="">Let the planner decide</option>${people()}</select></label>
        <label class="pill-field"><span>Priority:</span><select name="priority" aria-label="Priority"><option value="high">High</option><option value="medium" selected>Medium</option><option value="low">Low</option></select></label>
      </div>
      <label class="caps">Story title<input name="title" required placeholder="Rebuild the checkout form" /></label>
      <section class="copilot">
        <p class="copilot-head"><i class="dot"></i>AI estimation &amp; complexity copilot</p>
        <div class="copilot-main"><p><strong id="points-shown">–</strong><span>Story points</span></p><button type="button" class="ai-inline" id="write-story">${spark(13)}Write the rest from the title</button></div>
        <p class="ai-note" id="write-note" role="status">Type the title, and the model drafts the description, the acceptance criteria and an estimate from it.</p>
        <div id="owner-suggestions" class="owner-suggestions" aria-live="polite"></div>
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
      const created = await apiRequest(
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
            epic_id: data.epic_id || null,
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
      placeStory(created);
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
      const form = document.querySelector('#modal-form');
      const fields = form.elements;
      const here = workspaceContext();
      // The pills and the figure follow the points field, whoever set it.
      const shown = document.querySelector('#points-shown');
      const showPoints = () => {
        const points = Number(fields.story_points.value) || 0;
        shown.textContent = points || '–';
        form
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
        if (button.disabled || !here() || !form.isConnected) return;
        const idea = fields.title.value.trim();
        if (!idea) {
          note.textContent = 'Type a line about it first.';
          return;
        }
        button.disabled = true;
        const before = Object.fromEntries(new FormData(form));
        note.textContent = 'Writing…';
        try {
          const draft = await apiRequest(
            `/projects/${state.project.id}/stories/draft`,
            { method: 'POST', body: JSON.stringify({ idea }) },
            state.token,
          );
          if (!here() || !form.isConnected) return;
          if (
            ['title', 'description', 'checklist', 'story_points', 'issue_type'].some(
              (key) => fields[key].value !== before[key],
            )
          ) {
            note.textContent =
              'You kept editing, so your changes were left intact. Request a fresh draft when you’re ready.';
            return;
          }
          if (draft.generated_by === 'rules') {
            note.textContent =
              'Writing a story needs a model, and none answered. Nothing was written. Try again.';
            return;
          }
          fields.title.value = draft.title;
          fields.description.value = draft.description;
          // Acceptance criteria become the checklist, ticked off as they are met.
          fields.checklist.value = draft.acceptance.join('\n');
          if (draft.story_points) fields.story_points.value = draft.story_points;
          showPoints();
          fields.issue_type.value = draft.issue_type;
          const suggestions = form.querySelector('#owner-suggestions');
          const skills = (draft.required_skills || [])
            .map((skill) => `<span>${html(skill)}</span>`)
            .join('');
          const owners = (draft.owner_candidates || [])
            .map(
              (candidate) =>
                `<button type="button" data-owner-candidate="${html(candidate.member_id)}"><b>${html(candidate.member_name)}</b><em>${html(candidate.confidence)} confidence</em><small>${html(candidate.reason)}</small>${(candidate.evidence || []).map((item) => `<i>${html(item)}</i>`).join('')}</button>`,
            )
            .join('');
          suggestions.innerHTML = `${skills ? `<p class="owner-skills"><b>Skills needed</b>${skills}</p>` : ''}${draft.skill_gap ? `<p class="owner-gap"><b>Skill gap</b> ${html(draft.skill_gap)}</p>` : ''}${owners ? `<p class="owner-heading"><b>Best owner matches</b><span>Pick one, or leave it for sprint planning.</span></p><div class="owner-candidates">${owners}</div>` : ''}${(draft.risks || []).length ? `<details><summary>Scope and delivery risks</summary><ul>${draft.risks.map((risk) => `<li>${html(risk)}</li>`).join('')}</ul></details>` : ''}`;
          if ((draft.estimate_evidence || []).length)
            suggestions.insertAdjacentHTML(
              'beforeend',
              `<details><summary>Why this estimate?</summary><ul>${draft.estimate_evidence.map((item) => `<li>${html(item)}</li>`).join('')}</ul></details>`,
            );
          suggestions.querySelectorAll('[data-owner-candidate]').forEach((candidate) => {
            candidate.onclick = () => {
              fields.assignee_id.value = candidate.dataset.ownerCandidate;
              suggestions
                .querySelectorAll('[data-owner-candidate]')
                .forEach((item) => item.classList.toggle('selected', item === candidate));
            };
          });
          note.textContent = `Written by ${draft.generated_by}. Change anything before adding it.`;
        } catch (error) {
          if (here() && form.isConnected) note.textContent = error.message || 'That did not work.';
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
      'Paste permitted notes. Arc separates explicit decisions, follow-ups and draft stories; nothing is shared or added automatically.',
    submit: 'Read the notes',
    fields: () =>
      '<label>Meeting type<select name="context"><option value="team">Team meeting</option><option value="private_1on1">Private 1-on-1</option></select></label><p class="muted-note">Private 1-on-1 output stays in this review. Arc excludes personal coaching and sensitive discussion from team work proposals.</p><label>Notes<textarea name="notes" rows="10" required maxlength="20000" placeholder="Refinement, 26 Sept: support wants failed webhooks retried…"></textarea></label>',
    run: async (data) => {
      const here = workspaceContext();
      const drafts = await apiRequest(
        `/projects/${state.project.id}/stories/from-notes`,
        {
          method: 'POST',
          body: JSON.stringify({ notes: data.notes, context: data.context || 'team' }),
        },
        state.token,
      );
      if (!here()) return;
      state.fromNotes = { data: drafts };
      state.view = 'backlog';
      const found =
        drafts.stories.length + (drafts.decisions || []).length + (drafts.follow_ups || []).length;
      return found
        ? `${found} review ${found === 1 ? 'item' : 'items'} found. Nothing has been applied.`
        : drafts.note || 'Nothing to add.';
    },
  },
  closeSprint: {
    freezeOnSubmit: true,
    eyebrow: 'End of sprint',
    title: 'Close this sprint',
    blurb: 'Unfinished stories move to the selected sprint or return to the backlog.',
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
        <option value="">Return to the backlog</option>
        ${others.map((sprint) => `<option value="${sprint.id}">${html(sprint.name)}</option>`).join('')}
      </select></label>`;
    },
    run: async (data, options) => {
      const here = workspaceContext();
      options.request ||= {
        carry_over_to: data.carry_over_to || null,
        operation_id: crypto.randomUUID(),
      };
      let report;
      try {
        report = await apiRequest(
          `/projects/${state.project.id}/sprints/${options.sprintId}/close`,
          { method: 'POST', body: JSON.stringify(options.request) },
          state.token,
        );
      } catch (error) {
        if (!error.retryable) options.request = null;
        throw error;
      }
      options.request = null;
      // Straight on to looking back at it, while it is fresh.
      if (!here()) return;
      setTimeout(() => {
        if (here()) openRetro(options.sprintId);
      });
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
      options.expectedVersion = sprint.version ?? 1;
      return `
      <label>Name<input name="name" required value="${html(sprint.name || '')}" /></label>
      <label>Goal<input name="goal" maxlength="200" value="${html(sprint.goal || '')}" /></label>
      <label>First day<input name="start_date" type="date" required value="${sprint.start || ''}" /></label>
      <label>Last day<input name="end_date" type="date" required value="${sprint.end || ''}" /></label>
      <label>Committed points<input name="committed_story_points" type="number" min="1" required value="${sprint.commitment || 20}" /></label><section id="sprint-edit-conflict" role="status" hidden></section>`;
    },
    run: async (data, options) => {
      const here = workspaceContext();
      const token = state.token;
      const path = `/projects/${state.project.id}/sprints/${options.sprintId}`;
      const panel = document.querySelector('#sprint-edit-conflict');
      try {
        await apiRequest(
          path,
          {
            method: 'PATCH',
            body: JSON.stringify({
              ...data,
              expected_version: options.expectedVersion,
              committed_story_points: Number(data.committed_story_points),
            }),
          },
          token,
        );
      } catch (error) {
        if (error.status !== 409 || !here() || !panel?.isConnected) throw error;
        let latest;
        try {
          latest = await apiRequest(path, {}, token);
        } catch {
          throw new Error(
            'The sprint changed, but its latest version could not be loaded. Your draft is preserved. Try Save again to reload the review.',
          );
        }
        if (!here() || !panel.isConnected) throw error;
        panel.hidden = false;
        panel.innerHTML = `<h3>Latest saved sprint</h3><p>${html(latest.name)}</p><p>${html(latest.goal || 'No goal')}</p><p>${html(latest.start_date)} – ${html(latest.end_date)} · ${Number(latest.committed_story_points)} points</p>${latest.closed_at ? '<p>This sprint is closed and cannot be edited.</p>' : '<p>Your draft is preserved. Review these values before choosing to save your draft over this version.</p><button type="button" class="button small" id="sprint-keep-draft">Keep my draft on this version</button>'}`;
        panel.querySelector('#sprint-keep-draft')?.addEventListener('click', () => {
          if (!here() || !panel.isConnected) return;
          options.expectedVersion = latest.version;
          panel.hidden = true;
          const message = document.querySelector('#modal-error');
          if (message)
            message.textContent = 'Latest version reviewed. Choose Save to apply your draft.';
          panel.closest('form')?.querySelector('[type="submit"]')?.focus();
        });
        throw new Error(
          'The sprint changed. Your draft is safe; review the latest saved sprint below.',
        );
      }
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
    blurb: 'We email them a link to join. You can also copy the link and send it yourself.',
    submit: 'Send invite',
    fields: () => `
      <label>Work email<input name="email" type="email" required placeholder="teammate@company.com" /></label>`,
    run: async (data) => {
      const invitation = await apiRequest(
        `/projects/${state.project.id}/invitations`,
        { method: 'POST', body: JSON.stringify({ email: data.email }) },
        state.token,
      );
      state.invites.push(invitation);
      // The email may never arrive (no mail server, a spam folder), so the
      // link itself is handed over too.
      const copied = await navigator.clipboard
        ?.writeText(`${location.origin}${invitation.acceptance_path}`)
        .then(
          () => true,
          () => false,
        );
      return copied
        ? `Invitation created for ${data.email}. We’ll email them the link; it’s copied too, in case the email doesn’t arrive.`
        : `Invitation created for ${data.email}. We’ll email them the link; you can also copy it from Members & Capacity.`;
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
    fetch(apiUrl(path), {
      method: 'DELETE',
      credentials: 'include',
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
  const here = workspaceContext();
  const storyId = state.openIssue;
  pasteImageUpload(event, {
    here: () => here() && state.openIssue === storyId,
    projectId: state.project?.id,
    token: state.token,
  });
};
const modal = (type, options = {}) => {
  const spec = MODALS[type];
  if (!spec) return;
  if (type === 'triage') {
    options.reviewRecord ||= getReviewDraft(journalScope(), 'triage', options.item.id)?.record;
    if (options.reviewRecord?.request)
      return modal('recovery', { record: options.reviewRecord, backlog: true });
    options.reviewVersion = options.reviewRecord
      ? options.reviewRecord.version
      : options.item.version;
    options.conflict ||= Boolean(
      options.reviewRecord && options.reviewRecord.version !== (options.item.version ?? null),
    );
  }
  if (['triage', 'recovery', 'savedReview'].includes(type))
    state.activeReview = {
      kind: type === 'triage' ? 'triage' : options.record.kind,
      entityId: type === 'triage' ? options.item.id : options.record.entityId,
    };
  const opener = document.activeElement;
  const token = state.token;
  // Project creation deliberately changes workspace; account edits are global.
  const here = ['project', 'account'].includes(type)
    ? () => state.token === token
    : workspaceContext();
  const sheetContext = ['recovery', 'savedReview'].includes(type)
    ? 'Saved review'
    : state.sprints.length && !options.backlog
      ? activeSprint().name
      : 'Backlog';
  document.body.insertAdjacentHTML(
    'beforeend',
    spec.sheet
      ? // A side sheet: a header, the form scrolling under it, and its actions pinned below.
        `<div class="modal-backdrop sheet" id="modal"><div class="modal" role="dialog" aria-modal="true" aria-label="${spec.title}"><div class="sheet-head"><i class="tile mint">${icon(spec.sheetIcon || 'add', 20)}</i><div><h2>${spec.title}${spec.tag ? `<span class="tag mint">${spec.tag}</span>` : ''}</h2><p>${html(state.project?.name || '')} · ${html(sheetContext)}</p></div><button type="button" class="icon-button" id="close-sheet" aria-label="Close">${icon('close', 20)}</button></div><form class="form-grid" id="modal-form"><div class="sheet-body">${spec.fields(options)}<p class="modal-error" id="modal-error"></p></div><div class="modal-actions"><button type="button" class="close" id="close-modal">Cancel</button><button type="submit" class="button dark">${spec.submitLabel?.(options) || spec.submit}</button></div></form></div></div>`
      : `<div class="modal-backdrop" id="modal"><div class="modal${spec.className ? ` ${spec.className}` : ''}" role="dialog" aria-modal="true" aria-label="${spec.title}"><button type="button" class="icon-button modal-x" id="close-x" aria-label="Close">${icon('close', 20)}</button><p class="eyebrow">${spec.eyebrow}</p><h2>${spec.title}</h2><p>${spec.blurb}</p><form class="form-grid" id="modal-form">${spec.fields(options)}<p class="modal-error" id="modal-error"></p><div class="modal-actions"><button type="button" class="close" id="close-modal">Cancel</button><button type="submit" class="button dark">${spec.submit}</button></div></form></div></div>`,
  );
  const backdrop = document.querySelector('#modal');
  const form = backdrop.querySelector('#modal-form');
  const formSnapshot = () =>
    JSON.stringify(
      [...new FormData(form)].map(([name, value]) => [
        name,
        typeof File !== 'undefined' && value instanceof File
          ? [value.name, value.size, value.lastModified]
          : value,
      ]),
    );
  const initialFormSnapshot = formSnapshot();
  const reviewedFields = () =>
    Object.fromEntries(
      ['title', 'description', 'story_points', 'issue_type', 'acceptance'].map((name) => [
        name,
        form.elements[name].value,
      ]),
    );
  let closed = false;
  let closePrompt = false;
  const close = async () => {
    if (closed || closePrompt) return;
    if (type === 'triage' && here() && !options.completed)
      storeTriageReview(options, reviewedFields());
    if (type === 'triage' && options.blocked && here() && !options.completed) {
      closePrompt = true;
      const approved = await confirmAction({
        title: 'Close this unsaved review?',
        description:
          'Another tab is confirming the saved review. Changes in this editor could not be saved and will be lost if you close. Copy them first if you need them.',
        confirmLabel: 'Close review',
        cancelLabel: 'Keep editing',
        icon: icon('warning', 24),
      });
      closePrompt = false;
      if (!approved) return;
    }
    const reviewKeepsItsDraft = ['triage', 'recovery', 'savedReview'].includes(type);
    const hasUnsentChanges =
      here() && !options.saved && !reviewKeepsItsDraft && formSnapshot() !== initialFormSnapshot;
    const uncertainRequest =
      here() && !reviewKeepsItsDraft && spec.freezeOnSubmit && options.request && !options.saved;
    if ((hasUnsentChanges || uncertainRequest) && !closePrompt) {
      closePrompt = true;
      const approved = await confirmAction({
        title: uncertainRequest
          ? 'Check this change before closing?'
          : 'Discard your unsaved changes?',
        description: uncertainRequest
          ? 'The server may already have saved this change. Closing removes its exact retry request from this tab; check the workspace before making another change.'
          : 'This form has edits that have not been saved. Close it and discard those edits?',
        confirmLabel: uncertainRequest ? 'Close and check' : 'Discard changes',
        cancelLabel: 'Keep editing',
        icon: icon(uncertainRequest ? 'sync' : 'warning', 24),
      });
      closePrompt = false;
      if (!approved) return;
    }
    closed = true;
    document.removeEventListener('keydown', keys);
    backdrop.remove();
    refreshPastedImages();
    if (here() && ['triage', 'recovery', 'savedReview'].includes(type)) {
      state.activeReview = null;
      render({ keepTyped: true });
    }
    if (opener?.isConnected) opener.focus();
  };
  document.querySelector('#close-modal').onclick = close;
  document.querySelector('#close-sheet')?.addEventListener('click', close);
  document.querySelector('#close-x')?.addEventListener('click', close);
  backdrop.onclick = (event) => {
    if (event.target === backdrop) close();
  };
  const keys = (event) => {
    if (!backdrop.isConnected) {
      document.removeEventListener('keydown', keys);
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
    }
    if (event.key !== 'Tab') return;
    const fields = [
      ...backdrop.querySelectorAll(
        'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), a[href]',
      ),
    ];
    const first = fields[0],
      last = fields.at(-1);
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first?.focus();
    }
  };
  document.addEventListener('keydown', keys);
  (
    backdrop.querySelector('input, textarea, select') || backdrop.querySelector('#close-modal')
  )?.focus();
  // Buttons inside a modal that are not its submit: an account menu's sign out.
  spec.bind?.(close);
  backdrop.querySelector('textarea[name="description"]')?.addEventListener('paste', pasteImage);

  const paintReviewStatus = () => {
    if (type !== 'triage') return;
    const status = form.querySelector('#review-status');
    const latest = triageFields(options.item);
    const markup = options.blocked
      ? '<section class="story-conflict-note" role="status"><b>Another tab is confirming this review.</b><p>Your current edits are still here. Close this editor and check the saved result before applying a different review.</p></section>'
      : options.unavailable
        ? '<section class="story-conflict-note" role="status"><b>This report is no longer waiting for review.</b><p>It may have been accepted or dismissed. Your edits are preserved; check the backlog before discarding them.</p></section>'
        : options.conflict && !options.request
          ? `<section class="story-conflict-note" role="status"><b>The report draft changed.</b><p>Your edits are preserved. Compare the current report, then choose whether to keep your review.</p><details><summary>Latest report draft</summary><h3>${html(latest.title)}</h3><p class="recovery-description">${html(latest.description)}</p><p>${html(latest.story_points)} points · ${html(latest.issue_type)}</p><pre>${html(latest.acceptance)}</pre></details><button type="button" class="button small" id="review-use-latest">Keep my review on this version</button></section>`
          : `<p class="review-device-note" role="status">${options.persistent ? 'Review saved. It syncs while you are connected.' : 'Review is only held in this tab; a reload may lose it.'}</p>`;
    if (status.arcReviewMarkup !== markup) {
      status.innerHTML = markup;
      status.arcReviewMarkup = markup;
    }
    const keep = status.querySelector('#review-use-latest');
    if (keep)
      keep.onclick = async () => {
        const approved = await confirmAction({
          title: 'Keep your edited review?',
          description:
            'Your current title, scope, estimate and criteria will be reviewed against this version of the report. Nothing is added yet.',
          confirmLabel: 'Keep my review',
          cancelLabel: 'Compare again',
          icon: icon('rule', 24),
        });
        if (!approved || !here() || !backdrop.isConnected) return;
        options.reviewVersion = options.item.version;
        options.conflict = false;
        storeTriageReview(options, reviewedFields());
        paintReviewStatus();
      };
    const submit = form.querySelector('[type="submit"]');
    submit.disabled = Boolean(
      options.blocked || options.unavailable || (options.conflict && !options.request),
    );
  };
  if (type === 'triage') {
    form
      .querySelector('#modal-error')
      .insertAdjacentHTML('beforebegin', '<div id="review-status"></div>');
    storeTriageReview(options, reviewedFields());
    paintReviewStatus();
    for (const event of ['input', 'change'])
      form.addEventListener(event, () => {
        if (!here() || options.request) return;
        storeTriageReview(options, reviewedFields());
        paintReviewStatus();
      });
  }

  document.querySelector('#modal-form').onsubmit = async (event) => {
    event.preventDefault();
    const button = event.target.querySelector('[type="submit"]');
    const error = document.querySelector('#modal-error');
    if (button.disabled) return;
    if (
      type === 'triage' &&
      (options.blocked || options.unavailable || (options.conflict && !options.request))
    )
      return;
    if (type === 'recovery' && !options.record.request) return;
    if (!here()) {
      close();
      return;
    }
    const data = Object.fromEntries(new FormData(event.target));
    if (pendingPastedImage(event.target))
      return notify('Finish or dismiss the image upload before saving.');
    error.textContent = '';
    button.disabled = true;
    button.textContent = 'Saving…';
    if (spec.freezeOnSubmit)
      event.target.querySelectorAll('input, textarea, select').forEach((field) => {
        field.disabled = true;
      });
    try {
      const message = await spec.run(data, options);
      options.saved = true;
      close();
      if (!here() || message === undefined) return;
      commit();
      notify(message);
    } catch (failure) {
      if (!here()) {
        close();
        return;
      }
      if (!backdrop.isConnected) {
        render({ keepTyped: true });
        notify(failure.message || 'That save still needs review.');
        return;
      }
      error.textContent = failure.message || 'That did not save. Try again.';
      error.setAttribute('role', 'alert');
      error.tabIndex = -1;
      error.focus();
      button.disabled = false;
      button.innerHTML = spec.submitLabel?.(options) || spec.submit;
      if (spec.freezeOnSubmit) {
        event.target.querySelectorAll('input, textarea, select').forEach((field) => {
          field.disabled = Boolean(options.request);
        });
        if (options.request) button.textContent = 'Check saved result / retry';
      }
      if (type === 'triage') paintReviewStatus();
      if (type === 'recovery' && !options.record.request) {
        button.disabled = true;
        button.textContent = 'Reopen the saved review';
      }
    }
  };
};
const bind = () => {
  bindTransientPanels({
    dismissInbox: (restoreFocus) => {
      state.inboxOpen = false;
      render({ keepTyped: true });
      if (restoreFocus) document.querySelector('#inbox')?.focus({ preventScroll: true });
    },
  });
  document.querySelectorAll('[data-resume-review]').forEach((button) => {
    button.onclick = async () => {
      if (button.disabled) return;
      const saved = getReviewDraft(
        journalScope(),
        button.dataset.reviewKind,
        button.dataset.resumeReview,
      );
      if (!saved) return render({ keepTyped: true });
      button.disabled = true;
      try {
        await resumeReview(saved.record);
      } finally {
        if (button.isConnected) button.disabled = false;
      }
    };
  });
  document.querySelectorAll('[data-discard-review]').forEach((button) => {
    button.onclick = async () => {
      const here = workspaceContext();
      const saved = getReviewDraft(
        journalScope(),
        button.dataset.reviewKind,
        button.dataset.discardReview,
      );
      if (!saved) return render({ keepTyped: true });
      const approved = await confirmAction({
        title: 'Discard this saved review?',
        description:
          'This removes the review from this device. Existing stories and source reports stay in your workspace.',
        details: saved.record.request
          ? [
              'The save may already have applied. Discarding cannot undo it, and removes this device’s exact retry request.',
            ]
          : [],
        confirmLabel: 'Discard review',
        cancelLabel: 'Keep review',
        icon: icon('delete', 24),
      });
      if (!approved || !here()) return;
      if (!discardReviewDraft(saved.record))
        notify('This review changed in another tab. Review it again before discarding.');
      render({ keepTyped: true });
    };
  });
  if (
    state.timerRequest &&
    (state.timerRequest.userId !== state.user?.id ||
      state.timerRequest.workspaceId !== state.project?.id)
  ) {
    state.timerRequest = null;
    state.timerBusy = false;
    persist();
  }
  document.querySelector('#sync-retry')?.addEventListener('click', async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    button.textContent = 'Retrying…';
    await syncProjectsFromApi();
    await syncProjectFromApi();
    if (button.isConnected) {
      button.disabled = false;
      button.textContent = 'Retry';
    }
  });
  document.querySelector('[data-backlog-retry]')?.addEventListener('click', async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    button.textContent = 'Retrying…';
    await syncProjectFromApi();
    if (button.isConnected) {
      button.disabled = false;
      button.textContent = 'Retry backlog';
    }
  });
  document.querySelectorAll('[data-password-toggle]').forEach((button) => {
    button.onclick = () => {
      const input = button.parentElement.querySelector('input');
      const showing = input.type === 'text';
      input.type = showing ? 'password' : 'text';
      button.textContent = showing ? 'Show' : 'Hide';
      button.setAttribute('aria-label', `${showing ? 'Show' : 'Hide'} password`);
      button.setAttribute('aria-pressed', String(!showing));
      input.focus();
    };
  });
  document.querySelectorAll('[data-auth]').forEach(
    (button) =>
      (button.onclick = () => {
        if (document.querySelector('#auth-form')?.getAttribute('aria-busy') === 'true') return;
        const email = document.querySelector('#auth-email')?.value || '';
        const name = document.querySelector('#auth-name')?.value || '';
        if (button.dataset.auth === 'signin') state.authEmail = emailProfile(email)?.email || '';
        authMode = button.dataset.auth;
        if (!window.__TAURI__ && ['signin', 'signup'].includes(authMode)) {
          const query = authMode === 'signup' ? '?mode=signup' : '';
          history.replaceState(history.state, '', `/login${query}`);
        }
        document.body.innerHTML = authTemplate(authMode);
        bind();
        const emailInput = document.querySelector('#auth-email');
        const nameInput = document.querySelector('#auth-name');
        if (emailInput) emailInput.value = email;
        if (nameInput) nameInput.value = name;
        document.querySelector('#auth-form input')?.focus();
      }),
  );
  document.querySelector('[data-auth-email]')?.addEventListener('click', () => {
    if (document.querySelector('#auth-form')?.getAttribute('aria-busy') === 'true') return;
    const email = state.authEmail;
    state.authEmail = '';
    document.body.innerHTML = authTemplate('signin');
    bind();
    document.querySelector('#auth-email').value = email;
    document.querySelector('#auth-email').focus();
  });
  document.querySelector('[data-change-account]')?.addEventListener('click', () => {
    if (!window.__TAURI__) return;
    const localOrigin = /Windows/i.test(navigator.userAgent)
      ? 'http://tauri.localhost/'
      : 'tauri://localhost/';
    location.assign(`${localOrigin}index.html?change`);
  });
  document.querySelector('#account')?.addEventListener('click', () => modal('account'));
  document.querySelector('#theme-toggle')?.addEventListener('click', (event) => {
    const theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = theme;
    saveAppearance(theme);
    try {
      localStorage.setItem('aas_theme', JSON.stringify(theme));
    } catch {
      notify('Theme changed for this session, but the preference could not be saved.');
    }
    const button = event.currentTarget;
    button.setAttribute('aria-label', `Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`);
    button.title = `Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`;
    button.innerHTML = themeIcon(theme === 'dark');
  });
  listenForChanges();
  document.querySelector('#ask-open')?.addEventListener('click', () => {
    state.askOpen = !state.askOpen;
    state.inboxOpen = false;
    render();
    if (state.askOpen) document.querySelector('#ask-text')?.focus();
  });
  document.querySelector('#assistant')?.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && state.askOpen) document.querySelector('#ask-close')?.click();
  });
  document.querySelector('#ask-close')?.addEventListener('click', () => {
    state.askOpen = false;
    render();
    document.querySelector('#ask-open')?.focus({ preventScroll: true });
  });
  document.querySelector('#ask-new')?.addEventListener('click', () => {
    if (state.asking) return;
    state.askThread = [];
    state.askDraft = '';
    render();
    document.querySelector('#ask-text')?.focus();
  });
  document
    .querySelector('#ask-stop')
    ?.addEventListener('click', () => state.askController?.abort());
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
  const proposalAt = (reference) => {
    const [turn, at] = reference.split(':').map(Number);
    return { turn, at, action: state.askThread[turn]?.actions?.[at] };
  };
  document.querySelectorAll('[data-review-proposal]').forEach((button) => {
    button.onclick = () => {
      const { action } = proposalAt(button.dataset.reviewProposal);
      if (!action || action.applied) return;
      action.reviewing = true;
      render();
    };
  });
  document.querySelectorAll('[data-cancel-proposal]').forEach((button) => {
    button.onclick = () => {
      const { action } = proposalAt(button.dataset.cancelProposal);
      if (!action) return;
      action.reviewing = false;
      render();
    };
  });
  document.querySelectorAll('[data-confirm-proposal]').forEach((button) => {
    button.onclick = () => {
      const { turn, at } = proposalAt(button.dataset.confirmProposal);
      applyProposal(turn, at);
    };
  });
  // The newest answer in view, without the reader scrolling for it. An empty
  // thread is the welcome and its starters, read from the top.
  const thread = document.querySelector('#ask-thread');
  if (thread && state.askThread.length) thread.scrollTop = thread.scrollHeight;
  document.querySelector('#inbox')?.addEventListener('click', () => {
    state.inboxOpen = !state.inboxOpen;
    if (state.inboxOpen) state.askOpen = false;
    render();
    if (state.inboxOpen) syncInbox();
  });
  document.querySelector('#inbox-read-all')?.addEventListener('click', () => readNews());
  document.querySelector('#inbox-retry')?.addEventListener('click', () => {
    state.inboxLoading = true;
    state.inboxError = '';
    render();
    syncInbox();
  });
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
        state.inboxOpen = false;
        if (state.view === 'company') {
          state.companyData = null;
          state.companyError = '';
        }
        persist();
        render();
        // A link to one part of a page lands on that part, not the top.
        const target = button.dataset.thenScroll;
        if (target) document.querySelector(target)?.scrollIntoView?.({ block: 'start' });
      }),
  );
  document.querySelector('#project-switch')?.addEventListener('click', () => modal('project'));
  document
    .querySelector('#mobile-project-switch')
    ?.addEventListener('click', () => modal('project'));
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
  document.querySelectorAll('#rebalance, [data-rebalance]').forEach(
    (button) =>
      (button.onclick = () => {
        const onPlan = state.view === 'plan';
        if (!onPlan) state.planningSprintId = activeSprint().id;
        return planSprint({ rebalance: true, backlog: onPlan && state.planningIncludeBacklog });
      }),
  );
  document.querySelector('#discard-plan')?.addEventListener('click', () => {
    state.plan = null;
    persist();
    render();
  });
  document.querySelector('#planning-sprint')?.addEventListener('change', (event) => {
    if (state.applyingPlan) return;
    planRead += 1;
    state.planningSprintId = event.target.value;
    state.plan = null;
    state.planning = false;
    persist();
    render();
  });
  document.querySelector('#planning-backlog')?.addEventListener('change', (event) => {
    if (state.applyingPlan || state.planning) return;
    state.planningIncludeBacklog = event.target.checked;
    state.plan = null;
    persist();
    render();
  });
  document.querySelector('#planning-scenario')?.addEventListener('change', (event) => {
    if (state.applyingPlan || state.planning) return;
    state.planningScenario = event.target.value;
    state.plan = null;
    persist();
    planSprint();
  });
  document.querySelector('[data-use-scenario]')?.addEventListener('click', (event) => {
    if (state.applyingPlan || state.planning) return;
    state.planningScenario = event.currentTarget.dataset.useScenario;
    state.plan = null;
    persist();
    planSprint();
  });
  document.querySelectorAll('[data-simulation]').forEach((field) => {
    field.addEventListener('change', () => {
      const simulation = state.sprintSimulation;
      if (field.dataset.simulation === 'memberId') simulation.memberId = field.value;
      else simulation[field.dataset.simulation] = Math.max(0, Number(field.value) || 0);
      render({ keepTyped: true });
    });
  });
  document.querySelectorAll('.plan-row [data-field]').forEach((field) => {
    field.addEventListener(field.tagName === 'SELECT' ? 'change' : 'input', () => {
      if (!state.plan || state.applyingPlan) return;
      const id = field.closest('[data-issue]').dataset.issue;
      const edit = (state.plan.edits ||= {});
      edit[id] ||= {};
      if (field.dataset.field === 'points')
        edit[id].story_points = field.value === '' ? null : Number(field.value);
      else edit[id].assignee_id = field.value;
      state.plan.allowOverCapacity = false;
      persist();
      updatePlanPreview();
    });
  });
  document.querySelectorAll('[data-plan-alternative]').forEach((button) => {
    button.addEventListener('click', () => {
      const owner = document.querySelector(`#plan-owner-${button.dataset.planIssue}`);
      if (!owner || state.applyingPlan) return;
      owner.value = button.dataset.planAlternative;
      owner.dispatchEvent(new Event('change', { bubbles: true }));
    });
  });
  document.querySelectorAll('[data-plan-split]').forEach((button) => {
    button.addEventListener('click', async () => {
      if (state.applyingPlan) return;
      const issueId = button.dataset.planSplit;
      button.disabled = true;
      try {
        let story = allStories().find((item) => item.id === issueId);
        if (!story) {
          story = toIssue(await apiRequest(`/issues/${issueId}`, {}, state.token));
          state.found = [
            ...new Map([story, ...state.found].map((item) => [item.id, item])).values(),
          ];
        }
        state.openIssue = issueId;
        state.view = inBacklog(story) ? 'backlog' : 'work';
        render();
        queueMicrotask(() => document.querySelector('#split-issue')?.click());
      } catch (error) {
        notify(error.message || 'Could not open that story for splitting.');
        render();
      }
    });
  });
  bindPlanApproval();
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
        'go-personal': () => go('personal'),
        'go-work': () => go('work'),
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
      const approved = await confirmAction({
        title: `Delete ${sprint?.name || 'this sprint'}?`,
        description: 'It holds no stories. This cannot be undone.',
        confirmLabel: 'Delete sprint',
        danger: true,
      });
      if (!approved) return;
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
    state.inviteRequest = null;
    state.inviteError = '';
    window.history.replaceState({}, '', '/');
    render();
    if (!state.project) modal('project');
  });
  document.querySelector('#invitation-switch-account')?.addEventListener('click', () => {
    authMode = 'signin';
    state.authEmail = '';
    signOut();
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
    if (!state.tidy || state.tidy.reviewLoading) return;
    const here = workspaceContext();
    state.tidy = { ...state.tidy, review: null, reviewError: '', reviewLoading: true };
    render();
    try {
      const review = await apiRequest(
        `/projects/${state.project.id}/backlog/review`,
        {},
        state.token,
      );
      if (!here() || !state.tidy) return;
      state.tidy.review = review;
      state.tidy.checkedAt = new Date().toISOString();
    } catch (error) {
      if (!here() || !state.tidy) return;
      state.tidy.reviewError = error.message || 'Could not check the backlog.';
    } finally {
      if (here() && state.tidy) state.tidy.reviewLoading = false;
    }
    if (here()) render();
  };
  document.querySelector('#tidy-backlog')?.addEventListener('click', () => {
    state.tidy = {};
    checkBacklog();
    // The result opens above the list; bring it to where the button was pressed.
    document.querySelector('.panel.tidy')?.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
  });
  document.querySelector('#tidy-retry')?.addEventListener('click', checkBacklog);
  document.querySelector('#tidy-close')?.addEventListener('click', () => {
    state.tidy = null;
    render();
  });
  document.querySelector('#estimate-backlog')?.addEventListener('click', async () => {
    const tidy = state.tidy;
    if (!tidy || tidy.estimating) return;
    const here = workspaceContext();
    tidy.estimating = true;
    tidy.estimateError = '';
    render();
    try {
      const estimates = await apiRequest(
        `/projects/${state.project.id}/backlog/estimate`,
        { method: 'POST' },
        state.token,
      );
      if (!here() || state.tidy !== tidy) return;
      tidy.estimates = {
        ...estimates,
        estimates: estimates.estimates.map((item) => {
          const expectedVersion = item.expected_version;
          return {
            ...item,
            expected_version: expectedVersion,
            selected: Number.isInteger(expectedVersion),
            conflict: !Number.isInteger(expectedVersion),
          };
        }),
      };
      tidy.applyError = tidy.estimates.estimates.some((item) => item.conflict)
        ? 'Could not confirm the current version for every suggested story. Close this review, refresh the backlog, and request estimates again.'
        : '';
    } catch (error) {
      if (!here() || state.tidy !== tidy) return;
      tidy.estimateError = error.message || 'Could not propose estimates.';
    } finally {
      if (here() && state.tidy === tidy) tidy.estimating = false;
    }
    if (here() && state.tidy === tidy) render();
  });
  document.querySelector('#estimates-apply')?.addEventListener('click', async (event) => {
    const tidy = state.tidy;
    if (!tidy?.estimates || tidy.applyingEstimates) return;
    const here = workspaceContext();
    const entries = tidy.estimates.estimates.map((item) => {
      const checkbox = [...document.querySelectorAll('[data-estimate]')].find(
        (box) => box.dataset.estimate === item.issue_id,
      );
      const points = document.querySelector(`[data-estimate-points="${item.issue_id}"]`)?.value;
      return {
        ...item,
        story_points: Number(points),
        selected: Boolean(checkbox?.checked),
        invalid: false,
      };
    });
    const selectedEntries = entries.filter((item) => item.selected);
    const invalidIds = new Set(
      selectedEntries
        .filter(
          (item) =>
            !Number.isInteger(item.story_points) ||
            item.story_points < 1 ||
            item.story_points > 100,
        )
        .map((item) => item.issue_id),
    );
    if (invalidIds.size) {
      tidy.estimates.estimates = entries.map((item) => ({
        ...item,
        invalid: invalidIds.has(item.issue_id),
      }));
      tidy.applyError =
        'Selected estimates must be whole numbers from 1 to 100. Correct the highlighted values.';
      render();
      document.querySelector(`[data-estimate-points="${[...invalidIds][0]}"]`)?.focus();
      return;
    }
    const ticked = selectedEntries;
    if (!ticked.length) return notify('Tick at least one estimate to apply.');
    tidy.estimates.estimates = entries;
    tidy.applyingEstimates = true;
    tidy.applyError = '';
    render();
    const results = await Promise.allSettled(
      ticked.map((item) =>
        apiRequest(
          `/projects/${state.project.id}/issues/${item.issue_id}`,
          {
            method: 'PATCH',
            body: JSON.stringify({
              story_points: item.story_points,
              expected_version: item.expected_version,
            }),
          },
          state.token,
        ),
      ),
    );
    if (!here() || state.tidy !== tidy) return;
    const saved = new Set();
    const failed = new Set();
    const conflicts = new Set();
    results.forEach((result, index) => {
      if (result.status === 'fulfilled') saved.add(ticked[index].issue_id);
      else {
        failed.add(ticked[index].issue_id);
        if (result.reason?.status === 409) conflicts.add(ticked[index].issue_id);
      }
    });
    state.backlog = state.backlog.map((issue) => {
      const update = entries.find((item) => saved.has(item.issue_id) && item.issue_id === issue.id);
      return update ? { ...issue, points: update.story_points } : issue;
    });
    tidy.estimates.estimates = entries
      .filter((item) => !saved.has(item.issue_id))
      .map((item) =>
        conflicts.has(item.issue_id) ? { ...item, selected: false, conflict: true } : item,
      );
    tidy.applyingEstimates = false;
    tidy.applyError = conflicts.size
      ? `${conflicts.size} stor${conflicts.size === 1 ? 'y changed' : 'ies changed'} since these estimates were prepared. Those rows are paused; close this review, refresh the backlog and request fresh estimates before applying them.`
      : failed.size
        ? `${saved.size} estimate${saved.size === 1 ? '' : 's'} saved; ${failed.size} could not be saved. Failed rows remain selected for retry.`
        : '';
    if (!tidy.estimates.estimates.length) tidy.estimates = null;
    commit();
    if (failed.size) {
      notify(`${failed.size} estimate${failed.size === 1 ? '' : 's'} still need saving.`);
    } else if (!tidy.estimates) {
      notify(`${saved.size} ${saved.size === 1 ? 'estimate' : 'estimates'} saved.`);
      checkBacklog();
    } else {
      notify(`${saved.size} saved; unchecked estimates remain for review.`);
    }
  });
  document
    .querySelector('#stories-from-notes')
    ?.addEventListener('click', () => modal('fromNotes'));
  document.querySelector('#notes-close')?.addEventListener('click', () => {
    state.fromNotes = null;
    render();
  });
  document.querySelector('#notes-remember')?.addEventListener('click', async (event) => {
    const decisions = [...document.querySelectorAll('[data-meeting-decision]:checked')].map(
      (box) => ({
        kind: 'decision',
        summary: state.fromNotes.data.decisions[Number(box.dataset.meetingDecision)],
      }),
    );
    const followUps = [...document.querySelectorAll('[data-meeting-follow-up]:checked')].map(
      (box) => ({
        kind: 'event',
        summary: state.fromNotes.data.follow_ups[Number(box.dataset.meetingFollowUp)],
      }),
    );
    const selected = [...decisions, ...followUps];
    if (!selected.length) return notify('Select at least one outcome to remember.');
    event.currentTarget.disabled = true;
    try {
      const saved = await apiRequest(
        `/projects/${state.project.id}/memories`,
        { method: 'POST', body: JSON.stringify(selected) },
        state.token,
      );
      state.memories = [...(saved || []), ...state.memories];
      state.fromNotes.data.memorySaved = true;
      notify(
        `${selected.length} ${selected.length === 1 ? 'outcome' : 'outcomes'} saved to decision memory.`,
      );
      render();
    } catch (error) {
      event.currentTarget.disabled = false;
      notify(error.message || 'Could not save those outcomes.');
    }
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
      const approved = await confirmAction({
        title: `Take ${member?.name || 'this person'} off ${state.project.name}?`,
        description:
          'Work they finished keeps their name. Anything still open loses its owner ' +
          'and shows as needing one.',
        confirmLabel: 'Remove from project',
        danger: true,
      });
      if (!approved) return;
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
  document.querySelectorAll('[data-copy-invite]').forEach((button) => {
    button.onclick = async () => {
      const link = `${location.origin}${button.dataset.copyInvite}`;
      const copied = await navigator.clipboard?.writeText(link).then(
        () => true,
        () => false,
      );
      notify(copied ? 'Invitation link copied.' : `Copy this link: ${link}`);
    };
  });
  document.querySelectorAll('[data-cancel-invite]').forEach((button) => {
    button.onclick = async () => {
      const approved = await confirmAction({
        title: 'Cancel this invitation?',
        description: `${button.dataset.email} will not be able to join with the link they were sent.`,
        confirmLabel: 'Cancel invitation',
        cancelLabel: 'Keep it',
        danger: true,
      });
      if (!approved) return;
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
      if (button.disabled) return;
      const here = workspaceContext();
      const token = state.token,
        projectId = state.project.id;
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
          `/projects/${projectId}/members/${button.dataset.saveMember}`,
          { method: 'PATCH', body: JSON.stringify(payload) },
          token,
        );
        if (!here()) return;
        commit();
        notify('Saved. The planner will use these next time.');
      } catch (error) {
        if (!here()) return;
        notify(error.message || 'Could not save that teammate.');
        button.disabled = false;
        button.textContent = 'Save';
      }
    };
  });

  // Your own photo and title. A photo is cut to a 128px square here, so what
  // is sent is a few kilobytes whatever the camera made.
  const saveProfile = async (changes, done) => {
    if (state.profileRequest || !state.project || !state.user) return;
    const here = workspaceContext();
    const { token } = state;
    const projectId = state.project.id,
      userId = state.user.id;
    const controller = new AbortController();
    const active = () => here() && state.user?.id === userId && state.profileRequest === controller;
    state.profileRequest = controller;
    state.profileError = '';
    render({ keepTyped: true });
    try {
      const prepared = typeof changes === 'function' ? await changes(controller.signal) : changes;
      if (!active() || controller.signal.aborted) return;
      await apiRequest(
        `/projects/${projectId}/members/${userId}`,
        { method: 'PATCH', body: JSON.stringify(prepared), signal: controller.signal },
        token,
      );
      if (!active() || controller.signal.aborted) return;
      state.members = state.members.map((member) =>
        member.id === userId ? { ...member, ...prepared } : member,
      );
      persist();
      syncProjectFromApi();
      notify(done);
    } catch (error) {
      if (active() && state.view === 'settings')
        state.profileError = error.message || 'Could not save that. Your draft is preserved.';
    } finally {
      if (active()) {
        state.profileRequest = null;
        render({ keepTyped: true });
      }
    }
  };
  document.querySelector('#avatar-file')?.addEventListener('change', async (event) => {
    const file = event.target.files?.[0];
    if (!file || state.profileRequest) return;
    await saveProfile((signal) => prepareAvatar(file, { signal }), 'Photo saved.');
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
      const token = state.token,
        project = state.project.id;
      if (
        !(await confirmAction({
          title: 'Remove this leave?',
          description:
            'This restores capacity in the workspace. Organization time off must be managed by an organization admin.',
          confirmLabel: 'Remove leave',
          cancelLabel: 'Keep leave',
        })) ||
        token !== state.token ||
        project !== state.project?.id
      )
        return;
      try {
        await apiRequest(
          `/projects/${project}/holidays/${button.dataset.removeLeave}`,
          { method: 'DELETE' },
          token,
        );
        if (token !== state.token || project !== state.project?.id) return;
        state.holidays = (state.holidays || []).filter(
          (item) => item.id !== button.dataset.removeLeave,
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
  // One click: off to Slack or GitHub to agree, then back to finishConnection.
  const authorize = async (provider, body) => {
    try {
      const { url } = await apiRequest(
        `/projects/${state.project.id}/integrations/${provider}/authorize`,
        { method: 'POST', body: JSON.stringify(body) },
        state.token,
      );
      location.assign(url);
    } catch (error) {
      notify(error.message || 'Could not start connecting.');
    }
  };
  document.querySelector('#slack-oauth')?.addEventListener('click', () => authorize('slack', {}));
  document.querySelector('#github-oauth')?.addEventListener('click', () => authorize('github', {}));
  document.querySelector('#github-pick-connect')?.addEventListener('click', async (event) => {
    const repository = document.querySelector('#github-pick').value;
    event.currentTarget.disabled = true;
    try {
      state.integrations = await apiRequest(
        '/integrations/connect/complete',
        { method: 'POST', body: JSON.stringify({ sealed: state.githubPick.sealed, repository }) },
        state.token,
      );
      notify(`Connected ${repository}. Its pull requests and issues now reach Arc.`);
    } catch (error) {
      notify(error.message || 'Could not connect that repository.');
    }
    state.githubPick = null;
    render();
  });
  document.querySelector('#github-pick-cancel')?.addEventListener('click', () => {
    state.githubPick = null;
    render();
  });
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
    const here = workspaceContext();
    const buttons = document.querySelectorAll(
      `[data-triage-dismiss="${id}"], [data-triage-accept="${id}"]`,
    );
    if ([...buttons].some((button) => button.disabled)) return;
    buttons.forEach((button) => {
      button.disabled = true;
    });
    try {
      const taken = await apiRequest(
        `/projects/${state.project.id}/triage/${id}/${verdict}`,
        { method: 'POST', body: verdict === 'accept' ? '{}' : undefined },
        state.token,
      );
      if (!here()) return;
      state.triage = state.triage.filter((item) => item.id !== id);
      commit();
      notify(verdict === 'accept' ? `${taken.title} is in the backlog.` : 'Dismissed.');
    } catch (error) {
      if (!here()) return;
      notify(error.message || 'That did not work.');
      buttons.forEach((button) => {
        button.disabled = false;
      });
    }
  };
  document.querySelectorAll('[data-triage-accept]').forEach((button) => {
    button.onclick = () => {
      const item = state.triage.find((item) => item.id === button.dataset.triageAccept);
      if (item) modal('triage', { item: structuredClone(item), backlog: true });
    };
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
  document.querySelectorAll('[data-member-access]').forEach((form) => {
    form.onsubmit = async (event) => {
      event.preventDefault();
      const here = workspaceContext();
      const submit = form.querySelector('button[type="submit"]');
      if (submit.disabled) return;
      submit.disabled = true;
      const data = new FormData(form);
      try {
        const updated = await apiRequest(
          `/projects/${state.project.id}/members/${form.dataset.memberAccess}/access`,
          {
            method: 'PUT',
            body: JSON.stringify({
              lead: form.elements.lead.checked,
              manager: data.has('manager'),
              reports_to: data.get('reports_to') || null,
            }),
          },
          state.token,
        );
        if (!here()) return;
        state.project = updated;
        commit();
        notify('Roles and reporting relationship saved.');
      } catch (error) {
        if (here()) notify(error.message);
      } finally {
        if (form.isConnected) submit.disabled = false;
      }
    };
  });
  document.querySelectorAll('[data-org-admin]').forEach((input) => {
    input.onchange = async () => {
      const here = workspaceContext();
      input.disabled = true;
      try {
        await apiRequest(
          `/organizations/${state.project.organization_id}/members/${input.dataset.orgAdmin}/role`,
          { method: 'PUT', body: JSON.stringify({ admin: input.checked }) },
          state.token,
        );
        if (here()) {
          commit();
          notify('Organization access updated.');
        }
      } catch (error) {
        if (here()) {
          input.checked = !input.checked;
          notify(error.message);
        }
      } finally {
        if (input.isConnected) input.disabled = false;
      }
    };
  });
  document.querySelector('#enable-scoped-access')?.addEventListener('click', async () => {
    const here = workspaceContext();
    if (
      !(await confirmAction({
        title: 'Enable scoped roles?',
        description:
          'Delivery leads will lose automatic access to private reviews. Assign managers and reporting relationships afterward.',
        confirmLabel: 'Enable scoped access',
        cancelLabel: 'Keep current access',
      }))
    )
      return;
    if (!here()) return;
    try {
      const updated = await apiRequest(
        `/projects/${state.project.id}/access/enable`,
        { method: 'POST' },
        state.token,
      );
      if (here()) {
        state.project = updated;
        commit();
      }
    } catch (error) {
      if (here()) notify(error.message);
    }
  });
  document.querySelectorAll('[data-appreciate]').forEach((button) => {
    button.onclick = () => modal('appreciation', { member: button.dataset.appreciate });
  });
  document.querySelectorAll('[data-people-page]').forEach((button) => {
    button.onclick = () => {
      const key = button.dataset.peoplePage;
      const feed = state.peopleFeeds[key];
      const page = Number(button.dataset.page);
      if (!feed || feed.loading || !Number.isInteger(page) || page < 0) return;
      feed.page = page;
      feed.loaded = false;
      feed.loading = true;
      feed.error = '';
      state[key] = [];
      syncProjectFromApi();
      render();
    };
  });
  document
    .querySelectorAll('[data-leave-decision], [data-cancel-leave], [data-share-recognition]')
    .forEach((button) => {
      button.onclick = async () => {
        const here = workspaceContext();
        const base = `/projects/${state.project.id}`;
        const decision = button.dataset.leaveDecision;
        const path = decision
          ? `${base}/leave-requests/${button.dataset.request}/decision`
          : button.dataset.cancelLeave
            ? `${base}/leave-requests/${button.dataset.cancelLeave}`
            : `${base}/recognitions/${button.dataset.shareRecognition}/share`;
        if (button.disabled) return;
        button.disabled = true;
        try {
          if (
            !(await confirmAction({
              title: decision
                ? `${decision === 'approve' ? 'Approve' : 'Decline'} this leave?`
                : button.dataset.cancelLeave
                  ? 'Cancel this leave request?'
                  : 'Share this recognition?',
              description:
                decision === 'approve'
                  ? 'Approved dates will reduce sprint capacity.'
                  : button.dataset.shareRecognition
                    ? 'Everyone in this project will be able to read the appreciation.'
                    : 'This changes the saved request.',
              confirmLabel: 'Confirm',
              cancelLabel: 'Keep unchanged',
            }))
          )
            return;
          if (!here()) return;
          await apiRequest(
            path,
            {
              method: button.dataset.cancelLeave ? 'DELETE' : 'POST',
              ...(decision ? { body: JSON.stringify({ decision }) } : {}),
            },
            state.token,
          );
          if (here()) {
            commit();
            notify('Saved.');
          }
        } catch (error) {
          if (here()) notify(error.message);
        } finally {
          if (button.isConnected) button.disabled = false;
        }
      };
    });
  document.querySelector('#transfer-organization')?.addEventListener('click', async (event) => {
    const here = workspaceContext(),
      organization = state.project.organization_id;
    const select = document.querySelector('#organization-transfer-to');
    const member_id = select?.value;
    const password = document.querySelector('#organization-transfer-password')?.value || '';
    if (!member_id || event.currentTarget.disabled) return;
    const button = event.currentTarget;
    button.disabled = true;
    try {
      if (
        !(await confirmAction({
          title: 'Transfer organization ownership?',
          description: `The selected member will own the organization. This does not transfer projects or private manager drafts. You remain an organization admin.`,
          confirmLabel: 'Transfer ownership',
          cancelLabel: 'Keep ownership',
        }))
      )
        return;
      if (!here()) return;
      await apiRequest(
        `/organizations/${organization}/transfer`,
        { method: 'POST', body: JSON.stringify({ member_id, password }) },
        state.token,
      );
      if (here()) {
        commit();
        notify('Organization ownership transferred.');
      }
    } catch (error) {
      if (here()) notify(error.message);
    } finally {
      if (button.isConnected) button.disabled = false;
    }
  });
  document.querySelector('#transfer-project')?.addEventListener('click', async () => {
    const select = document.querySelector('#transfer-to');
    const password = document.querySelector('#transfer-project-password')?.value || '';
    const name = select.selectedOptions[0]?.textContent;
    const approved = await confirmAction({
      title: `Hand ${state.project.name} to ${name}?`,
      description: 'They become the owner. You stay on as a lead.',
      confirmLabel: 'Transfer ownership',
    });
    if (!approved) return;
    try {
      state.project = await apiRequest(
        `/projects/${state.project.id}/transfer`,
        { method: 'POST', body: JSON.stringify({ member_id: select.value, password }) },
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
    const here = workspaceContext();
    const mine = ++personRead;
    state.goals = [];
    state.savedReviews = [];
    if (!member || member === 'team') return render();
    try {
      const [goals, reviews] = await Promise.all([
        apiRequest(`${reviewsPath(member)}/goals`, {}, state.token),
        apiRequest(`${reviewsPath(member)}/reviews`, {}, state.token),
      ]);
      if (!here() || mine !== personRead || currentMember() !== member) return;
      state.goals = goals;
      state.savedReviews = reviews;
      const period = document.querySelector('#review-period')?.value;
      state.review =
        state.savedReviews.find((saved) => saved.period === period)?.review || state.review;
    } catch (error) {
      if (!here() || mine !== personRead) return;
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
    saveJournalDraft();
    paintJournalDraftStatus();
  });
  document.querySelector('#journal-text')?.addEventListener('input', (event) => {
    state.journalDraft = event.target.value;
    state.journalDay ||= document.querySelector('#journal-day')?.value || projectDay();
    saveJournalDraft();
    paintJournalDraftStatus();
  });
  document.querySelector('#journal-shared')?.addEventListener('change', (event) => {
    state.journalShared = event.target.checked;
    saveJournalDraft();
    paintJournalDraftStatus();
  });
  paintJournalDraftStatus();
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
    const here = workspaceContext();
    const mine = ++standupRead;
    const day = state.standupDay;
    const sprint = activeSprint();
    state.standup = null;
    render();
    try {
      const standup = await apiRequest(
        `/projects/${state.project.id}/sprints/${sprint.id}/standup${state.standupDay ? `?day=${state.standupDay}` : ''}`,
        {},
        state.token,
      );
      if (!here() || mine !== standupRead || state.standupDay !== day) return;
      state.standup = standup;
    } catch (error) {
      if (!here() || mine !== standupRead) return;
      notify(error.message || 'Could not read that standup.');
    }
    render();
  };
  document.querySelector('#standup-prev')?.addEventListener('click', () => {
    state.standupDay = standupStep(state.standupDay || projectDay(), -1, activeSprint());
    loadStandup();
  });
  document.querySelector('#standup-next')?.addEventListener('click', () => {
    const next = standupStep(state.standupDay, 1, activeSprint());
    state.standupDay = next && next < projectDay() ? next : null;
    loadStandup();
  });
  // The words Slack would get, read when the standup is shown.
  if (state.view === 'standup' && state.slackPreview === undefined && state.project?.id) {
    const here = workspaceContext();
    state.slackPreview = null;
    apiRequest(`/projects/${state.project.id}/integrations/slack/standup`, {}, state.token)
      .then((preview) => {
        if (here()) state.slackPreview = preview;
      })
      .catch(() => {
        if (here()) state.slackPreview = { text: '', connected: false };
      })
      .finally(() => here() && state.view === 'standup' && repaintLater());
  }
  document.querySelectorAll('[data-journal-day]').forEach(
    (button) =>
      (button.onclick = () => {
        state.journalDay = button.dataset.journalDay;
        saveJournalDraft();
        render();
        document.querySelector('#journal-text')?.focus();
      }),
  );
  document.querySelector('#journal-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (state.journalSaving) return;
    const here = workspaceContext();
    const draft = document.querySelector('#journal-text').value;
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
    if (state.journalRecovery?.pending) {
      const approved = await confirmAction({
        title: 'Retry this journal entry?',
        description:
          'The previous response was not confirmed. Arc will retry the exact operation, so it cannot record the same work twice.',
        confirmLabel: 'Retry safely',
        cancelLabel: 'Check my journal',
        icon: icon('warning', 24),
      });
      if (!approved || !here() || !event.target.isConnected || state.journalSaving) return;
    }
    state.journalDraft = draft;
    state.journalDay = day;
    state.journalShared = shared;
    const submitted = {
      text: draft,
      day,
      shared,
      operationId: state.journalRecovery?.pending?.operationId || crypto.randomUUID(),
    };
    state.journalRecovery = { ...state.journalRecovery, pending: submitted };
    saveJournalDraft();
    const pendingRevision = state.journalRecovery.revision;
    const button = event.target.querySelector('[type="submit"]');
    button.disabled = true;
    state.journalSaving = true;
    paintJournalDraftStatus();
    try {
      const added = await apiRequest(
        `/projects/${state.project.id}/work-entries`,
        {
          method: 'POST',
          headers: { 'X-Operation-ID': submitted.operationId },
          body: JSON.stringify(lines.map((text) => ({ day, text, shared }))),
        },
        state.token,
      );
      if (!here()) return;
      if (sameNote(journalSnapshot(), submitted)) state.journalDraft = '';
      state.journalSaving = false;
      state.journalRecovery = { ...state.journalRecovery, pending: null };
      saveJournalDraft(pendingRevision);
      // Newest day first, and in the order written within a day.
      state.journal = [...added, ...state.journal].sort(
        (a, b) => b.day.localeCompare(a.day) || a.created_at.localeCompare(b.created_at),
      );
      state.review = null; // it no longer matches the record
      persist();
      render();
      notify(`${lines.length} ${lines.length === 1 ? 'thing' : 'things'} added to your journal.`);
    } catch (error) {
      if (!here()) return;
      state.journalSaving = false;
      button.disabled = false;
      if (error.status && error.status < 500 && error.status !== 408)
        state.journalRecovery = { ...state.journalRecovery, pending: null };
      saveJournalDraft(state.journalRecovery?.pending ? undefined : pendingRevision);
      paintJournalDraftStatus();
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
  document.querySelector('#save-review-notes')?.addEventListener('click', async (event) => {
    const button = event.currentTarget;
    if (button.disabled) return;
    const here = workspaceContext();
    const member = state.review.member_id,
      period = state.review.period;
    button.disabled = true;
    const notes = {};
    const self = document.querySelector('#self-review');
    const lead = document.querySelector('#lead-comment');
    if (self) notes.self_review = self.value;
    if (lead) notes.lead_comment = lead.value;
    try {
      const saved = await apiRequest(
        `${reviewsPath(member)}/reviews/${period}`,
        { method: 'PATCH', body: JSON.stringify(notes) },
        state.token,
      );
      if (!here() || state.review?.member_id !== member || state.review.period !== period) return;
      state.savedReviews = state.savedReviews.map((item) =>
        item.period === saved.period ? saved : item,
      );
      render();
      notify('Notes saved.');
    } catch (error) {
      if (here()) notify(error.message || 'Could not save your notes.');
    } finally {
      if (button.isConnected) button.disabled = false;
    }
  });
  document.querySelector('#publish-feedback')?.addEventListener('click', async (event) => {
    const button = event.currentTarget;
    if (button.disabled) return;
    const here = workspaceContext();
    const member = state.review.member_id,
      period = state.review.period;
    const savedDraft = state.savedReviews.find((item) => item.period === period)?.manager_draft;
    button.disabled = true;
    try {
      if (
        !(await confirmAction({
          title: 'Publish manager feedback?',
          description:
            'This publishes your saved draft to the member. Unsaved edits in the text box are not included. Published revisions remain in the record.',
          confirmLabel: 'Publish feedback',
          cancelLabel: 'Keep private',
        }))
      )
        return;
      if (
        !here() ||
        savedDraft !== state.savedReviews.find((item) => item.period === period)?.manager_draft
      )
        return;
      const saved = await apiRequest(
        `${reviewsPath(member)}/reviews/${period}/publish`,
        { method: 'POST' },
        state.token,
      );
      if (!here()) return;
      if (state.review?.member_id === member && state.review.period === period)
        state.savedReviews = state.savedReviews.map((item) =>
          item.period === period ? saved : item,
        );
      render();
      notify('Feedback published to the member.');
    } catch (error) {
      if (here()) notify(error.message);
    } finally {
      if (button.isConnected) button.disabled = false;
    }
  });
  document
    .querySelector('[data-write-review]')
    ?.addEventListener('click', () => document.querySelector('#write-review')?.click());
  document.querySelector('#write-review')?.addEventListener('click', async () => {
    const here = workspaceContext();
    const mine = ++reviewRead;
    const member = document.querySelector('#review-member')?.value || state.user.id;
    const period = document.querySelector('#review-period').value;
    state.reviewMember = member;
    state.reviewPeriod = period;
    state.reviewing = true;
    render();
    try {
      const query = `review?period=${encodeURIComponent(period)}`;
      const review = await apiRequest(
        member === 'team'
          ? `/projects/${state.project.id}/${query}`
          : `/projects/${state.project.id}/members/${member}/${query}`,
        {},
        state.token,
      );
      if (
        !here() ||
        mine !== reviewRead ||
        currentMember() !== member ||
        document.querySelector('#review-period')?.value !== period
      )
        return;
      state.review = review;
    } catch (error) {
      if (!here() || mine !== reviewRead) return;
      notify(error.message || 'Could not write that review.');
    } finally {
      if (here() && mine === reviewRead) {
        state.reviewing = false;
        render({ keepTyped: true });
      }
    }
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
    const here = workspaceContext();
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
      if (!here()) return;
      state.memoryThread = [...state.memoryThread, { question, ...reply }];
    } catch (error) {
      if (!here()) return;
      notify(error.message || 'Could not ask the team memory.');
    }
    state.memoryPending = '';
    render();
    showLatest();
    document.querySelector('#memory-question')?.focus();
  });
  document.querySelector('#extract-memory')?.addEventListener('click', async () => {
    if (state.memoryExtracting) return;
    const text = document.querySelector('#memory-notes-text').value.trim();
    if (!text) return notify('Paste some notes first.');
    const here = workspaceContext();
    state.memoryExtracting = true;
    render();
    try {
      const proposals = await apiRequest(
        `${memoryPath()}/extract`,
        { method: 'POST', body: JSON.stringify({ text }) },
        state.token,
      );
      if (!here()) return;
      state.memoryProposals = proposals;
    } catch (error) {
      if (!here()) return;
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
  document.querySelectorAll('[data-board-lens]').forEach((button) => {
    button.onclick = () => {
      state.issueAssignee = button.dataset.boardLens === 'me' ? state.user.id : 'all';
      render();
    };
  });
  document.querySelectorAll('[data-focus-story], [data-focus-board]').forEach((button) => {
    button.onclick = () => {
      const issueId = button.dataset.focusStory;
      if (issueId && !state.issues.some((issue) => issue.id === issueId)) return;
      state.issueAssignee = state.issueEpic = state.issueLabel = 'all';
      state.issueQuery = '';
      state.view = 'work';
      state.openIssue = issueId || null;
      persist();
      render();
      document.querySelector(issueId ? '#close-issue' : '[data-board-lens="all"]')?.focus();
    };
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
    syncProjectFromApi();
  });
  document.querySelector('#issue-label')?.addEventListener('change', (event) => {
    state.issueLabel = event.target.value;
    state.backlogPage = 0;
    render();
    syncProjectFromApi();
  });
  document.querySelectorAll('[data-completion-repair]').forEach((button) => {
    button.onclick = async () => {
      const gap = state.completionGaps.find(
        (row) => row.issue_id === button.dataset.completionRepair,
      );
      const completedOn = document.querySelector(
        `[data-completion-date="${button.dataset.completionRepair}"]`,
      )?.value;
      if (!gap || !completedOn) return;
      button.disabled = true;
      try {
        await apiRequest(
          `/projects/${state.project.id}/completion-gaps/${gap.issue_id}`,
          {
            method: 'POST',
            body: JSON.stringify({
              completed_on: completedOn,
              expected_version: gap.version,
            }),
          },
          state.token,
        );
        state.completionGaps = state.completionGaps.filter((row) => row.issue_id !== gap.issue_id);
        commit();
        notify('Completion date restored. Burndown history has been updated.');
      } catch (error) {
        notify(error.message || 'Could not restore that completion date.');
        render({ keepTyped: true });
      }
    };
  });
  document.querySelectorAll('#clear-filters, [data-clear-filters]').forEach(
    (button) =>
      (button.onclick = () => {
        state.issueAssignee = 'all';
        state.issueEpic = 'all';
        state.issueLabel = 'all';
        state.issueQuery = '';
        render();
        syncProjectFromApi();
        document.querySelector('#board-lens-all, #issue-search')?.focus();
      }),
  );
  document.querySelectorAll('[data-filter-epic]').forEach((button) => {
    button.onclick = () => {
      const id = button.dataset.filterEpic;
      state.issueEpic = state.issueEpic === id ? 'all' : id;
      state.backlogPage = 0;
      render();
      syncProjectFromApi();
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

  document.querySelectorAll('[data-move-story]').forEach((button) => {
    button.onclick = (event) => {
      event.preventDefault();
      event.stopPropagation();
      const opener = button;
      const issue = state.issues.find((item) => item.id === button.dataset.moveStory);
      if (!issue) return;
      const current = columnOf(issue).id;
      document.body.insertAdjacentHTML(
        'beforeend',
        `<div class="move-sheet-backdrop" id="move-sheet"><section class="move-sheet" role="dialog" aria-modal="true" aria-labelledby="move-sheet-title"><div class="move-sheet-head"><div><p class="eyebrow">Move story</p><h2 id="move-sheet-title">${html(issue.title)}</h2></div><button type="button" class="icon-button" id="close-move-sheet" aria-label="Close">${icon('close', 20)}</button></div><div class="move-sheet-options">${boardColumns()
          .map(
            (column) =>
              `<button type="button" data-move-target="${html(column.id)}"${column.id === current ? ' class="current" disabled' : ''}><i class="dot"></i><span><b>${html(column.name)}</b><small>${column.id === current ? 'Current column' : `Move here · counts as ${column.status.replace('_', ' ')}`}</small></span>${column.id === current ? icon('check', 18) : icon('chevron_right', 18)}</button>`,
          )
          .join('')}</div></section></div>`,
      );
      const sheet = document.querySelector('#move-sheet');
      const close = () => {
        sheet?.remove();
        releaseFocus();
      };
      const releaseFocus = trapModalFocus(sheet, {
        opener,
        initial: sheet.querySelector('[data-move-target]:not([disabled])'),
        dismiss: close,
      });
      sheet.onclick = (click) => {
        if (click.target === sheet) close();
      };
      sheet.querySelector('#close-move-sheet').onclick = close;
      sheet.onkeydown = (key) => {
        if (key.key === 'Escape') close();
      };
      sheet.querySelectorAll('[data-move-target]').forEach((target) => {
        target.onclick = () => {
          const column = target.dataset.moveTarget;
          close();
          moveIssue(issue.id, column);
        };
      });
      sheet.querySelector('[data-move-target]:not([disabled])')?.focus();
    };
  });

  document.querySelectorAll('.issue-card').forEach((card) => {
    card.addEventListener('click', (event) => {
      if (event.target.closest('[data-move-story]')) return;
      state.openIssue = card.dataset.issue;
      render();
    });
    card.addEventListener('keydown', (event) => {
      if (event.target !== card) return;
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
    if (state.blockerMutation?.loading) return;
    const here = workspaceContext();
    const issue = allStories().find((item) => item.id === issueId);
    if (!issue) return;
    const mutation = { issueId, blockedBy, loading: true };
    state.blockerMutation = mutation;
    render();
    try {
      await apiRequest(
        `/projects/${state.project.id}/issues/${issueId}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ blocked_by: blockedBy, expected_version: issue.version }),
        },
        state.token,
      );
      if (!here() || state.blockerMutation !== mutation) return;
      state.blockerMutation = null;
      commit();
    } catch (error) {
      if (!here() || state.blockerMutation !== mutation) return;
      mutation.loading = false;
      mutation.conflict = error.status === 409;
      mutation.error = mutation.conflict
        ? 'This story changed while you were editing its dependencies. Refresh it before trying again.'
        : error.message || 'Could not change what this story waits on.';
      render();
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
  document.querySelector('#retry-blocker-change')?.addEventListener('click', () => {
    const mutation = state.blockerMutation;
    if (mutation && !mutation.loading && !mutation.conflict)
      setBlockers(mutation.issueId, mutation.blockedBy);
  });
  document.querySelector('#refresh-blocker-story')?.addEventListener('click', async (event) => {
    const mutation = state.blockerMutation;
    if (!mutation || !mutation.conflict) return;
    const here = workspaceContext();
    event.currentTarget.disabled = true;
    try {
      const latest = toIssue(await apiRequest(`/issues/${mutation.issueId}`, {}, state.token));
      if (!here() || state.blockerMutation !== mutation || state.openIssue !== mutation.issueId)
        return;
      if (!allStories().some((item) => item.id === latest.id))
        throw new Error('The refreshed story is no longer available in this workspace.');
      const replace = (items) => items.map((item) => (item.id === latest.id ? latest : item));
      state.issues = replace(state.issues);
      state.backlog = replace(state.backlog);
      state.found = replace(state.found);
      state.blockerMutation = null;
      render();
    } catch (error) {
      if (!here() || state.blockerMutation !== mutation) return;
      mutation.error = error.message || 'Could not refresh this story.';
      render();
    }
  });

  document.querySelectorAll('[data-open-issue]').forEach((button) => {
    button.addEventListener('click', () => {
      state.openIssue = button.dataset.openIssue;
      render();
    });
  });

  // Read once per opening, with an explicit retry on failure. A stale read from
  // an earlier opening must not replace this one, even for the same story id.
  if (state.split && state.split.issueId !== state.openIssue) state.split = null;
  if (state.threadSummary && state.threadSummary.issueId !== state.openIssue) {
    state.threadSummary = null;
  }
  const loadDiscussion = async () => {
    const thread = state.comments;
    if (!thread || thread.loading) return;
    const here = workspaceContext();
    const read = (thread.read = (thread.read || 0) + 1);
    thread.loading = true;
    thread.error = '';
    try {
      const items = await apiRequest(
        `/projects/${state.project.id}/issues/${thread.issueId}/comments?limit=100`,
        {},
        state.token,
      );
      if (!here() || state.comments !== thread || thread.read !== read) return;
      if (!Array.isArray(items)) throw new Error('The discussion response could not be read.');
      thread.items = items;
      thread.hasMore = items.length === 100;
      const last = items.at(-1);
      thread.afterCursor = last ? { id: last.id, createdAt: last.created_at } : null;
    } catch (error) {
      if (!here() || state.comments !== thread || thread.read !== read) return;
      thread.error = error.message || 'Could not read the discussion.';
    } finally {
      if (here() && state.comments === thread && thread.read === read) {
        thread.loading = false;
        thread.loaded = true;
        render({ keepTyped: true });
      }
    }
  };
  if (state.comments && !state.comments.loaded && !state.comments.loading) loadDiscussion();
  document.querySelector('#discussion-retry')?.addEventListener('click', () => {
    loadDiscussion();
    render({ keepTyped: true });
  });
  const loadEarlierDiscussion = async () => {
    const thread = state.comments;
    const after = thread?.afterCursor;
    if (!thread || !after || thread.loadingOlder || !thread.hasMore) return;
    const here = workspaceContext();
    const read = thread.read;
    thread.loadingOlder = true;
    thread.olderError = '';
    render({ keepTyped: true });
    try {
      const items = await apiRequest(
        `/projects/${state.project.id}/issues/${thread.issueId}/comments?limit=100&after_id=${encodeURIComponent(after.id)}&after_created_at=${encodeURIComponent(after.createdAt)}`,
        {},
        state.token,
      );
      if (!here() || state.comments !== thread || thread.read !== read) return;
      if (!Array.isArray(items)) throw new Error('The discussion response could not be read.');
      thread.items = [
        ...thread.items,
        ...items.filter((item) => !thread.items.some((row) => row.id === item.id)),
      ];
      thread.hasMore = items.length === 100;
      const last = items.at(-1);
      if (last) thread.afterCursor = { id: last.id, createdAt: last.created_at };
    } catch (error) {
      if (!here() || state.comments !== thread || thread.read !== read) return;
      thread.olderError = error.message || 'Could not load more of the discussion.';
    } finally {
      if (here() && state.comments === thread && thread.read === read) {
        thread.loadingOlder = false;
        render({ keepTyped: true });
      }
    }
  };
  document.querySelector('#discussion-older')?.addEventListener('click', loadEarlierDiscussion);
  document
    .querySelector('#discussion-older-retry')
    ?.addEventListener('click', loadEarlierDiscussion);
  // The card behind the panel keeps its count without a re-read, which would
  // repaint away a half-written comment.
  const countComments = (issueId, change) => {
    const card = allStories().find((item) => item.id === issueId);
    if (card) card.commentCount = Math.max(0, (card.commentCount || 0) + change);
  };
  document.querySelector('#catch-up')?.addEventListener('click', async () => {
    const issueId = state.openIssue;
    const here = workspaceContext();
    const summary = { issueId, data: null, loading: true };
    state.threadSummary = summary;
    render();
    try {
      const data = await apiRequest(
        `/projects/${state.project.id}/issues/${issueId}/comments/summary`,
        { method: 'POST' },
        state.token,
      );
      if (
        !data ||
        typeof data.summary !== 'string' ||
        !Array.isArray(data.decisions) ||
        data.decisions.some((line) => typeof line !== 'string')
      )
        throw new Error('The discussion summary could not be read. Your comments are unchanged.');
      if (here() && state.threadSummary === summary) {
        state.threadSummary = { issueId, data, loading: false };
      }
    } catch (error) {
      if (!here() || state.threadSummary !== summary) return;
      summary.loading = false;
      summary.error = error.message || 'Could not sum up the discussion.';
    }
    if (here()) render({ keepTyped: true });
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
  document.querySelectorAll('[data-sprint-review]').forEach((button) => {
    button.onclick = async () => {
      const sprintId = button.dataset.sprintReview;
      const sprint = state.sprints.find((item) => item.id === sprintId);
      const here = workspaceContext();
      const review = { sprintId, stories: [], draft: '', loading: true };
      state.sprintReview = review;
      render();
      try {
        const source = sprint?.closed_at
          ? await apiRequest(
              `/projects/${state.project.id}/sprints/${sprintId}/issues`,
              {},
              state.token,
            )
          : state.issues.filter((issue) => issue.sprintId === sprintId);
        if (!here() || state.sprintReview !== review) return;
        const stories = source.map(toIssue).filter((issue) => issue.status === 'done');
        const points = stories.reduce((sum, story) => sum + Number(story.points || 0), 0);
        review.stories = stories;
        review.draft = [
          `${sprint?.name || 'Sprint'} review`,
          sprint?.goal ? `Goal: ${sprint.goal}` : 'Goal: no sprint goal was recorded.',
          `Delivered: ${stories.length} ${stories.length === 1 ? 'story' : 'stories'}, ${points} points.`,
          '',
          ...stories.map((story) => `• ${story.title} — demonstrate the verified outcome.`),
          '',
          'Close with: what the team learned, what remains, and the decision needed next.',
        ].join('\n');
        review.loading = false;
        state.found = [
          ...new Map([...stories, ...state.found].map((issue) => [issue.id, issue])).values(),
        ];
      } catch (error) {
        if (!here() || state.sprintReview !== review) return;
        review.loading = false;
        review.error = error.message || 'Could not prepare the sprint review story.';
      }
      render();
    };
  });
  document.querySelector('#sprint-review-draft')?.addEventListener('input', (event) => {
    if (state.sprintReview) state.sprintReview.draft = event.target.value;
  });
  document.querySelector('#sprint-review-copy')?.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(state.sprintReview?.draft || '');
      notify('Sprint review talking points copied.');
    } catch {
      notify('Could not copy the talking points.');
    }
  });
  document.querySelector('#sprint-review-close')?.addEventListener('click', () => {
    state.sprintReview = null;
    render();
  });
  document.querySelectorAll('[data-sprint-ledger]').forEach((button) => {
    button.onclick = async () => {
      const sprintId = button.dataset.sprintLedger;
      const here = workspaceContext();
      state.sprintLedger = { sprintId, issues: [], loading: true, error: '' };
      render();
      try {
        const issues = await apiRequest(
          `/projects/${state.project.id}/sprints/${sprintId}/issues?include_carried=true`,
          {},
          state.token,
        );
        if (!here() || state.sprintLedger?.sprintId !== sprintId) return;
        const mapped = issues.map(toIssue);
        state.sprintLedger = { sprintId, issues: mapped, loading: false, error: '' };
        state.found = [
          ...new Map([...mapped, ...state.found].map((issue) => [issue.id, issue])).values(),
        ];
      } catch (error) {
        if (!here() || state.sprintLedger?.sprintId !== sprintId) return;
        state.sprintLedger = {
          sprintId,
          issues: [],
          loading: false,
          error: error.message || 'Could not load this sprint ledger.',
        };
      }
      render();
    };
  });
  document.querySelector('#close-sprint-ledger')?.addEventListener('click', () => {
    state.sprintLedger = null;
    render();
  });
  document.querySelector('#retro-close')?.addEventListener('click', () => {
    state.retro = null;
    render();
  });
  document.querySelector('#retro-save')?.addEventListener('click', async (event) => {
    const button = event.currentTarget;
    if (button.disabled) return;
    const here = workspaceContext();
    const proposal = state.retro;
    const { data, sprintId } = state.retro || {};
    const sprint = state.sprints.find((item) => item.id === sprintId);
    const selectedBoxes = [...document.querySelectorAll('[data-retro-item]:checked')];
    const selectedItems = selectedBoxes.map((box) => box.dataset.retroItem);
    const kept = selectedBoxes.map((box) => {
      const [name, index] = box.dataset.retroItem.split(':');
      // Named for the sprint, since a memory is read long after it.
      return {
        kind: box.dataset.kind,
        summary: `${sprint?.name || 'Sprint'}: ${data[name][Number(index)]}`.slice(0, 280),
      };
    });
    if (!kept.length) return notify('Tick at least one to keep.');
    proposal.saveError = '';
    button.disabled = true;
    try {
      await apiRequest(
        `/projects/${state.project.id}/memories`,
        { method: 'POST', body: JSON.stringify(kept) },
        state.token,
      );
      if (!here() || state.retro !== proposal) return;
      state.retro = null;
      commit();
      notify(`${kept.length} saved to team memory.`);
    } catch (error) {
      if (!here() || state.retro !== proposal) return;
      proposal.selectedItems = selectedItems;
      proposal.saveError = error.message || 'Could not save those takeaways.';
      render();
    }
  });
  const requestSplit = async () => {
    if (document.querySelector('#issue-drawer')?.classList.contains('has-unsaved')) {
      // Said beside the button too: a toast alone read as Split doing nothing.
      notify('Save your story changes before requesting a split.');
      document.querySelector('#save-issue')?.focus();
      return;
    }
    const issueId = state.openIssue;
    const saved = getReviewDraft(journalScope(), 'split', issueId);
    if (saved) return resumeReview(saved.record);
    const version = allStories().find((item) => item.id === issueId)?.version;
    const here = workspaceContext();
    const draft = { issueId, version, parts: [], note: '', loading: true };
    state.split = draft;
    render();
    try {
      const split = await apiRequest(
        `/projects/${state.project.id}/issues/${issueId}/split`,
        { method: 'POST' },
        state.token,
      );
      if (!here() || state.split !== draft) return;
      state.split = { issueId, version, ...split, loading: false };
      storeSplitReview(state.split);
    } catch (error) {
      if (!here() || state.split !== draft) return;
      if (state.split?.issueId === issueId) {
        state.split = {
          issueId,
          version,
          parts: [],
          error: error.message || 'Could not draft replacement stories.',
        };
      }
    }
    render();
    if (state.openIssue === issueId) document.querySelector('[data-split-field="title"]')?.focus();
  };
  document.querySelector('#split-issue')?.addEventListener('click', requestSplit);
  document.querySelector('#split-retry')?.addEventListener('click', requestSplit);
  document.querySelector('#split-cancel')?.addEventListener('click', async () => {
    if (state.split?.applying) return;
    if (state.split?.blocked) {
      const split = state.split;
      const here = workspaceContext();
      const approved = await confirmAction({
        title: 'Close this unsaved split?',
        description:
          'Another tab is confirming the saved split. Edits in this tab could not be saved and will be lost if you close. Copy them first if needed.',
        confirmLabel: 'Close review',
        cancelLabel: 'Keep editing',
        icon: icon('warning', 24),
      });
      if (!approved || !here() || state.split !== split) return;
    }
    state.split = null;
    render();
    document.querySelector('#split-issue')?.focus();
  });
  document.querySelectorAll('[data-split-part]').forEach((input) =>
    input.addEventListener('input', () => {
      if (!state.split || state.split.request) return;
      state.split.parts[Number(input.dataset.splitPart)][input.dataset.splitField] =
        input.dataset.splitField === 'story_points' ? Number(input.value) : input.value;
      storeSplitReview(state.split);
      const note = document.querySelector('.split .review-device-note');
      if (note)
        note.textContent = state.split.blocked
          ? 'Another tab is confirming this split. Copy any local-only edits before closing and checking its saved result.'
          : state.split.persistent
            ? 'Review saved on this device. Cleared on sign-out.'
            : 'Review is held in this tab; device storage is unavailable.';
      const apply = document.querySelector('#split-apply');
      if (apply)
        apply.disabled = Boolean(
          state.split.blocked || state.split.conflict || state.split.applying,
        );
    }),
  );
  document.querySelector('#split-keep')?.addEventListener('change', (event) => {
    if (state.split && !state.split.request) {
      state.split.keepOriginal = event.target.checked;
      storeSplitReview(state.split);
    }
  });
  document.querySelector('#split-use-latest')?.addEventListener('click', async () => {
    const split = state.split;
    const source = allStories().find((item) => item.id === split?.issueId);
    const here = workspaceContext();
    if (!split || !source || split.request || closedSplitSource(source)) return;
    const approved = await confirmAction({
      title: 'Keep your edited split?',
      description:
        'The replacement stories keep your edits and will inherit the latest source’s owner, priority, epic, labels, blockers and checklist. Nothing applies yet.',
      confirmLabel: 'Keep my split',
      cancelLabel: 'Compare again',
      icon: icon('rule', 24),
    });
    if (!approved || !here() || state.split !== split) return;
    const latest = allStories().find((item) => item.id === split.issueId);
    if (!latest || latest.version !== source.version || closedSplitSource(latest)) {
      render();
      return notify('The source changed again. Compare its latest version first.');
    }
    split.version = latest.version;
    split.conflict = false;
    storeSplitReview(split);
    render();
  });
  document.querySelector('#split-apply')?.addEventListener('click', async (event) => {
    const button = event.currentTarget;
    const split = state.split;
    const original = allStories().find((item) => item.id === split?.issueId);
    if (!split || !original || split.applying) return;
    if (
      !split.request &&
      (split.conflict || closedSplitSource(original) || original.version !== split.version)
    )
      return notify('Compare the latest source before applying your saved split.');
    const keep = document.querySelector('#split-keep')?.checked;
    if (
      !split.request &&
      (!split.version ||
        split.parts.some(
          (part) =>
            !part.title.trim() ||
            !Number.isInteger(part.story_points) ||
            part.story_points < 0 ||
            part.story_points > 100,
        ))
    )
      return notify('Give each story a title and a whole-number estimate from 0 to 100.');
    split.request ||= {
      operation_id: crypto.randomUUID(),
      expected_version: split.version,
      keep_original: Boolean(keep),
      parts: split.parts.map((part) => ({
        title: part.title.trim(),
        description: part.description || '',
        story_points: part.story_points,
        acceptance: part.acceptance || [],
      })),
    };
    split.keepOriginal = split.request.keep_original;
    storeSplitReview(split);
    if (split.blocked) {
      delete split.request;
      render();
      return notify(
        'Another tab is confirming this split. Close this review and check the saved result first.',
      );
    }
    const operationId = split.request.operation_id;
    const here = workspaceContext();
    split.applying = true;
    button.disabled = true;
    button.textContent = 'Applying…';
    document
      .querySelectorAll('[data-split-part], #split-keep, #split-cancel')
      .forEach((control) => {
        control.disabled = true;
      });
    try {
      await apiRequest(
        `/projects/${state.project.id}/issues/${original.id}/split/apply`,
        { method: 'POST', body: JSON.stringify(split.request) },
        state.token,
      );
      if (!here() || state.split !== split) return;
      if (split.reviewRecord) discardReviewDraft(split.reviewRecord);
      notify(
        `${split.parts.length} stories added${split.request.keep_original ? '; the original stays' : '; original history preserved'}.`,
      );
      state.split = null;
      if (state.openIssue === original.id) state.openIssue = null;
      commit();
    } catch (error) {
      if (!here() || state.split !== split) return;
      if (!error.retryable && ![401, 403, 408].includes(error.status)) delete split.request;
      if ([404, 409].includes(error.status)) {
        split.conflict = true;
        split.conflictVerified = false;
        try {
          const fresh = await apiRequest(`/issues/${original.id}`, {}, state.token);
          if (!here() || state.split !== split) return;
          if (fresh.id === original.id && fresh.project_id === state.project.id) {
            const source = toIssue(fresh);
            for (const key of ['issues', 'backlog', 'found'])
              state[key] = state[key].filter((item) => item.id !== source.id);
            state.found.push(source);
            split.conflictVerified = true;
          }
        } catch {
          /* Keep the draft and require a verified re-open. */
        }
      }
      if (!here() || state.split !== split) return;
      storeSplitReview(split, split.request ? undefined : operationId);
      notify(error.message || 'Could not split that story.');
    } finally {
      if (here() && state.split === split) {
        split.applying = false;
        render();
      }
    }
  });
  const postComment = async () => {
    if (pendingPastedImage(document.querySelector('#comment-text')))
      return notify('Finish or dismiss the image upload before posting.');
    const scope = commentScope();
    const key = commentKey(scope);
    if (
      !state.commentDraft.trim() ||
      !scope.issueId ||
      commentSends.has(key) ||
      state.comments?.items === null ||
      state.comments?.loading ||
      state.comments?.error
    )
      return;
    const here = workspaceContext();
    commentSends.add(key); // Includes the confirmation dialog, not just the fetch.
    state.commentBusy = true;
    const draft = readCommentDraft(scope).draft;
    const typed = state.commentDraft;
    render({ keepTyped: true });
    try {
      if (!draft) return;
      if (draft.text !== typed) {
        notify('This draft changed in another tab. Review it before sending.');
        return;
      }
      if (draft.pending) {
        const approved = await confirmAction({
          title: 'Retry this comment?',
          description:
            'The previous response was not confirmed. Arc will retry the exact same operation, so it cannot create a duplicate comment.',
          confirmLabel: 'Retry safely',
          cancelLabel: 'Review discussion',
          icon: icon('warning', 24),
        });
        if (!approved || !here() || state.openIssue !== scope.issueId) return;
      }
      const begun = beginCommentPost(scope, draft.revision);
      if (!begun) {
        notify('This draft changed while you were reviewing. Check it before sending.');
        return;
      }
      const pending = begun.draft.pending;
      state.commentRecovery = begun;
      pushCommentDraft(scope, begun.draft);
      render({ keepTyped: true });
      let comment;
      try {
        comment = await apiRequest(
          `/projects/${scope.projectId}/issues/${scope.issueId}/comments`,
          {
            method: 'POST',
            body: JSON.stringify({
              text: pending.text.trim(),
              operation_id: pending.id,
            }),
          },
          state.token,
        );
        if (
          !comment ||
          typeof comment.id !== 'string' ||
          comment.issue_id !== scope.issueId ||
          comment.author_id !== scope.userId ||
          comment.text !== pending.text.trim()
        )
          throw Object.assign(new Error('The saved comment could not be confirmed.'), {
            retryable: true,
          });
      } catch (error) {
        if (!here()) return;
        if (!error.retryable && ![408].includes(error.status))
          syncSettledCommentDraft(
            scope,
            pending,
            settleCommentPost(scope, pending, false),
            begun.draft.revision,
          );
        notify(error.message || 'The comment could not be confirmed.');
        return;
      }
      if (!here()) return;
      syncSettledCommentDraft(
        scope,
        pending,
        settleCommentPost(scope, pending, true),
        begun.draft.revision,
      );
      if (state.comments?.issueId === scope.issueId && state.comments.loading) {
        state.comments.read += 1;
        state.comments.loading = false;
        if (state.comments.items === null) state.comments.loaded = false;
      }
      if (state.comments?.issueId === scope.issueId && Array.isArray(state.comments.items)) {
        if (!state.comments.items.some((item) => item.id === comment.id)) {
          state.comments.items = [...state.comments.items, comment];
          countComments(scope.issueId, 1);
        }
      } else {
        // A later discussion read may already include this comment; sync rather
        // than incrementing a potentially newer board count blindly.
        syncProjectFromApi();
      }
      if (state.threadSummary?.issueId === scope.issueId) state.threadSummary = null;
      notify('Comment posted.');
    } finally {
      commentSends.delete(key);
      if (here()) {
        render({ keepTyped: true });
        if (state.openIssue === scope.issueId) document.querySelector('#comment-text')?.focus();
      }
    }
  };
  document.querySelector('#comment-discard')?.addEventListener('click', async () => {
    if (state.commentBusy) return;
    const scope = commentScope();
    const draft = state.commentRecovery?.draft;
    const here = workspaceContext();
    const approved = await confirmAction({
      title: 'Discard this comment draft?',
      description: draft?.pending
        ? 'This clears the synced draft and its unconfirmed send. If it posted, this does not delete the saved comment. Read the discussion first.'
        : 'This clears the synced unsent comment. Saved comments are unchanged.',
      confirmLabel: 'Discard draft',
      cancelLabel: 'Keep writing',
      icon: icon('warning', 24),
    });
    if (!approved || !here() || state.openIssue !== scope.issueId) return;
    if (!discardCommentDraft(scope, draft))
      notify('The draft changed. Review it before discarding.');
    state.mention = null;
    render({ keepTyped: true });
    document.querySelector('#comment-text')?.focus();
  });
  // Suggest names while an @ is being typed. The list is part of the page, so
  // it repaints only when what it shows changes, not on every keystroke.
  const pick = (member) => {
    // Where the typed @query ends, as recorded when it was typed: the caret
    // read back from the box is lost whenever a repaint loses its focus.
    const end = state.mention.start + 1 + state.mention.query.length;
    const inserted = `@${member.name} `;
    state.commentDraft =
      state.commentDraft.slice(0, state.mention.start) + inserted + state.commentDraft.slice(end);
    storeCommentDraft();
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
    storeCommentDraft();
    const status = document.querySelector('#comment-device-status');
    if (status)
      status.textContent = state.commentRecovery?.persistent
        ? 'Draft saved · syncs while connected · expires after 7 days'
        : 'Draft held in this tab · device storage unavailable';
    const discard = document.querySelector('#comment-discard');
    if (discard) discard.hidden = !state.commentRecovery;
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
          event.stopPropagation();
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
      const commentId = button.dataset.deleteComment;
      const here = workspaceContext();
      const deletions = state.deletingComments;
      if (deletions.has(commentId)) return;
      deletions.add(commentId);
      try {
        const approved = await confirmAction({
          title: 'Delete your comment?',
          description:
            'This permanently removes your comment from the team’s discussion. It cannot be undone.',
          confirmLabel: 'Delete comment',
          cancelLabel: 'Keep comment',
          icon: icon('warning', 24),
        });
        if (!approved || !here() || state.openIssue !== issueId) return;
        render({ keepTyped: true });
        await apiRequest(
          `/projects/${state.project.id}/issues/${issueId}/comments/${commentId}`,
          { method: 'DELETE' },
          state.token,
        );
        if (!here()) return;
        if (state.comments?.issueId === issueId && state.comments.loading) {
          state.comments.read += 1;
          state.comments.loading = false;
          if (state.comments.items === null) state.comments.loaded = false;
        }
        if (state.comments?.issueId === issueId && Array.isArray(state.comments.items)) {
          const existed = state.comments.items.some((comment) => comment.id === commentId);
          state.comments.items = state.comments.items.filter((comment) => comment.id !== commentId);
          if (existed) countComments(issueId, -1);
        } else {
          syncProjectFromApi();
        }
        if (state.threadSummary?.issueId === issueId) state.threadSummary = null;
      } catch (error) {
        if (here())
          notify(
            error.retryable
              ? 'Deletion could not be confirmed. Refresh the discussion to check before trying again.'
              : error.message || 'Could not delete that comment.',
          );
      } finally {
        deletions.delete(commentId);
        if (here()) render({ keepTyped: true });
      }
    };
  });

  const closeIssue = async () => {
    if (state.split?.blocked) {
      const split = state.split;
      const here = workspaceContext();
      const approved = await confirmAction({
        title: 'Close this unsaved split?',
        description:
          'Another tab is confirming the saved split. Local-only edits in this editor will be lost if you close. Copy them first if needed.',
        confirmLabel: 'Close review',
        cancelLabel: 'Keep editing',
        icon: icon('warning', 24),
      });
      if (!approved || !here() || state.split !== split) return;
    }
    const drawer = document.querySelector('#issue-drawer');
    if (
      drawer?.classList.contains('has-unsaved') &&
      !(await confirmAction({
        title: 'Discard your changes?',
        description: 'The unsaved changes to this story will be lost.',
        confirmLabel: 'Discard changes',
        cancelLabel: 'Keep editing',
        danger: true,
      }))
    )
      return;
    const issueId = state.openIssue;
    state.openIssue = null;
    // Found stories are held only while one is open; the next search refetches.
    state.found = [];
    render();
    queueMicrotask(() => document.querySelector(`.issue-card[data-issue="${issueId}"]`)?.focus());
  };
  // The checklist saves as each box is ticked, without the rest of the panel:
  // anything else being edited there stays as typed, waiting for Save.
  const saveChecklist = async (change, retry = false) => {
    const issue = allStories().find((item) => item.id === state.openIssue);
    if (!issue) return;
    const previous = issue.checklist;
    const priorMutation =
      state.checklistMutation?.issueId === issue.id ? state.checklistMutation : null;
    const nextChecklist = retry ? priorMutation.checklist : change(issue.checklist || []);
    if (
      priorMutation?.conflict ||
      (priorMutation &&
        !retry &&
        JSON.stringify(nextChecklist) !== JSON.stringify(priorMutation.checklist))
    )
      return;
    const version = priorMutation?.expectedVersion ?? issue.version;
    state.checklistMutation = {
      issueId: issue.id,
      checklist: nextChecklist,
      expectedVersion: version,
      loading: true,
      error: '',
    };
    issue.checklist = nextChecklist;
    render({ keepTyped: true });
    try {
      const saved = await apiRequest(
        `/projects/${state.project.id}/issues/${issue.id}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ checklist: issue.checklist, expected_version: version }),
        },
        state.token,
      );
      // Its version moved on; the panel's own Save must send the new one.
      issue.version = saved.version;
      if (state.issueEdit?.id === issue.id && state.issueEdit.version === version) {
        state.issueEdit.version = saved.version;
      }
      issue.checklist = saved.checklist;
      state.checklistMutation = null;
      persist();
      render({ keepTyped: true });
      return true;
    } catch (error) {
      issue.checklist = previous;
      state.checklistMutation = {
        issueId: issue.id,
        checklist: nextChecklist,
        expectedVersion: version,
        loading: false,
        conflict: error.status === 409,
        error: error.message || 'Could not save the checklist.',
      };
      render({ keepTyped: true });
      notify(error.message || 'Could not save the checklist.');
      return error;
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
    saveChecklist((items) => [...items, { text }]).then((saved) => {
      if (saved === true) document.querySelector('[data-check-new]')?.focus();
    });
  });
  document
    .querySelector('#checklist-retry')
    ?.addEventListener('click', () => saveChecklist(null, true));
  document.querySelector('#checklist-refresh')?.addEventListener('click', async () => {
    const mutation = state.checklistMutation;
    if (!mutation?.conflict || mutation.issueId !== state.openIssue) return;
    const issueId = mutation.issueId;
    const here = workspaceContext();
    try {
      const latest = await apiRequest(`/issues/${issueId}`, {}, state.token);
      if (!here() || state.openIssue !== issueId || state.checklistMutation !== mutation) return;
      const issue = allStories().find((item) => item.id === issueId);
      if (!issue) return;
      issue.checklist = latest.checklist || [];
      issue.version = latest.version;
      state.checklistMutation = {
        issueId,
        refreshed: true,
        error: 'The latest checklist is loaded. Review it, then make your checklist change again.',
      };
      render({ keepTyped: true });
    } catch (error) {
      if (!here() || state.checklistMutation !== mutation) return;
      mutation.refreshError = error.message || 'Could not refresh the story.';
      render({ keepTyped: true });
    }
  });
  document.querySelector('#checklist-dismiss')?.addEventListener('click', () => {
    state.checklistMutation = null;
    render({ keepTyped: true });
  });
  document.querySelector('#acceptance-review')?.addEventListener('click', async () => {
    const issue = allStories().find((item) => item.id === state.openIssue);
    if (!issue || state.acceptanceReview?.loading) return;
    const here = workspaceContext();
    const review = { issueId: issue.id, loading: true, criteria: [], note: '' };
    state.acceptanceReview = review;
    render({ keepTyped: true });
    try {
      const draft = await apiRequest(
        `/projects/${state.project.id}/stories/draft`,
        {
          method: 'POST',
          body: JSON.stringify({
            idea: `${issue.title}. ${issue.description || ''} Propose testable acceptance criteria and important edge cases only.`,
          }),
        },
        state.token,
      );
      if (!here() || state.acceptanceReview !== review || state.openIssue !== issue.id) return;
      review.loading = false;
      review.criteria = (draft.acceptance || []).filter(
        (criterion) =>
          !(issue.checklist || []).some(
            (item) => item.text.trim().toLowerCase() === criterion.trim().toLowerCase(),
          ),
      );
      review.note =
        draft.generated_by === 'rules'
          ? 'A model is needed to propose story-specific criteria.'
          : `Proposed by ${draft.generated_by}; review product intent before adding.`;
    } catch (error) {
      if (!here() || state.acceptanceReview !== review || state.openIssue !== issue.id) return;
      review.loading = false;
      review.error = error.message || 'Could not review acceptance quality.';
    }
    render({ keepTyped: true });
  });
  document.querySelector('#acceptance-cancel')?.addEventListener('click', () => {
    state.acceptanceReview = null;
    render({ keepTyped: true });
  });
  document.querySelector('#acceptance-add')?.addEventListener('click', async (event) => {
    const review = state.acceptanceReview;
    if (!review || review.issueId !== state.openIssue) return;
    const selectedCriteria = [...document.querySelectorAll('[data-acceptance-proposal]')]
      .filter((box) => box.checked)
      .map((box) => Number(box.dataset.acceptanceProposal));
    const selected = selectedCriteria.map((index) => review.criteria[index]);
    if (!selected.length) return notify('Select at least one criterion to add.');
    event.currentTarget.disabled = true;
    const saved = await saveChecklist((items) => [...items, ...selected.map((text) => ({ text }))]);
    if (saved !== true) {
      review.selectedCriteria = selectedCriteria;
      review.saveError = saved?.message || 'Could not save the selected criteria.';
      review.saveConflict = saved?.status === 409;
      render({ keepTyped: true });
      return;
    }
    state.acceptanceReview = null;
    render({ keepTyped: true });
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
  document.querySelector('#issue-use-latest')?.addEventListener('click', async () => {
    const approved = await confirmAction({
      title: 'Use the latest saved story?',
      description: 'Your unsaved draft is replaced by the version saved since.',
      confirmLabel: 'Use latest',
      cancelLabel: 'Keep my draft',
    });
    if (!approved) return;
    state.issueEdit = null;
    render();
  });
  document.querySelector('#issue-keep-draft')?.addEventListener('click', () => {
    const current = allStories().find((issue) => issue.id === state.openIssue);
    if (!current) return;
    state.issueEdit = {
      id: current.id,
      version: current.version,
      before: issueFields(current),
      dirty: true,
      conflict: false,
    };
    render({ keepTyped: true });
  });
  document.querySelector('#issue-drawer')?.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    closeIssue();
  });
  document
    .querySelectorAll(
      '#issue-drawer .story-fields input:not([data-check-item]):not([data-check-new]), #issue-drawer .story-fields textarea, #issue-drawer .story-fields select',
    )
    .forEach((field) => {
      const markDirty = () => {
        if (field.id === 'issue-description') state.editingDescription = state.openIssue;
        if (state.issueEdit) state.issueEdit.dirty = true;
        document.querySelector('#issue-drawer')?.classList.add('has-unsaved');
        const status = document.querySelector('.drawer-save-state');
        if (status) status.textContent = 'Unsaved changes';
      };
      field.addEventListener('input', markDirty);
      field.addEventListener('change', markDirty);
    });
  document.querySelector('#save-issue')?.addEventListener('click', async (event) => {
    if (pendingPastedImage(document.querySelector('#issue-description')))
      return notify('Finish or dismiss the image upload before saving.');
    const button = event.currentTarget;
    if (state.issueEdit?.id === button.dataset.issue) state.issueEdit.error = null;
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
        delivery_risk_reason: document.querySelector('#issue-delivery-risk')?.value || null,
      };
      const baseline = state.issueEdit?.id === issue.id ? state.issueEdit : null;
      const before = baseline?.before || issueFields(issue);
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
      const projectId = state.project.id;
      const token = state.token;
      const issueId = button.dataset.issue;
      const saved = await apiRequest(
        `/projects/${state.project.id}/issues/${button.dataset.issue}`,
        // The version this drawer was opened with. If someone has saved since,
        // the server refuses rather than quietly burying their edit.
        {
          method: 'PATCH',
          body: JSON.stringify({
            ...changes,
            expected_version: baseline?.version ?? issue.version,
          }),
        },
        state.token,
      );
      const reverse = Object.fromEntries(
        Object.keys(changes).map((field) => [field, before[field]]),
      );
      state.openIssue = null;
      placeStory(saved);
      commit();
      notify('Story updated.', async () => {
        try {
          await apiRequest(
            `/projects/${projectId}/issues/${issueId}`,
            {
              method: 'PATCH',
              body: JSON.stringify({ ...reverse, expected_version: saved.version }),
            },
            token,
          );
          if (state.project?.id === projectId) commit();
          notify('Story changes undone.');
        } catch (error) {
          notify(error.message || 'Could not undo those story changes.');
          if (state.project?.id === projectId) commit();
        }
      });
    } catch (error) {
      notify(error.message || 'Could not save that story.');
      if (/changed this story/.test(error.message || '')) {
        if (state.issueEdit) state.issueEdit.conflict = true;
        // Keep the draft visible so the author can copy or reconcile it.
        await syncProjectFromApi();
        const status = document.querySelector('.drawer-save-state');
        if (status) status.textContent = 'Story changed. Review the latest version below.';
        const save = document.querySelector('#save-issue');
        if (save) {
          save.disabled = false;
          save.textContent = 'Save changes';
        }
        return;
      }
      if (state.issueEdit?.id === button.dataset.issue) {
        state.issueEdit.error = error.message || 'Could not save that story.';
        render({ keepTyped: true });
      } else {
        button.disabled = false;
        button.textContent = 'Save changes';
      }
    }
  });
  document.querySelector('#log-work')?.addEventListener('click', () => modal('work'));
  // The timer: each change comes back from the server as the timer now stands.
  const timerAction = async (path, body) => {
    if (state.timerBusy) return;
    if (state.timerRequest && path !== 'retry')
      return notify('Confirm the pending timer change first.');
    if (
      path !== 'retry' &&
      path === '' &&
      state.timer &&
      state.timer.issue_id !== body?.issue_id &&
      !(await confirmAction({
        title: 'Switch the timer?',
        description: `${state.timer.label} is stopped and its time logged before the new story starts.`,
        confirmLabel: 'Stop and switch',
      }))
    )
      return;
    const here = workspaceContext();
    const request =
      path === 'retry'
        ? state.timerRequest
        : {
            workspaceId: state.project.id,
            userId: state.user.id,
            projectId: path ? state.timer?.project_id || state.project.id : state.project.id,
            path,
            body: {
              ...body,
              operation_id: crypto.randomUUID(),
              expected_run_id: state.timer?.run_id || null,
              expected_version: state.timer?.version,
            },
          };
    if (!request || request.workspaceId !== state.project.id || request.userId !== state.user.id)
      return;
    state.timerRequest = request;
    state.timerBusy = true;
    state.timerEpoch += 1;
    persist();
    render({ keepTyped: true });
    try {
      const result = await apiRequest(
        `/projects/${request.projectId}/timer${request.path}`,
        { method: 'POST', body: JSON.stringify(request.body) },
        state.token,
      );
      if (!here()) return;
      // A receipt can describe an older run. Read current state; never revive it.
      const current = await apiRequest(`/projects/${state.project.id}/timer`, {}, state.token);
      if (!here()) return;
      state.timer = current ? { ...current, readAt: Date.now() } : null;
      state.timerRequest = null;
      if (request.path === '/stop')
        notify(
          result.logged_hours
            ? `${result.logged_hours}h logged on ${result.label}.`
            : 'Under a minute, so nothing was logged.',
        );
      syncProjectFromApi();
    } catch (error) {
      if (!here()) return;
      if (!error.retryable) {
        state.timerRequest = null;
        try {
          const current = await apiRequest(`/projects/${state.project.id}/timer`, {}, state.token);
          if (!here()) return;
          state.timer = current ? { ...current, readAt: Date.now() } : null;
        } catch {
          /* The workspace refresh below exposes an unavailable read. */
        }
        syncProjectFromApi();
      }
      notify(error.message || 'The timer did not respond.');
    } finally {
      if (here()) {
        state.timerBusy = false;
        persist();
        render({ keepTyped: true });
      }
    }
  };
  document.querySelectorAll('#time-issue, #timer-start, #timer-story').forEach((control) => {
    control.disabled = state.timerBusy || Boolean(state.timerRequest);
  });
  document.querySelector('#timer-retry')?.addEventListener('click', () => timerAction('retry'));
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
  document
    .querySelectorAll('#timer-stop, #topbar-timer-stop, #drawer-timer-stop')
    .forEach((button) => button.addEventListener('click', () => timerAction('/stop')));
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
  document.querySelector('#side-logout')?.addEventListener('click', () => requestSignOut());
  document.querySelector('#open-account')?.addEventListener('click', () => {
    modal('account');
    // The button is about two-step sign-in: land on that section, not the top.
    requestAnimationFrame(() =>
      document.querySelector('.two-factor')?.scrollIntoView?.({ block: 'start' }),
    );
  });
  document.querySelector('#ai-status-retry')?.addEventListener('click', () => {
    state.aiError = '';
    state.ai = undefined;
    render({ keepTyped: true });
  });
  // What writes for this project, and your devices: read when a page shows them.
  if (['settings', 'memory'].includes(state.view) && state.ai === undefined && state.project?.id) {
    const here = workspaceContext();
    state.ai = null;
    state.aiError = '';
    apiRequest(`/projects/${state.project.id}/ai`, {}, state.token)
      .then((ai) => {
        if (here()) state.ai = ai;
      })
      .catch((error) => {
        if (!here()) return;
        // A failed read is a settled state, not another automatic fetch on
        // every repaint. Retry is deliberate, so offline Arc cannot spin.
        state.ai = null;
        state.aiError = error.message || 'Could not read the model settings.';
      })
      .finally(() => {
        if (here()) repaintLater();
      });
  }
  const loadSessions = () => {
    if (state.sessionsLoading) return;
    const token = state.token;
    const sameAccount = () => state.token === token;
    state.sessionsLoading = true;
    state.sessionsError = '';
    if (state.sessions === undefined) state.sessions = null;
    apiRequest('/auth/me/sessions', {}, state.token)
      .then((sessions) => {
        if (!Array.isArray(sessions)) throw new Error('Could not read the active session list.');
        if (sameAccount()) state.sessions = sessions;
      })
      .catch((error) => {
        if (!sameAccount()) return;
        if (error.status === 401) {
          clearSession('Your session has expired. Sign in to continue.');
          return;
        }
        state.sessionsError = error.message || 'Could not load active sessions.';
      })
      .finally(() => {
        if (sameAccount()) state.sessionsLoading = false;
        repaintLater();
      });
  };
  if (state.view === 'settings' && state.sessions === undefined) loadSessions();
  document.querySelector('#sessions-retry')?.addEventListener('click', () => {
    loadSessions();
    render();
  });
  const endSessions = async (ids) => {
    if (!ids.length) return;
    const token = state.token;
    const sameAccount = () => state.token === token;
    const device =
      state.sessions?.find((session) => session.id === ids[0])?.device || 'that device';
    const approved = await confirmAction({
      title: ids.length === 1 ? 'Sign out this device?' : 'Sign out your other devices?',
      description:
        ids.length === 1
          ? `End your session on ${device}? You’ll stay signed in here.`
          : 'End your sessions on the other listed browsers and devices? You’ll stay signed in here.',
      confirmLabel: ids.length === 1 ? 'Sign out device' : 'Sign out other devices',
      cancelLabel: 'Keep signed in',
      icon: icon('logout', 24),
    });
    if (!approved || !sameAccount()) return;
    try {
      for (const id of ids) {
        if (!sameAccount()) return;
        await apiRequest(`/auth/me/sessions/${id}`, { method: 'DELETE' }, token);
        if (!sameAccount()) return;
        // Keep successful revocations visible if a later device fails.
        state.sessions = (state.sessions || []).filter((session) => session.id !== id);
      }
      notify(
        ids.length === 1 ? 'That device is signed out.' : 'Your other devices are signed out.',
      );
    } catch (error) {
      if (!sameAccount()) return;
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
const planSprint = async ({ backlog = state.planningIncludeBacklog, rebalance = false } = {}) => {
  if (state.applyingPlan || state.planning) return;
  const sprint = planningSprint();
  if (!state.sprints.length || sprint.closed_at)
    return notify('Create an open sprint before planning it.');
  const path = `/projects/${state.project.id}/sprints/${sprint.id}`;
  const here = workspaceContext();
  const mine = ++planRead;
  state.planningIncludeBacklog = Boolean(backlog);
  state.view = 'plan';
  state.planning = true;
  render();
  const query = new URLSearchParams();
  const scenario = state.planningScenario || 'balanced';
  query.set('headroom', { safe: '0.25', balanced: '0.15', aggressive: '0' }[scenario] || '0.15');
  if (backlog) query.set('include_backlog', 'true');
  if (rebalance) query.set('rebalance', 'true');
  try {
    const plan = await apiRequest(`${path}/plan?${query}`, { method: 'POST' }, state.token);
    if (!here() || mine !== planRead || planningSprint().id !== sprint.id) return;
    state.plan = {
      ...plan,
      backlog,
      rebalance,
      scenario,
      edits: {},
      allowOverCapacity: false,
      sprintSnapshot: { start: sprint.start, end: sprint.end, commitment: sprint.commitment },
    };
  } catch (error) {
    if (!here() || mine !== planRead) return;
    notify(error.message || 'Could not plan this sprint.');
  } finally {
    if (here() && mine === planRead) {
      state.planning = false;
      persist();
      render();
    }
  }
};
/**
 * End this session on the server -- or, with `everywhere`, every session the
 * account has -- and forget the cached workspace.
 */
const signOut = async ({ everywhere = false } = {}) => {
  const token = state.token;
  // Clear private data immediately; revoke the captured, not a newer, token.
  clearSession('You’re signed out on this device.');
  const epoch = state.workspaceEpoch;
  render();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    await apiRequest(
      `/auth/logout${everywhere ? '?everywhere=true' : ''}`,
      { method: 'POST', signal: controller.signal },
      token,
    );
    if (!state.token && state.workspaceEpoch === epoch) {
      state.sessionNotice = everywhere
        ? 'You’re signed out on every device.'
        : 'You’re signed out on this device.';
      const notice = document
        .querySelector('#auth-form[data-mode="signin"]')
        ?.closest('.entry-card')
        ?.querySelector('.entry-description');
      if (notice) notice.textContent = state.sessionNotice;
    }
  } catch {
    if (!state.token && state.workspaceEpoch === epoch) {
      state.sessionNotice = everywhere
        ? 'Signed out locally. We couldn’t confirm sign-out on your other devices. Sign in and try again when you’re connected.'
        : 'Signed out locally. We couldn’t revoke the server session. Sign in and retry when you’re connected.';
      const notice = document
        .querySelector('#auth-form[data-mode="signin"]')
        ?.closest('.entry-card')
        ?.querySelector('.entry-description');
      if (notice) notice.textContent = state.sessionNotice;
    }
  } finally {
    clearTimeout(timeout);
  }
};

let signOutPrompt = false;
const requestSignOut = async ({ everywhere = false } = {}) => {
  if (signOutPrompt || !state.token) return;
  signOutPrompt = true;
  const token = state.token;
  const userId = state.user?.id;
  const details = [];
  if (state.timer?.running)
    details.push(
      'Your focus timer will keep running. Pause or stop it before signing out if you’re finished.',
    );
  if (
    state.timerRequest ||
    state.plan?.approvalRequest ||
    state.reviewDrafts.some(({ record }) => record.request) ||
    state.journalRecovery?.pending ||
    state.commentRecovery?.draft.pending ||
    state.commentBusy ||
    hasCommentDrafts(state.user?.id, { pendingOnly: true }) ||
    state.journalSaving ||
    state.applyingPlan
  )
    details.push(
      'A save still needs confirmation. Stay here and check its result before signing out.',
    );
  const editedForm = [
    ...document.querySelectorAll('#modal-form input, #modal-form textarea, #modal-form select'),
  ].some(
    (field) =>
      field.type !== 'hidden' &&
      (field.tagName === 'SELECT'
        ? field.value !==
          ([...field.options].find((option) => option.defaultSelected) || field.options[0])?.value
        : field.type === 'checkbox'
          ? field.checked !== field.defaultChecked
          : field.value !== field.defaultValue),
  );
  if (
    state.issueEdit?.dirty ||
    state.commentDraft ||
    hasCommentDrafts(state.user?.id) ||
    state.askDraft ||
    state.journalDraft ||
    state.reviewDrafts.length ||
    editedForm
  )
    details.push(
      'Unsaved changes and device drafts will be cleared. Saved work stays in your workspace.',
    );
  try {
    const approved = await confirmAction({
      title: everywhere ? 'Sign out everywhere?' : 'Sign out of Arc?',
      description: everywhere
        ? 'This will end your sessions on every browser and device, including this one. Device drafts in this browser will be cleared.'
        : 'You’ll be signed out on this device. Your other devices will stay signed in. Device drafts in this browser will be cleared.',
      confirmLabel: everywhere ? 'Sign out everywhere' : 'Sign out',
      cancelLabel: 'Stay signed in',
      details,
      icon: icon('logout', 24),
    });
    if (approved && state.token === token && state.user?.id === userId)
      await signOut({ everywhere });
  } finally {
    signOutPrompt = false;
  }
};
const newSprint = () => {
  // Numbering from the count collides after a sprint is deleted, or when a
  // team names sprints themselves. Take the next number nothing is using.
  const used = new Set(state.sprints.map((sprint) => sprint.name));
  let next = state.sprints.length + 1;
  while (used.has(`Sprint ${String(next).padStart(2, '0')}`)) next += 1;
  const name = `Sprint ${String(next).padStart(2, '0')}`;
  const latest = state.sprints
    .filter((sprint) => !sprint.closed_at)
    .map((sprint) => sprint.end)
    .filter(Boolean)
    .sort()
    .at(-1);
  const today = projectDay();
  const start = new Date(`${latest && latest >= today ? latest : today}T12:00:00`);
  if (latest && latest >= today) start.setDate(start.getDate() + 1);
  const end = new Date(start);
  end.setDate(start.getDate() + 13);
  if (!state.project?.id) return modal('project');
  modal('sprint', {
    name,
    start: localDay(start),
    end: localDay(end),
    commitment: activeSprint().commitment || 40,
  });
};
document.addEventListener(
  'submit',
  async (event) => {
    const form = event.target;
    if (!form.matches('#auth-form')) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (form.getAttribute('aria-busy') === 'true') return;
    const data = Object.fromEntries(new FormData(form));
    const mode = form.dataset.mode;
    const button = form.querySelector('.auth-submit');
    const error = form.querySelector('#auth-error');
    error.classList.remove('ok');
    error.textContent = '';
    if (mode === 'signin' && form.dataset.step === 'email') {
      const profile = emailProfile(data.email);
      if (!profile) {
        error.textContent = 'Enter a valid email address to continue.';
        error.focus();
        return;
      }
      state.authEmail = profile.email;
      document.body.innerHTML = authTemplate('signin');
      bind();
      document.querySelector('#auth-password')?.focus();
      return;
    }
    form.setAttribute('aria-busy', 'true');
    button.disabled = true;
    button.textContent =
      mode === 'forgot' ? 'Sending link…' : mode === 'signup' ? 'Creating account…' : 'Signing in…';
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
      error.focus();
      button.disabled = false;
      button.innerHTML = `${authSubmitLabel(mode)}`;
    } finally {
      form.removeAttribute('aria-busy');
    }
  },
  true,
);
document.addEventListener(
  'click',
  async (event) => {
    if (!event.target.closest('#accept-invite') || !state.inviteId) return;
    event.stopImmediatePropagation();
    if (state.inviteRequest || !state.token || !state.user) return;
    const attempt = { id: state.inviteId, token: state.token, userId: state.user.id };
    state.inviteRequest = attempt;
    state.inviteError = '';
    const current = () =>
      state.inviteRequest === attempt &&
      state.inviteId === attempt.id &&
      state.token === attempt.token &&
      state.user?.id === attempt.userId;
    render();
    try {
      const project = await apiRequest(
        `/invitations/${attempt.id}/accept`,
        { method: 'POST' },
        attempt.token,
      );
      if (!current()) return;
      if (
        !project?.id ||
        !Array.isArray(project.member_ids) ||
        !project.member_ids.includes(attempt.userId)
      )
        throw new Error(
          'The joined project could not be confirmed. Check your projects before retrying.',
        );
      resetWorkspace();
      state.project = project;
      state.inviteId = '';
      state.inviteRequest = null;
      window.history.replaceState({}, '', '/app');
      commit();
      notify('You joined the project.');
    } catch (error) {
      if (!current()) return;
      state.inviteError = error.message || 'This invitation could not be accepted.';
      state.inviteRequest = null;
      render();
      document.querySelector('#invitation-error')?.focus();
    }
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
  const here = workspaceContext();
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
    if (!here() || state.project?.id !== projectId) return;
    state.digest = { ...digest, projectId };
    render();
  } catch {
    /* Only ever a convenience: the activity feed below has the same news. */
  }
};
/** Draft a sprint's retrospective, on the sprints page. */
const openRetro = async (sprintId) => {
  const here = workspaceContext();
  const proposal = { sprintId, data: null, loading: true };
  state.retro = proposal;
  state.view = 'sprints';
  render();
  try {
    const data = await apiRequest(
      `/projects/${state.project.id}/sprints/${sprintId}/retro`,
      { method: 'POST' },
      state.token,
    );
    if (!here() || state.retro !== proposal) return;
    proposal.data = data;
    proposal.loading = false;
  } catch (error) {
    if (!here() || state.retro !== proposal) return;
    proposal.loading = false;
    proposal.error = error.message || 'Could not draft the retrospective.';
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
  const controller = new AbortController();
  state.askController = controller;
  const workspaceHere = workspaceContext();
  const here = () => workspaceHere() && state.askController === controller;
  const history = state.askThread
    .filter((turn) => !turn.interrupted && !turn.streaming)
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
    const reply = await assistantStream(
      `/projects/${state.project.id}/assistant/stream`,
      { question: text, history },
      state.token,
      {
        signal: controller.signal,
        onText: (piece) => {
          if (!here()) return;
          turn.content += piece;
          const live = document.querySelector('#ask-live');
          if (live) live.textContent = turn.content;
          else render();
          const thread = document.querySelector('#ask-thread');
          if (thread) thread.scrollTop = thread.scrollHeight;
        },
      },
    );
    if (!here()) return;
    // The checked answer replaces what was shown: it is what counts.
    Object.assign(turn, {
      content: reply.answer,
      sources: reply.sources,
      actions: reply.actions,
      generated_by: reply.generated_by,
      streaming: false,
    });
  } catch (error) {
    if (!here()) return;
    Object.assign(turn, {
      content: `${turn.content ? `${turn.content}\n\n` : ''}${error.message || 'That did not work.'}`,
      generated_by: '',
      interrupted: true,
      sources: [],
      actions: [],
      streaming: false,
    });
  } finally {
    if (here()) {
      state.askController = null;
      state.asking = false;
      render();
      if (state.askOpen) document.querySelector('#ask-text')?.focus();
    }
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
    action.reviewing = false;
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
let listeningToken = '';
let listeningController = null;
let rereading;
const listenForChanges = () => {
  const projectId = state.project?.id;
  const token = state.token;
  if (!projectId || !token) {
    listeningController?.abort();
    listeningController = null;
    listening = '';
    listeningToken = '';
    return;
  }
  if (
    listening === projectId &&
    listeningToken === token &&
    listeningController &&
    !listeningController.signal.aborted
  )
    return;
  listeningController?.abort();
  const controller = new AbortController();
  listeningController = controller;
  listening = projectId;
  listeningToken = token;
  const changed = () => {
    if (controller.signal.aborted || state.project?.id !== projectId || state.token !== token)
      return;
    // A burst of changes is one re-read.
    clearTimeout(rereading);
    rereading = setTimeout(() => {
      if (controller.signal.aborted || state.project?.id !== projectId || state.token !== token)
        return;
      syncProjectFromApi();
      setTimeout(() => {
        if (!controller.signal.aborted && state.project?.id === projectId && state.token === token)
          checkNews();
      }, 300);
    }, 400);
  };
  void listenToProjectEvents({
    projectId,
    token,
    signal: controller.signal,
    onChange: changed,
  }).finally(() => {
    if (listeningController !== controller) return;
    listeningController = null;
    listening = '';
    listeningToken = '';
  });
};
/** Mark some notifications read -- or, with none named, all of them. */
const readNews = async (ids) => {
  const token = state.token;
  try {
    const inbox = await apiRequest(
      '/auth/me/notifications/read',
      { method: 'POST', body: JSON.stringify(ids ? { ids } : {}) },
      token,
    );
    if (token !== state.token) return;
    state.inbox = inbox;
    const actions = state.workspaceData?.actions;
    if (Array.isArray(actions?.items)) {
      actions.items.forEach((item) => {
        if (item.kind === 'story' && (!ids || ids.includes(item.key.replace('story:', ''))))
          item.read = true;
      });
      actions.unread = actions.items.filter((item) => !item.read).length;
    }
    persist();
    render();
  } catch (error) {
    if (token === state.token) notify(error.message || 'Could not update your notifications.');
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
  if (!state.project) {
    try {
      const invites = await apiRequest('/company-invitations', {}, state.token);
      if (invites?.length || state.organizations?.length) {
        state.view = 'company';
        commit();
        return;
      }
    } catch {
      /* Existing setup remains available during discovery failures. */
    }
    modal('project');
  } else commit();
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
/**
 * Back from Slack, GitHub or a calendar with a sealed answer only this server
 * can open; finishing it with this session proves who started it.
 */
const finishConnection = async () => {
  const back = new URLSearchParams(location.hash.slice(1));
  const calendar = back.get('calendar-connect');
  if (!back.has('connect') && !calendar && !back.has('connect-error')) return;
  const page = calendar || back.get('connect-error')?.includes('alendar') ? 'personal' : 'settings';
  window.history.replaceState({}, '', `${location.pathname}${location.search}#${page}`);
  state.view = page;
  if (back.has('connect-error')) return notify(back.get('connect-error'));
  if (!state.token) return notify('Sign in, then connect again.');
  try {
    if (calendar) {
      await apiRequest(
        '/auth/me/calendars/complete',
        { method: 'POST', body: JSON.stringify({ sealed: calendar }) },
        state.token,
      );
      notify('Calendar connected. Refresh busy times to bring them in.');
      await refreshWorkspace();
    } else if (back.get('provider') === 'github') {
      // Authorised: now pick which repository sends its events here.
      const sealed = back.get('connect');
      const repositories = await apiRequest(
        '/integrations/connect/repositories',
        { method: 'POST', body: JSON.stringify({ sealed }) },
        state.token,
      );
      if (!repositories.length)
        notify('GitHub shows no repository you administer. Ask an admin to connect one.');
      else {
        state.githubPick = { sealed, repositories };
        notify('Pick the repository to connect.');
      }
    } else {
      state.integrations = await apiRequest(
        '/integrations/connect/complete',
        { method: 'POST', body: JSON.stringify({ sealed: back.get('connect') }) },
        state.token,
      );
      notify('Connected.');
    }
  } catch (error) {
    notify(error.message || 'Could not finish connecting.');
  }
  render();
};
/** Which providers this server offers on its sign-in page. */
const loadProviders = async () => {
  try {
    const offered = await apiRequest('/auth/providers');
    state.providers = offered.providers || [];
    state.desktopDownload = offered.desktop_download_url || '';
    // Discovering providers must not erase credentials or bounce a reset/2FA
    // form back to sign-in while someone is typing.
    const slot = document.querySelector('#auth-providers');
    const form = document.querySelector('#auth-form');
    if (!state.user && slot && form) slot.innerHTML = providerButtons(form.dataset.mode);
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
const sessionClockInterval = setInterval(() => {
  if (typeof document === 'undefined') return clearInterval(sessionClockInterval);
  const clock = document.querySelector('#session-clock');
  if (clock && state.sessionClock?.startedAt) clock.textContent = sessionTime();
}, 1000);
sessionClockInterval?.unref?.();
const storyClockInterval = setInterval(() => {
  if (typeof document === 'undefined') return clearInterval(storyClockInterval);
  if (!state.timer?.running) return;
  const seconds = timerSeconds();
  const text = [Math.floor(seconds / 3600), Math.floor((seconds % 3600) / 60), seconds % 60]
    .map((part) => String(part).padStart(2, '0'))
    .join(':');
  document
    .querySelectorAll('#timer-clock, .topbar-timer-clock')
    .forEach((face) => (face.textContent = text));
}, 1000);
storyClockInterval?.unref?.();
// The browser's own offer to install the app, kept for the sidebar's button.
window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  state.installPrompt = event;
  if (state.user) render();
});
/** The sign-up-free demo: a guest account with a filled workspace, gone in a day. */
const startDemo = async (button) => {
  if (button) {
    button.disabled = true;
    button.textContent = 'Setting up your demo…';
  }
  // A whole team's sprints and history are written for the guest: on the hosted
  // database that takes a while, and a silent screen reads as broken.
  notify('Setting up a demo workspace with a team and sprints. This takes up to half a minute.');
  try {
    const body = await authRequest('demo', {});
    await signedIn(body.user, body.access_token);
  } catch (error) {
    notify(error.message || 'Could not open the demo.');
    if (button) {
      button.disabled = false;
      button.textContent = 'Try the demo, no sign-up';
    }
  }
};
document.addEventListener('click', async (event) => {
  const demo = event.target.closest('#try-demo');
  if (demo) return startDemo(demo);
  if (!event.target.closest('#guest-signup')) return;
  signOut(); // clears the session at once; revoking it can finish in the background
  authMode = 'signup';
  render();
});
// The landing page's "Try the demo" arrives as /login?mode=demo.
if (new URLSearchParams(location.search).get('mode') === 'demo') {
  window.history.replaceState({}, '', location.pathname);
  // After the first paint, so its button can say what is happening meanwhile.
  if (!state.token) setTimeout(() => startDemo(document.querySelector('#try-demo')));
}
// Before the first paint, which rewrites the address to the current page.
finishConnection();
render();
finishProviderSignIn();
linkSlack();
loadProviders();
if (state.verifyToken) confirmEmail();
openLinkedStory();
checkNews();
// A minute is soon enough to hear about a mention, and cheap: one small read.
const newsInterval = setInterval(checkNews, 60_000);
newsInterval?.unref?.();
const organizationInterval = setInterval(() => {
  if (state.user && state.token && !state.organizationLoading) refreshOrganization();
}, 60_000);
organizationInterval?.unref?.();
syncProjectsFromApi();
syncProjectFromApi();
