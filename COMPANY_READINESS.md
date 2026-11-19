# Arc company readiness

Arc combines delivery work with optional organization, people, time and expense
workflows. Enabling a feature is an organizational decision, not only a switch.
This checklist defines what an operator and organization owner must settle
before inviting real employees.

## Release decision

The organization owner signs off each row as **enabled**, **disabled**, or
**blocked**. Disabled features should be hidden or clearly communicated; never
describe an unconfigured workflow as available.

| Area                | Required decision and evidence                                                                        |
| ------------------- | ----------------------------------------------------------------------------------------------------- |
| Workspace ownership | Two active administrators; project owners, leads and managers assigned                                |
| Identity            | Password policy, verification email, two-step sign-in guidance and session-revocation owner           |
| AI                  | Model or rules-only choice per project; approved data boundary and human-review expectation           |
| Employee data       | Purpose, retention, export/deletion handling and authorized viewers documented                        |
| Manager workflows   | Reporting lines validated; feedback publication and leave-approval policy communicated                |
| Time and expenses   | Reviewers, currencies, limits, receipt policy, finance access and external payment process configured |
| Calendars           | Consent, token encryption, provider registration and busy-data freshness explained                    |
| Integrations        | Named owner and revocation procedure for Slack, GitHub, Sentry and SMTP                               |
| Operations          | Production runbook owners, monitoring, encrypted backups and completed restore rehearsal              |
| Desktop             | Signed/notarized artifacts, public update feed and support path verified                              |

## Access and privacy boundaries

- Organization administrator, project owner, team lead, manager and finance are
  separate scopes. Grant the smallest set required and review grants quarterly.
- Managers see only assigned direct reports. Organization administration alone
  does not unlock private journals, self-reviews or manager drafts.
- Finance access covers eligible non-draft expenses; it does not grant access
  to journals, manager feedback or unrelated timesheets.
- Leave reasons remain masked from unrelated teammates. Calendar subscriptions
  expose availability, not private reasons.
- AI prompts may include the project facts needed for a request. Private notes
  belonging to someone else are excluded. A project can select rules-only mode.
- Operational telemetry must contain counts, timing, versions and request IDs,
  not prompts, answers, request bodies, credentials or employee evaluation text.
- Activity history is useful operational evidence, not a tamper-evident legal
  audit ledger. Confirm separate compliance controls where regulation requires
  them.

Before go-live, create test accounts for member, lead, manager, organization
administrator and finance roles. Verify allowed and forbidden reads/actions for
each; do not rely only on the interface hiding a control.

## People-policy decisions

Document in employee-facing language:

- why Arc is used and which records are required or optional;
- whether journals are private or shared by the writer and who can publish
  review feedback;
- how story history, time records, recognition, leave and expenses are retained;
- that organization pulse uses delivery records and does not score employees;
- that AI recommendations assist planning and never autonomously assign,
  evaluate, approve leave, approve expenses or move funds;
- how a person requests correction, export or deletion, including records that
  must remain as shared organizational history;
- who handles access questions and suspected privacy incidents.

Do not use Arc's activity, journal participation, focus time or AI suggestions
as a hidden employee-ranking system.

## Time, expense and company-hub setup

Keep these features off until the relevant owner completes configuration:

1. Define the work week, supported currencies, cost centres and eligible
   reviewers.
2. Configure expense limits, receipt requirements, duplicate handling and a
   finance role. Arc records an external payment reference; it does not move
   money or run payroll.
3. Configure annual leave allowance/accrual, holiday calendars, reporting lines
   and approval cover. A person cannot approve their own request.
4. Decide receipt retention and deletion behavior. Require malware scanning for
   public receipt uploads and verify scanner outage behavior.
5. Test invitation expiry, offboarding, session revocation, ownership transfer,
   active timers, pending approvals and external-access acknowledgements.

External equipment return, payroll, banking, identity-provider removal and
third-party account revocation remain operator responsibilities.

## AI planning acceptance

For at least three representative synthetic sprints, verify that Arc:

- uses recorded skills and relevant completed work rather than random choice;
- includes existing assignments, working hours, approved leave, focus and busy
  intervals in capacity;
- explains each recommendation and offers eligible alternatives;
- rejects invented people, invalid estimates and over-capacity proposals;
- requires review before applying a plan;
- produces a usable rules-based result when the provider is absent, refuses,
  times out or returns malformed content.

Record model name, configured budgets and test date without retaining prompts
that contain production work.

## Pilot and rollout

Use a reversible rollout:

1. Start with one non-critical project and synthetic company workflows.
2. Train its lead and one backup on planning review, permissions, recovery and
   rules-only operation.
3. Run one complete sprint, review support issues and confirm exports/backups.
4. Add projects in small groups. Keep a written rollback owner and support
   channel for every group.
5. Review access, integrations, notification noise, AI acceptance and data
   retention after 30 days.

Production launch is blocked until all core checks in `ops/README.md` pass and
the organization owner accepts the remaining known limits documented in the
root README.
