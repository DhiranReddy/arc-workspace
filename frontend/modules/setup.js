/**
 * First-run checklist.
 *
 * A new workspace is a dashboard of zeros, which teaches a lead nothing. These
 * steps are the product's actual loop -- capacity in, stories in, assignment
 * out -- in the order they have to happen. Each one reads real state, so it
 * cannot claim progress that is not there, and the whole thing disappears for
 * good once the workspace is running.
 */
import { isLead, pendingInvites, state } from './state.js';

export const setupSteps = () => {
  const me = state.members.find((member) => member.id === state.user?.id);
  const assigned = state.issues.filter((issue) => issue.assignee).length;
  // A closed sprint means the loop has run once: the steps it needed stay
  // done, rather than the list going backwards while the next sprint is set up.
  const ranOne = state.sprints.some((sprint) => sprint.closed_at);
  if (state.project?.access_policy === 2 && !isLead()) {
    return [
      {
        id: 'profile',
        label: 'Introduce your strengths',
        hint: 'Your hours and skills help the team plan fairly.',
        done: Boolean(me?.skills),
        action: 'go-team',
        cta: 'Set profile',
      },
      {
        id: 'rhythm',
        label: 'Shape your workday',
        hint: 'Timezone, quiet hours and protected focus.',
        done: Boolean(state.workspaceData?.workspace?.onboarding?.[0]?.complete),
        action: 'go-personal',
        cta: 'Your rhythm',
      },
      {
        id: 'work',
        label: 'Find your next step',
        hint: 'Start with the work assigned to you.',
        done: state.issues.some(
          (issue) => issue.assignee === state.user?.id && issue.status !== 'todo',
        ),
        action: 'go-work',
        cta: 'Open sprint',
      },
    ];
  }
  return [
    {
      id: 'project',
      label: 'Create a project',
      hint: 'Your team’s workspace.',
      done: Boolean(state.project?.id),
      action: 'new-project',
      cta: 'Create',
    },
    {
      id: 'profile',
      label: 'Add your hours and skills',
      hint: 'The planner assigns against these.',
      done: Boolean(me?.skills),
      action: 'go-team',
      cta: 'Set them',
    },
    {
      id: 'team',
      label: 'Invite your team',
      hint: 'Everyone’s capacity counts toward the sprint.',
      done: state.members.length > 1 || pendingInvites().length > 0,
      action: 'invite',
      cta: 'Invite',
    },
    {
      id: 'sprint',
      label: 'Start a sprint',
      hint: 'Set the dates and what you are committing to.',
      done: state.sprints.length > 0,
      action: 'new-sprint',
      cta: 'Start one',
    },
    {
      id: 'stories',
      label: 'Add the work',
      hint: 'Describe each story. Points can wait.',
      done: ranOne || state.issues.length + state.backlog.length > 0,
      action: 'new-issue',
      cta: 'Add a story',
    },
    {
      id: 'plan',
      label: 'Let it assign the work',
      hint: 'Estimates and owners, against real availability.',
      done: ranOne || (state.issues.length > 0 && assigned === state.issues.length),
      action: 'go-plan',
      cta: 'Plan the sprint',
    },
  ];
};

/** True while the workspace is still being set up and the lead still wants the list.
 *
 * Dismissable because not every step applies to everyone: someone running a
 * solo board will never invite anybody, and nagging them forever is worse than
 * losing the checklist. */
export const setupPending = (steps = setupSteps()) =>
  !state.setupDismissed && steps.some((step) => !step.done);
