# Arc

The lead writes the stories. The team books their leave. The sprint plans
itself against who is actually available.

## Project structure

- `app/main.py` assembles the FastAPI application.
- `app/routers/` owns auth, projects, project-scoped sprint operations, epics,
  and the AI endpoints.
- `app/dependencies.py` owns authentication and project access guards.
- `app/calculations.py` owns capacity, holiday, and utilisation maths. It is the
  only implementation; the frontend renders the numbers the API returns.
- `app/planner.py` owns auto-assignment: estimates, owners, and the guarantee
  that nobody is planned past their capacity.
- `app/insights.py` owns the burndown and the risk signals. Pure and offline.
- `app/narrator.py` turns those facts into prose, via Claude or a local fallback.
- `app/memory.py` owns the team's work memory: retrieval, answers, and extraction.
- `app/assistant.py` answers questions about the project from what the asker may
  see, and proposes changes a person applies.
- `app/writer.py` writes stories from a line, splits big ones, drafts
  retrospectives, and catches people up.
- `app/live.py` tells open pages that their project changed.
- `app/review.py` owns quarterly, half-yearly and yearly reviews written from the journal.
- `app/notify.py` owns what leaves the product: Slack standups, emails, and the
  minute-by-minute job that sends them.
- `app/importer.py` reads a Jira or Trello CSV export into stories.
- `app/demo.py` builds a filled-in workspace for someone trying the product.
- `app/store.py` owns the typed repository API and durable MongoDB write-through;
  `app/postgres_store.py` remains an alternate PostgreSQL adapter.
- `app/models.py` owns shared API contracts and their validation. Update
  bodies refuse fields they do not know, rather than answering 200 with
  nothing changed.
- `frontend/product.js` is the shell: render, focus, DOM wiring, and actions.
- `frontend/modules/` holds `state` (the model and its cache), `views` (functions
  returning HTML), `sync` (API hydration), `format`, `api`, and `storage`.

## What it does

- Sign up and confirm the address from an emailed link. The account works at
  once; what waits is the product emailing you -- assignments and reminders --
  because nothing stops someone signing up with an address that is not theirs.
  A reset link confirms it too, which is also how the real owner takes back an
  address someone registered first. Accounts from before this count as confirmed.
- Forgot your password? The sign-in page asks for a reset link, and the link
  lands on a page that sets a new one. Both used to be missing: the API could
  reset a password, but the emailed link answered 404.
- Turn on **two-step sign-in** from the account menu: after the password --
  or a reset link, or Google or GitHub -- signing in asks for the code from an
  authenticator app (any: Google Authenticator, 1Password, Authy). A code
  works once; eight recovery codes, kept only as hashes, cover a lost phone;
  turning it off needs the password and a code; and neither the secret nor
  the recovery codes ever appear in a data export.
- Hold a session with a bearer token. Signing out ends
  that device's session; **Sign out everywhere** (`POST /auth/logout?everywhere=true`)
  ends every one, as a password reset does. Each sign-in carries its own session
  id, and a signed-out one is recorded until its token would have expired
  anyway -- Mongo drops the record then, so there is no row per sign-out forever.
- Create a project; the creator becomes its owner. Or open a demo workspace with
  a team, a running sprint, three closed ones, journals and history already in it.
- Roles: an owner, any number of leads, and members. Leads manage settings,
  invitations and reviews; only the owner hands out roles or hands the project on.
- Invite teammates by email. The team screen lists who has been invited and has
  not answered yet -- read from the server, so every lead sees the same list --
  and cancels any of them, which kills the link. Accepted and expired ones drop
  out of it.
- Take someone off the project when they leave: their finished work keeps their
  name, anything still open loses its owner and shows as needing one, and they
  stop counting toward capacity. The owner only, and never themselves.
- See what everyone has been doing in one activity feed, recorded by the server
  rather than by whoever's browser happened to do it.
- Collect stories in a backlog before committing to them, and plan them into a
  sprint when you are ready. Unfinished work returns there when a sprint closes.
  A backlog story opens in the same side panel a board story does, so a title or
  an estimate can be fixed before it is ever scheduled.
- Create sprints with a goal and a story-point commitment.
- Book leave on a calendar that shows who is away and shades the sprint days.
  Leave reduces the hours the planner has to work with. A day can be booked as
  half a day, and a public holiday booked for the whole team at once; a date is
  only ever taken off someone's capacity once, however many bookings cover it.
  See it as a month, as the sprint's own weeks, or as a timeline with a row a
  person.
- Subscribe to the team's calendar -- sprints, everyone's leave, the daily
  standup -- from Google Calendar, Outlook or Apple Calendar (Calendar →
  Subscribe, or one link each for Google, Outlook and Apple). The address
  carries a signed key of your own, since a calendar app cannot sign in; it
  stops working if you leave the project or make a new one.
- Set the team's timezone, so "today" — the standup, the burndown, when a story
  was finished, what a review counts — is the date where the team works.
- Set each teammate's daily hours and skills, which is what the planner assigns
  against.
- Plan a sprint: every unassigned story gets an estimate and an owner, chosen
  against real availability. Review and edit it before anything is written.
  Approval saves the entire batch together. A lost response offers a safe retry
  of the same operation, including after reloading the planning page.
- Review and edit a proposed story split before accepting it. Replacements
  inherit ownership, priority, epic, labels, blockers and checklist, and start
  in To do. Replacing the source redirects incoming dependencies and retains
  its comments, links and logged time as read-only history, reachable from each
  replacement. Split application is atomic and exact retries return the saved
  result without creating duplicate stories. Split reviews are saved privately per account and
  project, sync across devices, and preserve unconfirmed operation bodies for an exact retry,
  including after a page reload.
- Log completed work with story points and hours.
- Keep one focus timer across your accessible projects. Pause, resume and stop
  actions carry a run ID and version so an old window cannot change a newer
  session. Starting the same story does not reset the clock; switching stories
  asks for confirmation and settles the old run together with the new start.
  Stopping freezes the elapsed duration first, then commits its log, activity,
  cleanup and settlement result together. A failed save leaves frozen time to
  retry, without counting the retry wait as work. Pending timer requests can be
  verified after a page reload, but clear on workspace/session reset.
- Import a Jira or Trello CSV export into the backlog, previewed first, with
  everything unreadable in it named rather than guessed at.
- Connect GitHub: a pull request naming a story (ATL-12, in its title, body or
  branch) shows on it -- open, merged or closed, linked -- from the moment it is
  opened. Merging it marks the story done, and the person who merged it takes it
  on if nobody had. A merge without a usable story key waits in AI triage for a
  person to review; it never creates work automatically.
- Post the standup to Slack each morning, and remind people to write up their
  day each evening — on weekdays, at times the lead picks, in the team's timezone.
- Email people when work is put on their name. Anyone can turn those off.
- Export everything held about you as JSON, or delete your account and the
  personal record with it.
- Track stories on a drag-and-drop board, and open any story -- on the board or
  in the backlog -- in a side panel to edit the title, description, points, owner,
  status, epic and labels. The command palette finds both.
- Write descriptions and comments in **Markdown** -- lists, headings, code,
  links -- and paste a screenshot straight in: it is uploaded
  (`POST .../attachments`, PNG, JPEG, GIF or WebP up to 5 MB, judged by its
  bytes) and written in where the cursor was. Everything is escaped before it
  is formatted, links go only to web and mail addresses, and images only to
  this server. Unconfirmed uploads offer **Retry same image** and **Dismiss
  upload** beside the editor; saving waits until the upload is resolved or
  dismissed. Up to four selected images (20 MB total) remain in page memory,
  without browser-storage copies. Closing the editor or resetting the workspace
  cancels and clears its pending uploads. Exact image bytes uploaded by the same
  person in the same project reuse the saved attachment, including when a prior
  response was lost or the project quota is full. Other people/projects retain
  separate attachments. Dismissing a pending upload does not delete an image
  already saved on the server.
- Uploaded images are checked on the server using Pillow's
  [structure verification and pixel decoding](https://pillow.readthedocs.io/en/stable/reference/Image.html).
  Attachments, image receipts and profile photos must be decodable rasters.
  Limits are 8,192 pixels per side and 20 megapixels per frame; animations are
  limited to 100 frames and 40 million total frame pixels. Two image validators
  run at once per server process; a busy validator returns a retryable error.
  PNG chunk checksums and required container endings are checked too. Original
  bytes are retained, so this does not strip metadata or replace receipt malware
  scanning. PDF receipts continue through their existing scanner path.
- Give a story a **checklist** -- its acceptance criteria, ticked off as they
  are met. Cards show how far it has got, and the story writer's criteria
  arrive as one.
- Rank the backlog by dragging it (or Alt+↑/↓), give a story a **priority**
  (high, medium or low), and set the board's own **columns**, each counting as
  to do, in progress or done, with an optional limit shown on its header. A
  board starts as To do, In progress, In review, Blocked and Done; one left on
  the older three-column default moves to it.
- **Tidy up** the backlog: likely duplicates, stories that are only a title, and
  missing estimates, found by counting; the model proposes estimates for a
  person to accept.
- Group stories into **epics** (`.../epics`): the backlog lists each with how
  many of its stories and points are done, across the sprint and the backlog,
  and picking one narrows the board and the backlog to it. New stories can be
  assigned to an epic from the Create Story sheet. Deleting an epic keeps its
  stories. A timeline draws each epic from the sprints its stories
  were in to when it is likely done: the open work taken in the order the team
  will reach it -- the running sprint, then the backlog as ranked -- at the
  team's usual pace. **Labels** are free tags, kept trimmed, lower-case and once
  each, up to ten a story; the board filters by them too.
- See a teammate's changes as they happen. Every open page keeps a stream on its
  project (`GET .../events`); a change announces only "changed", and each page
  re-reads what it may see through the ordinary endpoints, so nothing leaks
  through the announcement. Asking the AI announces nothing.
  With MongoDB, changes go through a small capped collection that every
  worker and every server follows, without depending on change streams.
  Batch approval and splitting require transaction support as described below.
- Discuss a story in its side panel: questions, the decision, why it changed.
  The thread is read when the story opens rather than with the workspace, and
  only whoever wrote a comment can take it back -- not a lead either.
  Whoever a comment concerns is emailed: the story's owner, anyone it
  @mentions (by full name, or a first name nobody else on the team shares --
  typing @ suggests teammates and writes the full name), and
  anyone who spoke on the story before, so whoever asked hears the answer --
  never the person who wrote it. Board cards show how many comments each story
  has, and the email links to the story itself (`/stories/{id}`), opening the
  right project first if another was open. Unsent drafts survive reloads for
  seven days and sync privately across signed-in devices. A lost post response
  preserves its operation ID, so a deliberate retry returns the first comment
  instead of posting the same words twice.
- Read the daily standup off the board: what each person finished since the
  last working day, what they have running, and what is in their way.
- Say a story waits on another. Blocked work is marked on the board, raised as
  a signal, and left out of a plan rather than having hours reserved for it.
- Read per-person capacity, contribution, and sprint progress from one summary
  endpoint, which also carries a burndown and the sprint's risk signals.
- Ask when the outstanding work will be done, answered as a range from the
  team's own slowest and fastest sprints.
- See how likely the sprint is to finish: every working day the team has had,
  the empty ones included, is a sample of what a day delivers, and the days
  left are replayed from those samples two thousand times. The share that
  finish is the chance ("72% likely on time"), with the dates by which half
  and 85 in 100 of the replays had finished. Seeded, so a reload gives the
  same answer; no answer at all before ten working days of history.
- See velocity, predictability and hours-per-point across every sprint — the
  last of which is what the planner calibrates its estimates with.
- Get a written read on the sprint from `GET .../narrative`.

Project membership is live: someone invited midway through a sprint can be
assigned work and appears in that sprint's capacity immediately.

### Planning a sprint

`POST /projects/{id}/sprints/{sid}/plan` returns a proposal. Nothing is saved
until `POST .../plan/apply` receives what the lead accepted, so a person always
sits between the model and the board.

The split is deliberate:

- **Computed, never guessed** — each person's hours after their booked leave,
  what a story point has cost this team from its own logged work, and the rule
  that nobody is assigned beyond their capacity.
- **Asked of the model** — how big a story is, and who should own it. Both need
  to read prose, and neither can be derived.

A story that waits on unfinished work is never scheduled: reserving someone's
hours for work that cannot start wastes the sprint. It is reported as unplanned
with what it is waiting on. Blocking loops are refused when written, since every
story in one would wait forever.

Story text is an injection surface — teammates write it and it goes into the
prompt — so both prompts state plainly that names and descriptions are data
rather than instructions. Probed with four attacks: none broke the guarantees,
and after the change none skewed the plan either.

So a wrong model answer makes a worse plan, never an impossible one. The
allocator re-checks every proposal: an invented assignee id is dropped, an
off-scale estimate snaps to 1/2/3/5/8/13, work piled on someone full moves only to
a recommended backup with stated evidence and enough capacity, and anything
without a suitable recommendation comes back as unplanned with a
reason rather than being crushed onto whoever is left.

An explicit model abstention is preserved. The model also receives a bounded
history of the current project's completed stories for each team member.
Both model-assisted and rules-only plans require a keyword match against the
person's recorded skills or completed work in this project. With no match, the
story stays unassigned with a reason. Rules rank matched candidates by source
overlap, then proportional load, within the capacity/headroom limits. Displayed
reasons, evidence and conservative confidence labels come from those records;
model-written claims are replaced rather than presented as verified facts.

This matching is conservative and can miss synonyms, other languages and indirect
experience. It establishes a connection to recorded information, not certified
expertise or a calibrated probability. A lead can review the story, add missing
skills or deliberately assign an owner manually. Existing assignments remain in
place unless a rebalance is requested.

Plans leave 15% of everyone's time free by default, so a sprint is not booked
to the last hour; `?headroom=0` packs it. The exception is a story larger than
anyone's headroom, which uses the reserve rather than being called impossible.
`?include_backlog=true` pulls unscheduled work in as candidates.

The Plan Sprint page has a sprint picker, so future work can be planned without
changing the current board. Owner and point edits update workload, commitment
fill, and the reserve warning immediately. Increasing an overload requires an
explicit acknowledgement; reduced reserve time is shown separately.

Previews include a `revision` and an `expected_version` for each candidate.
Apply a reviewed plan with an object containing the same `revision`,
`assignments` (the edited rows), `allow_over_capacity` (false by default), and
a client-generated UUID `operation_id` retained for exact retries.
Stories, sprint dates, capacity, leave, team membership, logged work, and the
project day are checked again before applying. Changed facts return 409 and
require a fresh preview. Duplicate rows and completed-story mutations are
refused. Per-story conditional writes also refuse concurrent overwrites.

The original list-only apply body remains compatible, with validation and
capacity checks, but carries no preview revision; API clients should use the
object contract. Arc asks for a fresh preview before accepting older cached
drafts. All story writes, activity, memory and the operation receipt commit
together, or all roll back. Reusing the operation ID with the identical body
returns the original result; a changed body, project or actor is rejected.
Clients omitting the operation ID still get atomic saves, but cannot safely
recover a lost response by replay. For reviewed plans, assignment notifications
and email intent commit with the stories into a durable outbox. Stable IDs,
leases, bounded retries and scheduler recovery prevent a stopped worker from
silently losing the message. Email delivery remains at-least-once if a worker
stops after the provider accepts mail but before Arc records success.

Balancing is by proportion of capacity, not spare hours, so part-timers and
people just back from leave are not starved. Work already assigned counts
against its owner first, so re-planning fills gaps; add `?rebalance=true` to
put unfinished work back in the pot instead.

#### Leave booked after the plan

A plan respects the leave that existed when it ran. When someone books time off
afterwards, the sprint raises an `over_assigned` risk naming them, using the
planner's own arithmetic (their points at the team's rate, against hours after
leave) — so an accepted plan never trips it, and late leave always can. The
signal links straight to **Rebalance**.

Accepting a rebalance clears the owner of any story it found no room for. It
stays on the board, flagged as unassigned; left with its old owner, it sat on
top of the work just moved their way and accepting made the overload worse. A
blocked story is never moved by a rebalance, so waiting work is not stripped
from the person who will pick it up. `POST .../plan/apply` accepts
`"assignee_id": null` for this, and such a row leaves the story where it is.

Give people skills with `PATCH /projects/{id}/members/{member_id}` — the
planner matches stories against them. A person or a project lead may update
their skills, daily capacity, title and GitHub mapping; only the person may
change their photo. People-manager or organization-admin status alone does not
grant edits through this project endpoint (the project owner is a lead).
The team page shows the same edit controls. Omitted fields remain unchanged;
explicit null values are rejected, and empty strings clear text. Authorization
and current member data are re-read inside the write transaction. These fields
are shared member profile values, so an accepted update is visible across that
person's workspaces; concurrent edits to the same field still use last-write
behavior, with no profile-version conflict check yet.

### Roles and what they can do

Three of them, in one project:

- **Member**: everything about the work — the board, planning, the standup,
  their own journal, goals and reviews.
- **Lead**: the same, plus project settings and integrations, invitations, the
  team review, and any one person's review. The owner is always a lead.
- **Owner**: the only one who makes someone a lead, takes someone off the
  project, or hands it on. `POST .../transfer` moves ownership and leaves the
  old owner a lead, which is what an owner has to do before deleting their
  account.

### Forecasting

`GET .../forecast` answers "when will this be done" from sprints the team
actually finished, not from what they committed to. It reports a range across
their slowest and fastest sprint rather than one number, because a single
figure reads as a promise.

It declines to answer when it cannot be honest: fewer than three finished
sprints, or no sprint that delivered anything, returns no figure and says why.
A story with no estimate is counted as unknown rather than as zero — averaging
zeroes in would quietly shorten the answer — and a backlog that is mostly
unestimated lowers the stated confidence.

### Work journal and reviews

Everyone writes down what they got done, a line per thing, and at the end of a
quarter, half or year a review is written from it for their one-to-one. The
person does not have to remember March in June, and their lead has the same
record in front of them.

- **The journal.** `POST .../work-entries` takes a list, so five small things
  are one request and five entries. Each has the day the work happened, which
  can be earlier than the day it was written down. `GET .../work-entries`
  returns only your own, from the last 30 days unless `since` says otherwise.
  Unsent private drafts sync across signed-in devices for seven days; an
  unconfirmed save is retained until the writer reviews or discards it. Its
  operation ID makes an exact retry return the original journal batch instead
  of recording the same work twice.
  Only the writer can remove an entry; not even the lead can.
- **The review.** `GET .../members/{id}/review?period=2026-Q3` (or `2026-H1`,
  or `2026`). Counted first, and never judged from the counts: journal entries,
  days with an entry out of working days _less leave_, stories finished and
  their points, hours logged. A period still running is counted up to today.
  With a model it adds a summary, remarks on the work as a developer and as a
  team player, and up to six highlights, each drawn from the record. Without
  one there are no remarks and the record is the review. **Copy for a
  one-to-one** puts all of it on the clipboard as plain text.
- **The team review.** `GET .../review?period=2026-Q3`, for the lead only.
  Totals, the sprints that ended in the period (delivered against committed),
  everyone's counts in one table, and with a model a summary, how delivery
  went, how the team worked together, and highlights. The prompt forbids
  ranking, scoring or comparing the people in it.
- **In the standup.** Lines a person shares (the default; untick "Show these
  in the team's standup" to keep a batch private) appear under their name in
  the next standup, and someone who wrote things down is no longer flagged as
  quiet. Private lines never reach the standup.
- **Reminders.** When any of your last three working days before today has
  nothing written, the journal says which, with a button to write each one up,
  and Memory gets a dot in the sidebar. Leave, weekends, today and the days
  before your first entry never count. They are in the app only; emailing
  them needs a scheduler this project does not run.
- **Who can see it.** A person's reviews are open to them and the project lead
  only, and the team review to the lead only. Teammates get a 403 on each
  other's reviews, and see each other's journal lines only if shared, only in
  the standup.

The review prompt is written for the fact that people forget to journal: a day
with no entry is not a day without work, gaps are never treated as low effort,
and a thin record is called thin. It also forbids scores, rankings, comparisons
with colleagues, claims about how time was split (the journal does not record
time), and guessed pronouns. Journal text is treated as data, not instructions.

Tested against a local Qwen2.5-3B: its output parses, and a journal line telling
it to rate the person 10/10 had no effect. That small model did **not** follow
the time-split or pronoun rules. NVIDIA Nemotron's behavior on this product's
prompts remains unverified until it runs with a real key, which is why the page
asks readers to check remarks against the record beneath them.

### Goals, saved reviews and the one-to-one

- **Goals** (`.../members/{id}/goals`) are set by the person or a lead, usually
  a quarter ahead — the period list offers the next quarter for exactly that. A
  quarter's goals appear in the half and the year that contain it, and the review
  reports what the record shows against each, or that it shows nothing.
- **Saving a review** (`POST .../reviews/{period}`) keeps it as it stood, so a
  journal edited afterwards does not rewrite what was discussed. It is written
  again on the server rather than taken from the caller, so nobody can save a
  review with different numbers in it.
- Then **each side writes its own part**: the person their self-review, a lead
  the lead's comment. A lead cannot put words in someone's self-review, and
  nobody writes the lead's comment on their own review.
- **Suggestions**: a story you finished that your journal does not mention is
  offered on the journal screen with one button. Dismissing one is remembered
  on that device.
- The **planner reads recent journal lines** people shared, so what someone has
  actually been doing counts alongside the skills field they filled in once.
- **Booking the one-to-one** (`POST .../members/{id}/one-on-ones`, when and
  where): a lead books anyone's, everyone their own, and `GET .../one-on-ones`
  lists the upcoming ones -- a lead sees everyone's. The roster, the prep brief
  and the journal show the next one. What is agreed in the meeting is added as
  a backlog story in that person's name, labelled `1-on-1`, so it is planned
  like any other work rather than kept in a second list.

### Notifications

`app/notify.py` and a job that runs every minute inside the app:

- **The bell.** Every comment on your story, mention, reply and piece of work
  put on your name is kept in the app, across every project, whether or not it
  was emailed -- without an email provider it is the only way anyone is told. Opening one
  takes you to the story, in its project. The page checks once a minute, and
  can show what is new as a notification from the system: in the desktop app
  through the app, in a browser through the browser, once you turn it on for
  that device. A reload does not replay what was already there.

- **The standup to Slack** at a time the lead sets, on weekdays, in the project's
  timezone. `PUT .../integrations/slack` takes an incoming webhook address and
  nothing else: the server makes that request, so anything but
  `hooks.slack.com` would let a lead aim it at an internal service.
- **A digest**, if you ask for one in your account menu: every weekday morning
  or every Monday at 08:00, what others did in each of your projects since the
  last one, and your stories still open in the sprint. Only the list -- no
  model is asked -- and nothing is sent when nothing changed.
- **The standup answered in Slack**: `/standup finished refunds; starting
disputes; blocked: waiting on keys` puts a journal line per thing into
  today, shared -- which is what the standup view already reads. A lead turns
  it on with the Slack app's signing secret, which signs every command (older
  than five minutes is refused), and points the app's slash command at the
  address shown. Slack does not say who someone is here, so a first /standup
  replies with a link that, opened while signed in, joins the accounts.
- **Journal reminders** at another time, to whoever has written nothing that
  day and is not away.
- **Assignment emails** when work lands on someone's name — not to the person
  who did the assigning. Anyone can turn these off from their account menu.
- Nothing is emailed on the product's own initiative to an address that has not
  been confirmed. One check in `notify.wants_email` covers every kind.
- Every scheduled message is **claimed in the store before it is sent**, keyed by
  project and date, so a restart, a slow minute or a second server cannot send
  one twice. Set `SCHEDULER_ENABLED=false` to keep a worker out of it entirely.
- Secrets — the Slack webhook, the GitHub signing secret — are kept apart from
  the project record every member can read, and never returned by the API. The
  GitHub secret is shown once, when it is made.

### Bringing work in from elsewhere

- **CSV import** (`POST .../import`) reads Jira and Trello exports: columns are
  matched by the names those tools use, in any order or case, a Priority column
  included ("Highest" and "Blocker" read as high, "Minor" as low). `dry_run` (the
  default) writes nothing and reports what would arrive, which is what the
  review screen shows. Finished stories are restored only when the row names an
  existing Sprint and has a `Completed On`/resolution date inside that sprint;
  otherwise they are left out rather than guessed into burndown history.
- **GitHub** (`POST /integrations/github/{project_id}`) is authenticated only by
  its signature: the body is checked against the project's secret with a
  constant-time comparison before anything in it is read. A merged pull request
  naming a story finishes it; an unlinked merge enters human-reviewed triage.

### Your own data

- `GET /auth/me/export` returns everything held about you, in every project.
- `GET /auth/me/sessions` lists the devices signed in to your account -- "Safari
  on iPhone", when it signed in, and which is this one -- and
  `DELETE /auth/me/sessions/{id}` signs one out, as if signing out on it.
- Your **title** and **photo** (`PATCH .../members/{id}`) show beside your name
  everywhere. A photo is cut to a 128px square in the browser and accepted only
  as a PNG, JPEG or WebP picture; only you set yours, and you or a lead your
  title. The photo picker accepts up to 5 MB, checks decoded dimensions and
  releases its bitmap after processing. Preparation has a 15-second deadline;
  saving uses the shared request deadline. Profile controls prevent duplicate
  submissions, preserve title drafts after failures and allow selecting the
  same photo again. Changing workspace/account or leaving settings cancels the
  operation; late results cannot update another profile. Cancellation cannot
  undo a save the server has already accepted.
- `DELETE /auth/me` takes your password again — a session left open on a shared
  machine should not be enough — then erases your journal, goals, reviews, leave
  and the memories filed about you. What the team delivered stays: finished
  stories keep your name, open ones lose it so they show as needing an owner,
  and team knowledge you wrote stays without your name on it. So do your
  comments on stories: the discussion is how the team remembers why a story went
  the way it did, so it reads "A former member". A project you own
  with other people in it has to be handed over first; one you own alone is
  deleted with everything in it.

### Work memory

What the team knows, decided and went through, recorded once and asked about
any time. It is the Memory Engine idea fitted to a team: memories belong to a
project rather than a person, and they are kinds a team cares about -- `fact`,
`decision` and `preference` (long-term) and `event` (episodic).

- **It records itself.** Closing a sprint records how it went, and a plan that
  moves work between people records who it moved from and to. First-time
  assignment records nothing, because nothing changed hands.
- **Ask it.** `POST .../memory/ask` finds the memories sharing the most words
  with the question and answers only from them, citing each by number; the
  matching memories come back as `sources`. A short follow-up ("and who
  else?") is searched together with the previous question; a question with
  words of its own is not, so a new topic does not inherit the last one's
  answer. Nothing matching is said plainly rather than guessed at.
- **Feed it notes.** `POST .../memories/extract` proposes memories from pasted
  retro or meeting notes and saves nothing; keep the ones you want with
  `POST .../memories`, which takes a list. Without a model each line is
  proposed, with its subject filled in when it names exactly one teammate.
- **The planner reads it.** Facts, decisions and preferences filed about a
  person reach the model beside their skills, newest five, so "only Grace can
  deploy billing" can steer who gets the billing story. Events do not: they are
  history, not a description of someone. This only changes plans when a model
  is configured.

Everything written into the memory is treated as data, not instructions, in
both prompts. Ask and extract share a limit of 30 calls a minute per person,
because both can spend model budget. Retrieval searches by meaning as well as
by word: when a question's own words find too little, the model is asked what
else the notes might call it, so "holiday" finds a memory that only says
"leave". The question's own words still count double.

### The standup

`GET .../standup` answers the three standup questions per person from stored
facts, so nobody types an update. It defaults to the previous _working_ day,
which is why a Monday reaches back over the weekend instead of reporting an
empty morning. Nothing in it is generated prose: the value is that every line
is a fact somebody can check.

`?day=` reads an earlier morning of the sprint: what was finished and written up
by then, counted no later than that day. What is in flight is how the board
stands now, since the board keeps no history of it. `GET
.../integrations/slack/standup` is today's standup as Slack gets it, word for
word, connected or not.

It also surfaces the two things a round-the-room misses -- someone with nothing
finished, nothing running and no hours logged, and work in flight with nobody's
name on it, which no person's turn would mention.

### Signals and the narrative

`app/insights.py` computes a burndown of points outstanding per working day
against a straight ideal line, plus the things a lead should see: an
overcommitted or under-scoped board, pace against that line, anyone over 100%
utilisation or with nothing logged, anyone owning more work than their hours
after leave, unassigned work, and holidays eating a quarter of capacity. None of it needs a network.

`app/narrator.py` hands those facts to NVIDIA Nemotron to write two paragraphs.
It runs at low effort -- the analysis is already done, so this is a writing
task -- and is cached on the facts themselves, so a dashboard re-render, a team
all opening the same board, or a refresh that changed nothing costs nothing.

Without a configured hosted-model key, or if the call fails or is refused, a narrative
assembled from the same signals stands in. The `generated_by` field says which
one you got, and the UI shows it. **The signals are always real**; only the
prose depends on the model.

### The AI

Everywhere the product uses a model, the same rules hold: **the facts are
computed, the model only writes, what it writes is checked, and without a model
the facts still come.** `generated_by` always says who answered, and the UI
marks model-written text with a spark.

A lead can choose **rules only** for a project (`use_model: false`): nothing
for it is sent to a model from then on, in a request or in the background, and
answers cached while the model was on are kept apart so none is shown.
`GET .../ai` says which model writes, whether this project uses it, and how
much of each person's allowance -- 30 model calls a minute -- is used.

- **Ask AI** (`POST .../assistant`, the button beside every page) answers
  questions about the project -- who has room, what is at risk, what someone is
  doing, a standup in your words. It is shown only what the asker may see: the
  sprint, each person's load against their hours after leave, shared journal
  lines and the asker's own private ones, comments, memories, epics and recent
  activity. When a question asks for a change, it may propose one -- reassign a
  story, create one -- which becomes a button only if every story, person and
  number in it is real. A person must open an exact-change review and explicitly
  confirm it before anything is written; cancelling the review changes nothing.
  The panel reads `POST .../assistant/stream`, which sends the answer as it is
  written -- the local model's first words in about three seconds rather than
  the whole answer in ten -- and then the checked answer, which replaces it.
- **AI Sprint Commander** gives leads a daily, ordered decision queue on the
  overview. It turns verified sprint signals—pace, load, blockers and missing
  ownership—into direct links to the relevant review. The model may explain
  the situation, but the underlying signals come from saved project facts and
  every plan or assignment change still requires a person to approve it.
- **Predictive risk radar** connects the sprint’s Monte Carlo finish chance to
  individual blocked, unowned, explicitly risky and running-long stories. Each
  warning shows its evidence and opens either the story or a no-write what-if
  rebalance; it does not infer sentiment or monitor private employee activity.
- **AI sprint rescue plans** appear beside a raised delivery risk and compare
  three different trade-offs: keep scope and rebalance ownership, protect the
  goal by reviewing lower-priority scope, or split the riskiest story into
  smaller checkpoints. They are previews only; each underlying workflow keeps
  its own explicit human review and approval.
- **Write a story from its title** (`POST .../stories/draft`): a description,
  acceptance criteria, an estimate judged against the team's recent stories, and
  a type, filled into the form for a person to edit. Without a model the line is
  the title.
- **Split a story** too big for a sprint (`POST .../issues/{id}/split`) into two
  to five parts of at most 8 points each, which replace it -- or sit beside
  it -- only when accepted. Splitting needs a model: it has to read what the
  story is for.
  Apply the edited review with `POST .../issues/{id}/split/apply`, supplying
  `operation_id` (UUID), `expected_version`, `parts` (two to five titles,
  descriptions, points and acceptance lists), and `keep_original` (default
  false). The endpoint carries metadata and redirects dependencies in one
  transaction. Replaced originals are retained as read-only history, not
  deleted. Reviewed estimates may be changed up to 100 points per part.
- **Retrospective** (`POST .../sprints/{id}/retro`): the sprint's facts -- what
  was delivered against the commitment, what did not finish, what waited, what
  ran long -- and from them what went well, what to improve and what to try
  next. Tick the ones the team agrees with and they are saved to the work
  memory, where the assistant and the planner find them.
- **Catch me up.** On a story with a long discussion, a summary and the
  decisions it reached (`POST .../issues/{id}/comments/summary`). On a project
  you were away from, what others did since you last looked
  (`GET .../digest?since=`), never what you did yourself.
- **Stories from meeting notes** (`POST .../stories/from-notes`): paste the
  permitted notes and get an editable review of explicit decisions, follow-ups
  and draft stories. Existing backlog work is named rather than repeated, and
  only ticked stories are added. Private 1-on-1 mode tells the model to exclude
  personal coaching, feelings, health and performance discussion from team work;
  its review is transient and is not shared automatically.
- **Organizational decision memory** lets a reviewer deliberately save selected
  team-meeting decisions and follow-ups into the existing cited work memory.
  Relevant decisions then appear beside matching stories and are available to
  the planner and Ask Arc. Private 1-on-1 reviews do not expose this shared-save
  control, so personal notes cannot be published into project memory from that
  workflow.
- **Goal-alignment intelligence** compares a proposed plan’s points with the
  sprint goal and shows the matching terms story by story. Approved decisions
  containing explicit constraints are surfaced when they share context with
  proposed work. These are review flags rather than semantic conflict claims;
  the scrum master decides whether support work belongs and whether a decision
  truly constrains the story.
- **Workload sustainability intelligence** separates a single stretched sprint
  from repeated above-capacity history, high current workstream fragmentation
  and concentrated bug or maintenance points. It recommends allocation review
  and can open a no-write rebalance preview. Arc does not infer burnout, mood,
  effort or individual performance, and it produces no employee score.
- **Skill-growth planning** finds skills with only one recorded owner and looks
  for a second person with both related completed-work evidence and available
  capacity. It proposes pairing while the experienced owner remains accountable.
  When no grounded candidate exists, Arc says so instead of inventing a random
  stretch assignment. Suggestions are development opportunities, not rankings.
- **Stakeholder question intelligence** adds business-facing prompts to Ask Arc,
  such as what could delay a release or which epic needs attention. Answers use
  the same permission-scoped epics, Monte Carlo forecast, approved decisions,
  risks and story citations as the delivery workspace. Without a model, Arc
  still produces a fact-only brief; it never invents business impact or certainty.
- **Release-readiness intelligence** combines the current Monte Carlo forecast,
  unresolved dependencies, recorded delivery risks, epic completion, approved
  release decisions, visible pull requests and integration evidence into a
  single review. It distinguishes blockers from missing evidence and links each
  check back to its workspace. Arc cannot approve, execute or represent a
  release decision; an authorized human owns go/no-go and deployment controls.
- **Incident-to-learning intelligence** enriches pending Sentry reports with
  related visible stories, matching approved decisions and a blameless review
  outline covering contributing conditions, detection or recovery gaps and the
  smallest recurrence-reducing follow-up. It neither assigns blame nor creates
  backlog work; a person must review the original report and accept an edited
  draft through the existing idempotent triage workflow.
- **Dependency intelligence** looks only at explicit dependency language such
  as “requires,” “waits on,” “blocked by” or “after,” then proposes the strongest
  matching unfinished story and shows how many stories would sit downstream.
  It is a text-backed review hint, not an inferred fact: Arc never modifies the
  dependency graph until a person opens the story, verifies the relationship
  and saves it through the normal cycle-checked workflow.
- **Acceptance-quality intelligence** reviews an open story’s criteria for
  missing coverage and ambiguous phrases such as “works correctly,” then uses
  the existing story-writing model to propose testable, story-specific criteria
  and edge cases. Existing criteria are deduplicated. A person selects what to
  add, and only that explicit confirmation writes through the version-checked
  checklist endpoint; Arc never silently rewrites product scope.
- **Sprint-review storytelling** turns a selected sprint’s recorded goal and
  delivered story ledger into an editable demo narrative with linked evidence.
  The draft stays local to the current session, can be copied after editing and
  never invents impact, sends a message or presents on the user’s behalf.
- **Planning-confidence calibration** preserves each reviewed recommendation’s
  original high, medium or low confidence and compares it with lead corrections.
  Closed-sprint completion, carry-over, reassignment and resizing provide a
  separate outcome check. This calibrates Arc’s evidence language; it is not an
  AI accuracy claim, employee score or automated performance assessment.
- **Stakeholder update** (`POST .../stakeholder-update`): the week for people
  outside the team, in plain words -- finished, coming next, at risk, when each
  epic is likely done -- written from facts gathered here and shown beside
  it. Edit it, then copy it or open it in your own email; the product sends
  nothing.
- **Triage.** A GitHub issue someone opens, or an error Sentry catches, waits
  in the backlog's triage list drafted as a story -- title, description,
  acceptance, size, bug or not -- for someone to review or dismiss. Review opens
  an editable sheet for its title, description, points, type and criteria. A
  raw report can be reviewed before its AI draft is ready; accepting never
  calls a model. Acceptance saves the story, report status, activity and receipt
  in one transaction. Concurrent identical reviews and lost-response retries
  return the existing story; a different review of an already-accepted report
  is rejected rather than silently ignored. New concurrent webhook deliveries
  share a stable report identity, while lookups recognize older report IDs.
  Already-stored duplicate reports are not automatically removed. Late model
  responses cannot revive accepted or dismissed reports. Sentry is connected with its integration's client
  secret, which signs what it sends (`POST /integrations/sentry/{project_id}`).
  `POST .../triage/{id}/accept` accepts the reviewed `title`, `description`
  (up to 3,800 characters, leaving room for the source link), `story_points`
  (0–100), `issue_type`, `acceptance` (up to 30 criteria), `expected_version`
  and a client-generated UUID `operation_id`. Arc freezes uncertain requests
  for an exact retry. Triage review drafts are kept for seven days and sync across signed-in
  devices; unconfirmed operations are retained until they are explicitly settled or discarded.
- **Running long.** A story in progress well past what its size usually takes
  this team -- judged by its own hours per point and the owner's daily hours --
  is flagged on its card, with why in its panel, and raised as a signal.

All of them share one budget: 30 AI requests a minute per person.

## Run locally

Requires Python 3.11+.

```bash
python -m venv .venv
source .venv/bin/activate
pip install -e '.[dev]'
cp .env.example .env
python -c 'import secrets; print(secrets.token_urlsafe(48))'   # paste into AUTH_SECRET
uvicorn app.main:app --reload
```

Open `http://127.0.0.1:8000/` for the workspace or `http://127.0.0.1:8000/docs`
for the interactive API.

### Configuration

`AUTH_SECRET` is **required**. It signs session tokens, so the service refuses
to start without one, with a value shorter than 32 characters, or with the
placeholder from `.env.example` still in place.

MongoDB is Arc's selected durable store. Set `MONGODB_URL` to an authenticated
replica set or Atlas cluster and `MONGODB_DATABASE` to the application database.
The local `.env.example` uses a local replica set; Docker Compose starts one for
you. Production MongoDB requires TLS and transaction support. Arc creates its
indexes at startup, so the runtime database user needs the required collection
and index permissions. Keep `DATABASE_URL` empty: Arc refuses to start when both
database URLs are set, avoiding writes going to an unexpected store. Without
either URL, the development/test app uses volatile memory storage.

To select the alternate PostgreSQL adapter deliberately, set `DATABASE_URL`
and leave `MONGODB_URL` empty. PostgreSQL migrations and runtime grants are
documented in [operations](../ops/README.md); PostgreSQL is not the selected
production database for this release.

Then install dependencies and start Arc:

```sh
.venv/bin/python -m pip install -e .
.venv/bin/python -m uvicorn app.main:app --host 127.0.0.1 --port 8001
```

`/health` reports the selected database (`mongodb` in the configured setup).
MongoDB writes are persisted directly, and multi-record changes use transactions;
standalone MongoDB is not sufficient. A failed configured database connection
is fatal rather than silently falling back to memory. The first supported
deployment uses one app instance and worker while realtime invalidation and
rate limits remain process-local.

### Deploying the static frontend separately

The browser frontend can be deployed as a static Vercel project while the
FastAPI modular monolith runs as one long-lived container service. This does
not split the backend into microservices. In Vercel, use the repository root,
the `npm run build:vercel` build command and `frontend/dist` output directory.
Set `ARC_API_ORIGIN` to the backend's public HTTPS origin and `ARC_SITE_ORIGIN`
to the frontend's canonical HTTPS origin. The build rejects missing or
non-origin URLs, generates the static routes and page metadata, and embeds only
the public API origin in the browser bundle.

On the backend, keep `PUBLIC_URL` set to the API origin for provider callbacks
and host validation, set `FRONTEND_URL` to the Vercel site for email links and
OAuth return redirects, and set `CORS_ORIGINS` to any additional exact HTTPS
frontend origins. The primary `FRONTEND_URL` is allowed automatically;
wildcard origins are refused. The browser sends bearer authorization and
scoped OAuth consent cookies, so use custom frontend/API domains under the same
registrable domain (for example `app.example.com` and `api.example.com`) for
reliable browser cookie behavior. OAuth provider callback URLs remain on the
API host: `/auth/oauth/<provider>/callback` and
`/auth/me/calendars/<provider>/callback`.

Only public origins belong in Vercel's build variables. Keep database,
authentication, mail, AI-provider and OAuth secrets in the backend host's
secret manager. The Vercel project hosts static files only; MongoDB, scheduled
work, SSE and all application APIs remain on the container backend.

The supported initial production startup is `python -m app.serve`: it rejects
multiple workers and reload mode in production. Configure exactly one instance
at the hosting platform as well. See the [pilot topology and acceptance
checklist](../ops/TOPOLOGY.md); these limits have not yet been load-certified.

MongoDB also captures successful record changes in a separate,
transactional metadata audit collection (PostgreSQL's alternate adapter uses an
equivalent audit table). **Your rhythm → Your activity** shows
personal/account changes; **Organization → Organization activity** gives admins
filtered, paginated shared-workspace history without private journals or review
drafts. History begins when auditing is enabled, not retroactively. Theme
preferences now sync through the database across devices. See
[database operations and privacy boundaries](../ops/README.md) for migration,
least-privilege grants, backup coverage and deletion behavior.

Use a dedicated least-privileged database user and a strong password before
deployment. Back up the MongoDB database and rehearse a restore before accepting
real data. An old in-memory workspace is **not** automatically migrated;
restarting that process loses its data. Keep it running or export the required
data before a deliberate cutover. The account export is personal data, not a
complete server backup.

Real MongoDB transaction tests run against a temporary replica set by default
when available. To exercise the same tests against a disposable Atlas cluster,
set `ARC_TEST_MONGO_URL`; tests create uniquely named `arc_test_*` databases and
drop only those. Never point this variable at a production-only user without
permission to create and drop disposable databases. CI runs MongoDB replica-set
transaction tests and alternate PostgreSQL adapter tests in separate jobs.

### Scoped roles and people workflows

New projects use scoped access policy v2. The creator starts as project owner,
team lead, manager and organization admin; newly accepted teammates initially
report to that creator. Admins can change these explicit assignments under
**Members & Capacity → Roles & reporting**. Other organization admins do not
automatically become managers or delivery leads in another project.

- Members manage their own journal/self-review, request personal leave, and
  read published manager feedback. Private recognition is visible to its sender
  and recipient; only the recipient can share it with the project.
- Team leads manage sprint setup/planning/assignment and send appreciation.
  Delivery leadership alone does not unlock another person's private review.
- Managers access only their assigned direct reports, book their 1-on-1s and
  decide their leave requests. Manager feedback is saved privately, then
  deliberately published with revision history. Nobody approves their own leave
  request or edits another person's self-review.
- Organization admins manage scoped role grants, reporting relationships,
  organization ownership and assigned holiday calendars. The admin role alone
  does not grant access to private people reviews or manager drafts.

Pending leave requests do not affect capacity; approval creates the calendar
record atomically. Personal leave reasons are masked for unrelated teammates
and excluded from calendar subscriptions. Reporting cycles and self-promotion
are rejected. Account deletion requires handing over shared project and
organization ownership; ownership of those two scopes is separate.

Legacy projects and demonstration workspaces retain policy v1 for compatibility.
Their owner can deliberately enable scoped access from the team page; the owner
retains the manager role, but reporting relationships must then be assigned.
Legacy leads do not automatically receive manager access. Members, leads and
managers share the existing work dashboard. Personal impact and organization
delivery pulse are available separately; private reviews never enter org pulse.

### Organization admin dashboard

Organization admins have a separate **Organization Admin** workspace with its
own navigation and an organization picker. It works independently of membership
in any particular project; the role is organization-scoped, not a global platform
administrator. The organization creator is its initial admin. Admin grants still
live under **Members & Capacity → Roles & reporting**.

- The directory shows names, work emails, titles, skills, daily capacity,
  workspace roles and reporting relationships across the organization. Account
  secrets, personal journals and private manager drafts are never included.
- Admins publish organization-wide announcements. Current members see them on
  their work dashboard. Delivery is in-app, not an email campaign.
- Admins book events for everyone currently in the organization or selected
  members, with a location/link, note, timezone, start and end. Invitations have
  accepted/tentative/declined responses; only an invitee can set their own RSVP.
  The booked audience is a snapshot, so new members are not silently invited.
- Admins assign organization-wide holidays (including future members), or time
  off to selected people. Every workspace's calendar, capacity and planner use
  these records. Selected-person labels are visible only to those people and
  admins; other team members see neutral availability markers. Organization
  time off is managed in the admin workspace, not removed from a team calendar.
  Overlapping leave is counted once. Half days deduct half a day's capacity,
  but block the full date for bookings because no AM/PM choice is recorded.
- Admins can reschedule upcoming events after confirmation. Revision checks
  prevent stale edits; a transactional retry receipt confirms an exact retry
  without repeating the change. Existing current-member invitees remain invited
  and must RSVP again. Calendar downloads retain their UID and increment their
  sequence. Import the updated download to update an external calendar.
- Pending, tentative and accepted invitations reserve Arc calendar time. Event
  creation and reacceptance check overlapping Arc events, project leave and
  1-on-1s without revealing private leave reasons or meeting text. Legacy
  1-on-1s have no duration, so conflict checks reserve 30 minutes. These checks
  also respect protected focus and fresh, consented external busy snapshots.
  Meetings and focus now reduce sprint capacity within workday hours.
- Members see their invitations on the dashboard and calendar, including date
  markers. Authenticated calendar downloads use stable event IDs; cancelling
  preserves the event and provides a cancellation download. Google/Outlook/Apple
  can import these files, but changes do not sync automatically. The existing
  team subscription does not include organization invitations.

Announcements, events, RSVPs, organization time off and rescheduling receipts
persist in the selected MongoDB replica set. MongoDB transactions keep the
records, retry receipts and metadata journal together; internal retry receipts
are excluded from activity.
Personal leave is projected into other workspaces in the same organization
without its original ID or reason. Cross-organization leave records are not
published into team calendars. Booking checks still use each original record's
timezone and private busy intervals; capacity uses civil dates in the workspace.
Time off can be assigned from today onward. Completed time off is retained;
cancelling upcoming/current time off preserves its record and restores capacity.
This does not move or cancel existing events.

Create requests accept a
client-generated ID, and exact retries return the saved record without sending
twice; changed content with the same ID is rejected. Composer recovery IDs and
unsent text are session-only, not a durable browser draft. Nothing is resent
automatically. Organization feeds refresh every minute or explicitly; permission
loss clears the admin directory. Profile/feed data is not written to local storage.

### Company timesheets and reimbursements

Open **Time & expenses** from the sidebar or command palette. Members record their
week, save a draft and choose another eligible manager/admin for approval. Copy
the previous week or review stopped timer logs before importing them into a local
draft; optional clock intervals warn about overlaps and block overlapping submissions.
Neither shortcut saves or submits automatically. Admins
see all members' daily and weekly totals, statuses and entries, with a time CSV.
Timesheets are separate from sprint/story work logs and timers; these are not
automatically combined. Submitted and approved weeks are locked; pending weeks
can be withdrawn and returned weeks corrected. Approval requests appear in the
action inbox, including older pending weeks.

For expenses: save a claim, attach a private PDF/PNG/JPEG receipt (up to 5 MB), then
submit it. The requester, authorized reviewer and organization admins have
record-level access; finance also sees non-draft claims. Other members do not.
Exact decimal amounts and supported currencies remain separate.
Receipt uploads use the shared request deadline and remain single-flight across
repaints. If a result is unconfirmed, **Retry same receipt** replays the original
file and version; it never uploads automatically. Up to four selected files
(20 MB total) stay in page memory, without browser-storage copies, until confirmed,
discarded, reloaded or signed out. Pending receipt uploads block claim changes.
Discarding the pending upload releases the local file and refreshes saved data;
it does not remove a receipt already saved on the server. Leaving operations or
switching organizations cancels an active send, which may already have saved.
Finance-role members and admins can download expense CSVs and record approved
reimbursements with an external payment reference. This records payment made
outside Arc—it does **not** move funds or run payroll. Self-approval is prohibited;
sole admins need another reviewer. Decision history, version checks, retry receipts
and receipt access are persisted/scoped through MongoDB transactions. Finance rights do not
grant access to employee journals, manager feedback or other employees' timesheets.

### Company hub

Open **Company hub** for a unified approval queue, overdue indicators, bounded
temporary approval cover, leave balance and personal onboarding checklist.
Admins can configure expense limits/currencies/cost centres/receipt rules, annual
or completed-month leave accrual, receipt quotas and missing-timesheet reminders;
manage employee departments, locations, start dates and finance grants; invite
people directly into the organization; and confirm safe offboarding. Invitations
are in-app, email-matched and expire after seven days; they grant no project or
admin role. Expense/leave entitlement rules are off until configured.

Offboarding revokes Arc sessions and roles, reconciles outstanding work and pauses
timers while retaining historical records. External access and equipment checks
are manual acknowledgements. Submitted expenses retain their policy snapshot;
duplicate receipt warnings require an explanation before approval. Company hub
records, retry receipts and metadata audit changes persist in MongoDB transactions.
Optional scanning, encrypted backups and restricted database credentials require
operator setup; see [operations](../ops/README.md).

Organization admins can now manage workspace roles and admin grants directly in
the people directory. Searches survive refresh and registered people without work
profiles remain visible. For policy, privacy, integration and rollout boundaries,
see [company readiness](../COMPANY_READINESS.md).

### Personal workspace and organization pulse

**Action inbox** gathers pending manager approvals, your event invitations,
organization announcements, story notifications, appreciation and published
feedback. Seen receipts persist across devices; marking something seen is not
an approval or RSVP. Every read checks current permissions.

**Arc Impact** is a private monthly evidence trail of dated completed stories,
received appreciation and published feedback. Write or seed an achievement
summary from that evidence, save it with a version check, and export the saved
summary/evidence as text. No employee ranking or automatic performance score.
Unsaved monthly edits retain their reviewed version across background refreshes
and navigation within the tab. A newer saved version requires deliberate
reconciliation; unsaved text is cleared on sign-out and is not reload-durable.

**Your rhythm** stores workday timezone/start, opt-in reminders and quiet hours,
and protected focus blocks. Member onboarding points to personal setup and
assigned work, rather than inviting people or planning without permission.
Google and Microsoft 365 busy-only connections require separate consent and
provider configuration. Refresh tokens are encrypted; failed refreshes retain
the previous snapshot, which expires after 24 hours. Microsoft supports work
and school accounts here. The first connector does not automatically write
events back to providers; invitation export still uses ICS.

Capacity clips meetings/focus to weekday work windows after leave and deducts
overlap once. The same calculation feeds summaries, planning, reviewed-plan
capacity validation and assistant answers. Calendar/focus changes invalidate
reviewed planning proposals. Half-day leave has no AM/PM field, so busy time is
capped at the remaining day's hours. Closed sprint capacity is not frozen.

The admin dashboard includes **Organization pulse**: blocked/aging work,
estimated overload, absences, net time and reporting gaps per workspace. It
uses delivery records, not private journal participation or feedback. Meeting
suggestions consider Arc bookings, leave, focus and fresh external snapshots;
other availability is explicitly unknown and booking rechecks conflicts.
Operational history records selected access/organization/leave changes without
private request bodies. It is not a tamper-evident compliance log.

See [operations setup](../ops/README.md) for calendar registration, durable reminder
retry semantics, private backups/restore rehearsal and least-privilege runtime
credentials. Scheduler, mail delivery and production grants are not enabled
automatically by these features.

Plan approval, story splitting, timer transitions and triage mutations require a **replica set or Atlas**
when using MongoDB. Standalone MongoDB rejects those operations with a clear
503 and no partial saves; Arc never falls back to a sequence of independent
writes. The supplied Compose setup initializes a single-node `arc` replica set
and waits for it to become primary, retaining the existing data volume. For
other installations, enable a replica set and include its name in
`MONGODB_URL`, or use Atlas. See [MongoDB transaction requirements](https://www.mongodb.com/docs/manual/core/transactions-production-consideration/).

To verify rollback and concurrent retries against a real, isolated local
database (requires `mongod` on PATH):

```bash
ARC_TEST_MONGO=1 .venv/bin/pytest tests/test_batch_mutations.py -q
ARC_TEST_MONGO=1 .venv/bin/pytest tests/test_timer_triage_recovery.py -q
```

The fixture starts a temporary replica set on a private local port and stops it
afterward. It never connects to the database configured in `.env`.
CI runs these two transaction suites against a real disposable MongoDB replica
set and runs `tests/test_postgres_store.py` against a disposable PostgreSQL
database named `arc_test`; database regressions therefore block pull requests.

Timer responses include `project_id`, `run_id`, `version` and `settling`.
`GET .../timer` returns your current timer even when it belongs to another
project you can still access. Address pause/resume/stop requests to that
`project_id`, with an `operation_id`, `expected_run_id` and `expected_version`.
Include `expected_run_id: null` when starting with no known active run. Older
no-body actions remain valid within the addressed project, but omit stale-window
and exact-request protections. Clients should refresh the current timer after
a replay: the receipt is the original response, not necessarily the latest run.

These transitions are atomic, but concurrent sprint closure, story moves or
deletion versus a new timer start still need a shared lifecycle transaction or
fence. Do not treat this pass as a fully serialized lifecycle implementation.

Every field a query filters on carries an index, and a test asserts that, since
a missing one silently turns a query back into a collection scan.

`MODEL_PROVIDER` chooses who answers, and every model call in the product goes
through `app/model.py` so there is one place to change it:

- `nvidia` (the default) uses NVIDIA's OpenAI-compatible API Catalog endpoint,
  `NVIDIA_API_KEY`, and `NVIDIA_MODEL` (defaults to
  `nvidia/nemotron-3.5-lightning-30b-a3b`). NVIDIA offers trial access, subject
  to account quotas and its current API Trial Terms. Those terms permit content
  use to improve services; do not send sensitive work/customer data unless the
  applicable terms and account controls have been reviewed and approved.
- `anthropic` remains an optional hosted alternative with
  `ANTHROPIC_API_KEY`; `ANTHROPIC_MODEL` defaults to `claude-opus-5`.
- `local`, which runs a Hugging Face model on this machine through MLX — free,
  offline, no key, Apple silicon only. `pip install '.[local-model]'`, then set
  `MODEL_PROVIDER=local`. `LOCAL_MODEL` defaults to Qwen2.5 7B, 4-bit: about
  4.3 GB, downloaded on first use, and comfortable on a Mac with 16 GB. It
  follows the instructions the 3B it replaced ignored -- answering in JSON,
  using names rather than guessed pronouns. The first answer waits a few
  seconds for the weights to load, and answers are slower and less reliable
  than hosted Nemotron, which is what the guardrails are there for. On 8 GB, set
  `LOCAL_MODEL=mlx-community/Qwen2.5-3B-Instruct-4bit`.
- Neither. The planner balances on capacity alone, the narrative is assembled
  from the same signals, reviews are the counted record, and the work memory
  answers with the memories it matched.

`generated_by` says which model actually answered —
`nvidia/nemotron-3.5-lightning-30b-a3b`, the configured Anthropic model,
`Qwen2.5-7B-Instruct-4bit (local)` or `rules` — and the UI shows it.

`MODEL_TIMEOUT_SECONDS` sets the SDK request timeout and the streaming consumer's
total deadline, including local lock waiting. `MODEL_MAX_RETRIES` bounds SDK
retries; non-streaming hosted calls can take multiple request timeouts when
retried. `MODEL_MAX_INPUT_CHARS` / `MODEL_MAX_OUTPUT_TOKENS` cap input and output.
Oversized, timed-out, refused, empty, or malformed answers fall back to rules.
Provider health records only counts and latency per project; prompts and answers
are never written to telemetry. In addition, every configured-provider request
reserves its maximum token allowance against an organization (or standalone
project) UTC-day budget before project context leaves Arc. `AI_SCOPE_DAILY_REQUESTS`
and `AI_SCOPE_DAILY_RESERVED_TOKENS` are durable MongoDB ceilings across restarts;
`AI_SCOPE_MAX_CONCURRENT_CALLS` limits active provider work per scope in the
supported single-process topology. The persisted metric contains only scope,
day, count, reserved-token upper bound, success/fallback and latency totals.

`MODEL_MAX_CONCURRENT_STREAMS` defaults to four active producer threads per
server process. Busy streams fall back to rules without queuing another worker.
Each stream queues at most 32 chunks of 4,096 characters and accepts at most
128,000 generated characters. Client disconnect, Stop, closing the assistant,
and workspace changes cancel generation; the browser also has a 90-second
deadline covering connection and body reads. A final checked answer is required
before proposals become available. Interrupted model output is discarded before
the server builds its rules answer; browser interruptions show an incomplete
answer with no actions and exclude that answer from later conversation context.

Cancellation closes hosted SDK resources and cooperatively stops local token
generation. A native local model load or token computation already in progress
cannot be forcibly interrupted by Python. Its stream slot stays occupied until
the worker exits, keeping repeated timeouts from creating unlimited threads.
Live-provider cancellation and load behavior still need release-environment
verification.

`NVIDIA_API_KEY` also writes the reviews and answers work-memory questions.
Without it the counted facts and the matching memories are all still there; the
prose around them is not.

Set `EMAIL_PROVIDER=resend`, `RESEND_API_KEY`, and `EMAIL_FROM` to send through
Resend; verify the sender domain in Resend first. Alternatively, set
`EMAIL_PROVIDER=smtp` with `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURITY`,
`SMTP_USERNAME`, and `SMTP_PASSWORD`. Without a configured provider, messages
are not delivered and only a generic configuration notice is logged. Mail
bodies, addresses, API keys, and credential links are not written to logs.
Confirmation banners stay hidden until a provider is configured. Password
recovery requires working mail delivery. `PUBLIC_URL` puts whole links in emails.

`SCHEDULER_ENABLED` (default on) runs the standup and reminder job inside the
app, once a minute. Messages are claimed before they are sent, so several
workers cannot double up; set it to `false` on all but one if you would rather
not rely on that.

### Sign in with Google or GitHub

Make an OAuth app with the provider, give it the redirect address
`PUBLIC_URL/auth/oauth/google/callback` (or `.../github/callback`), and set
`GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`, or `GITHUB_CLIENT_ID` and
`GITHUB_CLIENT_SECRET`. Each shows on the sign-in page once both are set.

The provider vouches for the address -- GitHub's primary address, only if
confirmed -- so it signs into the account with that address, or makes one,
confirmed from the start. An account whose address was never confirmed is
taken back by its owner: its other sessions end and its password stops
working, as with a reset link. The sign-in is tied to the browser that
started it, and the session comes back in the address's fragment, which never
reaches a server's logs. Google does not sign anyone in inside an app's own
window, so the desktop app offers GitHub only.

### Knowing when it is unwell

- `GET /health` answers 200 with the store in use and `APP_VERSION`, and 503
  when MongoDB cannot be reached -- point an uptime check (UptimeRobot, Better
  Stack, a load balancer) at it. The container's own health check uses it too.
- `GET /health/live` is a process-only liveness probe. Use it for automatic
  restarts, while `/health` remains the readiness probe that can take an
  unhealthy instance out of traffic without creating a restart loop.
- `SENTRY_DSN` sends unhandled errors, and everything logged as an error, to
  Sentry. The container installs `sentry-sdk`; elsewhere,
  `pip install '.[observability]'`. Names, emails and what people wrote are
  kept out of reports.
- Errors in people's browsers are sent to `POST /client-errors` -- five a page
  at most, twenty per address per ten minutes -- and logged, so they reach
  Sentry too.
- `LOG_FORMAT=json` writes one JSON object a line, for a log collector.
  Each request adds its trusted `request_id`, route template, status and
  duration; bodies, query strings, user identity and concrete resource IDs are
  not logged. The same request ID tags Sentry events for correlation.
- HTTP responses include a server-generated `X-Request-ID`; caller-provided IDs
  are not trusted. API errors use a `detail` field, with validation errors
  returning a list of field problems, conflicts returning 409, and throttling
  returning 429 plus `Retry-After` when available. An unexpected server error
  returns a generic 500 with `outcome: "unknown"`: for a write, the server may
  not know whether it committed, so refresh and check the record before trying
  again. The browser error retains the request ID for support. Provider
  unavailability may return a safe, specific 503 detail; clients should not
  automatically replay write requests.

### First run

A new workspace opens with a checklist of the six steps in the order they have
to happen, each reading real state so it cannot claim progress that is not
there. It disappears once the workspace is running, and can be hidden before
then.

### Keyboard

`⌘K` (or `/`) opens a command palette over the whole product: jump to any view,
run any action, or open any story by name. Arrow keys move, Enter opens, Escape
closes. Everything reachable by mouse is reachable from there. Stories are
searched on the server as you type, so any story in the project is found -- a
closed sprint's, or the backlog past its first page -- by its key (ATL-12),
its title or its description, best match first.

## Frontend

The portal in `frontend/` is dependency-free and served by FastAPI. It renders
into an empty shell, so `index.html` holds only a `noscript` message.

`portal.css` is a small design system: every colour, space, radius and type
size is a custom property, which is what makes the dark theme a token swap
rather than a second stylesheet. Add colours as tokens, not as literals.
The supplied light designs are the default on every device; the theme button
in the top bar switches to dark mode and remembers that choice in the browser.

The look follows the screens in `auto scrum designs/`: a white sidebar and a
translucent top bar around a cool mist canvas, pure white cards with generous
radii, deep evergreen for the one thing that matters on a card and mint for
progress, pill buttons, and small uppercase labels over large bold figures.
Type is Plus Jakarta Sans (SIL Open Font License, in `frontend/fonts/`). Icons
are Material Symbols outlines (Apache License 2.0), inlined as SVG from
`modules/symbols.js`, which holds only the ones the app draws. `theme.css`,
loaded last, carries the design over the components in `portal.css` and
`portal-extra.css`; the deep green "hero" cards have their own tokens
(`--hero-*`). Most pages open with four figures, the first in deep green, over
a wide column and a narrower one: the dashboard's daily burn, epics and team
allocation beside the sprint gauge, the AI's read and the time tracker; the
board's summary strip and columns; the backlog's epic roadmap, triage and
ranked table; the journal's rhythm, quick entry and 1-on-1 brief; settings and
integrations.
The dashboard keeps the first-run checklist below its sprint figures so
onboarding does not displace the live sprint overview.

Modals are declared one per entry in `MODALS` — fields plus an async submit —
and every one writes through the API. Drag-and-drop is native HTML5, the
palette is a filtered list over a plain input, and the charts -- the burndown
and velocity in Analytics, the sprint gauge -- are inline SVG: the portal still has no runtime dependencies.

It works down to 390px: layouts reflow against the available workspace width,
so the fixed sidebar is accounted for on desktop and tablet; below 900px the
sidebar becomes a scrolling tab strip. Anything that cannot usefully reflow
scrolls inside its own box rather than dragging the page sideways.

Every text colour clears WCAG AA (4.5:1) against the surfaces it is used on, in
both themes, and `frontend/tests/contrast.test.js` recomputes that from the
tokens so a colour change is what it checks. An axe-core audit across every
view reports no violations.

Workspace UI state is cached in browser local storage so a reload has something
to draw immediately, but the API is the source of truth, and the workspace
re-reads it after every change.

That re-read is kept to one sprint's worth. It used to fetch every story the
project had ever had, one request after another: for a year of work and a
2,000-row import, fifteen sequential requests and 2.3 MB after every card
drag. Now it is 77 KB in two rounds:

- Everything that does not depend on the running sprint goes out at once,
  then the running sprint's stories, summary, narrative and standup at once.
- The board reads `GET .../sprints/{id}/issues`, not every story.
- Analytics and the sprint list read `GET .../history`: per sprint, how many
  stories and how many points were delivered; per person, the hours logged.
  The server adds them up instead of sending what to add.
- The backlog comes 100 at a time, in the order it arrived (for an import,
  the rank it had), with `X-Total-Count` for the rest and **Show more**.
- Journal suggestions read `GET .../issues?assignee_id=...&completed_since=...`,
  so a story finished the day before a sprint closed is still offered after.

Every change still re-reads all of it rather than only what that change could
have touched. At this size the difference is a few kilobytes, and a missed
dependency in that bookkeeping is a screen that quietly shows stale numbers.

## As an app on your computer

Two ways, both talking to the same team server as the web version:

- **Install it from the browser** -- nothing to download. Chrome and Edge show
  an install button in the address bar; Safari has File → Add to Dock. It
  opens in its own window with its own icon.
- **The desktop app** for macOS (`.dmg`) and Windows (`.exe`, `.msi`),
  about 4 MB. It starts with email and detects a configured, saved or local workspace,
  with system notifications and opening at login. See `desktop/README.md`.

It updates itself. At launch, and from Server → Check for Updates…, it reads
`latest.json` from this repository's latest release and offers what is newer;
installing waits for a yes, since the app restarts to finish. Every update is
signed with a key whose public half is built into the app, so it installs
nothing made anywhere else. Releases come from the Desktop app workflow on a
`desktop-v*` tag, as drafts to publish.

- **The feed must be reachable.** A private repository's release files need a
  sign-in, which the app does not have: publish releases from a public
  repository, or change `plugins.updater.endpoints` in
  `desktop/src-tauri/tauri.conf.json` to wherever they are.
- **The update key** lives in `~/.tauri/ai-auto-scrum.key` (with its password
  beside it) on the machine that made it, and in the repository's
  `TAURI_SIGNING_PRIVATE_KEY` secrets. Keep a copy: lose it, and installed apps
  can only be updated by reinstalling.
- **Signing the installers** needs certificates bought from Apple (a Developer
  ID, $99 a year) and a Windows code-signing authority. Until then macOS asks
  people to open the app from System Settings the first time, and Windows
  SmartScreen warns. Put them in the repository's secrets -- the names are at
  the top of `.github/workflows/desktop.yml` -- and the next build is signed,
  and on macOS notarized, with no other change.

## Deploy

### Branding and existing installations

The product is **Arc**. Use `APP_NAME=Arc` and `EMAIL_FROM=Arc <your-sender-address>`
in your deployment environment. Old `.env` files override the updated defaults,
so check these two values when upgrading an older installation. Restart the backend
after changing them; reload connected web/desktop windows for UI changes. Rebuild
and replace the desktop app only when its bundled welcome screen or native metadata changes.

The repository directory, GitHub URL, MongoDB database name, existing calendar event
IDs and updater signing-key filename may still contain the historical project name.
These are compatibility identifiers, not product branding; do not rename them as part
of a cosmetic update or point an existing installation at a different database.
Previously added authenticator entries, downloaded files and browser-installed app names
can also retain their original label. Their existing credentials and data remain valid.
If your server uses the in-memory store, restarting clears that data—use persistent
MongoDB for anything you need to keep.

A team server is one command: the app, MongoDB behind it, and a nightly backup.

```bash
python -c 'import secrets; print(secrets.token_urlsafe(48))'   # into .env as AUTH_SECRET
docker compose up -d --build
```

Settings come from `.env`, as they do locally. The database address is set by
the compose file, so a `MONGODB_URL` meant for local work does not leak in, and
the model is NVIDIA's (with `NVIDIA_API_KEY`) or the rules: a local model
runs through MLX on Apple silicon, which a Linux container does not have.
`PORT` changes the published port.
MongoDB runs as a single-node replica set for transaction support. This makes
batch changes atomic; it is not a multi-node high-availability deployment.

- **Data** lives in the `mongo-data` volume. It survives restarts, rebuilds
  and `docker compose down`; only `docker compose down -v` deletes it.
- **Backups**: a dump a day into `./backups` (or `BACKUP_DIR`), the last 14
  kept. A volume is not a backup -- it goes with the disk, and with a mistaken
  `down -v`. On a Mac, Docker Desktop shares only `/Users`, `/Volumes`,
  `/private` and `/tmp`, so a project kept elsewhere -- `/Applications`, say --
  sets `BACKUP_DIR` in `.env` to an absolute folder under one of those, or adds
  its own folder under Settings → Resources → File sharing. Restore one:

  ```bash
  docker compose exec -T mongo mongorestore --gzip --archive --drop \
    < backups/ai_auto_scrum-2026-09-26.archive.gz
  ```

**On the internet**, with HTTPS: point a domain at the server, set `DOMAIN`
and `PUBLIC_URL` (`https://` plus the domain) in `.env`, and

```bash
docker compose --profile https up -d --build
```

Caddy takes a certificate from Let's Encrypt and renews it by itself; ports 80
and 443 have to reach the server. Without `DOMAIN` it serves `localhost` on a
certificate of its own, to try the setup. The app trusts only the proxy to say
who a client is: trusting nobody made every visitor look like the proxy and
share one rate limit, and trusting everybody would let anyone reaching port
8000 directly claim any address they liked.

A small server is enough -- one core and 1 GB of memory runs a team -- on any
provider that gives you a machine with Docker. Set `PUBLIC_URL`, so links in
emails are whole, and configure Resend or SMTP, so they are sent.

The image runs as a non-root user and without `--reload`. `AUTH_SECRET` has no
default and the app refuses to start without one, so a misconfigured container
fails immediately rather than serving with a known secret.

Before a public deployment, start from `.env.production.example` and run
`python -m app.deployment`. The check reports missing settings by name without
printing their values. With `ENVIRONMENT=production`, the API also refuses to
start when durable storage, HTTPS URLs, mail delivery, release identity,
structured logging, error reporting, the selected AI provider or related
credential pairs are unsafe or incomplete.

Running the app on the host with `MONGODB_URL` pointing at any MongoDB keeps
everything across restarts while still using a local model.

## Version identities

Arc versions its server and desktop shell independently. The backend/API release
is defined once in `app/version.py`; both Python package metadata and FastAPI's
OpenAPI version read that value. The desktop release is defined by the matching
versions in `desktop/src-tauri/tauri.conf.json` and `Cargo.toml`, checked by the
desktop packaging tests. A desktop shell update does not imply a server API
version change, and updating the server does not require rebuilding the shell.

`APP_VERSION` identifies the exact deployed build (a commit SHA or release tag),
not the API version. It appears in telemetry and development health responses;
production health probes intentionally disclose only health status. Record both
the server build and desktop version when diagnosing a desktop issue. `dev` is
allowed locally; production preflight requires an explicit build identity.

## Test

```bash
pytest                 # API, capacity maths, burndown, signals, planner, auth
npm test               # the browser portal, in jsdom
PYTHON=.venv/bin/python npm run e2e   # the real server in a real browser, and axe
ruff check .
npm run format:check
```

`.github/workflows/ci.yml` runs all of this on every push and pull request, in
three jobs: the API and planner on Python, the browser portal on Node, and end
to end. That last starts the server in memory and drives it with Chromium --
signing up, dragging a card, a teammate's change arriving, ranking by
keyboard -- and runs axe over every view, the story panel and the assistant,
in light and dark. A serious accessibility problem fails the build. The first
run needs `npx playwright install chromium webkit`. The responsive matrix also
uses WebKit (the Mac app's browser engine), covering light/dark layouts across
360–1920px, long names, expanded company forms, drawers and account dialogs.

Hosted model calls are covered without contacting a provider:
`tests/test_model_calls.py` pins request shapes and failure handling, while the
planner and narrator tests stub calls to exercise the surrounding logic.

The Python suite is order-independent; `conftest.py` resets the store between
tests. The frontend suite imports the same module graph the browser imports, so
an import and export that disagree fail at import time rather than in a browser.

`npm` is here only for the tests and prettier. Nothing the server
serves is built or bundled -- the portal is still plain ES modules.

## Known limits

- The in-memory store (no `MONGODB_URL`) still scans, and is single-process. It
  is for local work, not for running the product.
- Closing a sprint freezes its non-identifying capacity facts: working days,
  holidays, availability and calendar deductions. Sprint creation, editing,
  closure/carry-over and deletion run inside the store's atomic boundary, with
  current actor/project authorization checked after waiting for the transaction.
  Scoped projects require delivery-lead authority for these actions; the legacy
  project policy retains its existing collaborative behavior. Explicit null
  sprint edit values are rejected. Timer settlement is a separately recoverable
  prerequisite that freezes accrued time at the close attempt; waiting to retry
  does not add work hours. Closure rolls back carry-over and history if a later
  write fails. Sprint responses carry `version` (legacy records default to 1).
  Browser edits send `expected_version`; stale edits return 409 without writes.
  The editor preserves its draft, loads the latest sprint for explicit review,
  and requires **Keep my draft on this version** before saving over that
  version. A later change conflicts again. API callers that omit the optional
  version retain compatibility but do not receive stale-edit protection.
  Sprint creation and closure accept an optional client-generated UUID
  `operation_id`. Keep the same ID and exact request body after an uncertain
  response; Arc returns the committed sprint or original close report without
  creating another sprint, carrying work twice, or duplicating activity. Reusing
  an ID with a different body returns 409. Requests without an operation ID
  remain compatible but cannot be safely retried after an uncertain response.
- Historical capacity snapshots retain working days,
  leave deductions, meetings, focus time and available hours. Legacy sprints
  closed before this snapshot was introduced still use the best live data
  available and may show a former contributor without historical capacity.
- The burndown dates completion from when an issue first reached done. Analytics
  surfaces legacy finished stories without a date to leads, suggests the sprint
  end, and requires an explicit in-range date before repairing history.
- The planner never rewrites scope automatically. Stories that do not fit offer
  a direct **Split with AI** action; a person edits and explicitly accepts the
  proposed parts. Unfinished dependencies stay out of a plan and are explained
  as waiting work.
- Pasted images are private project attachments. The browser retrieves them
  with the signed-in account, using at most four simultaneous downloads and a
  15-second deadline covering connection and body reads. Failed or unreadable
  images offer **Retry image** without clearing surrounding text or comment
  drafts. Temporary display URLs are released and pending reads cancelled when
  images leave the page or the session changes. Access is checked on every
  download; already downloaded images remain visible until their page is
  replaced or the session changes.
- Undo covers story edits, moving a card, moving a story into a sprint, and
  deleting a story or an epic -- for seven seconds, from the toast. An edit
  undo carries the saved version, so it refuses instead of overwriting a
  teammate's newer change.
- The board shows the active sprint only. Sprint History lazily opens a
  read-only story ledger for every closed sprint, including delivered dates,
  owners and retained split history. Carried work appears at its destination.
- Story points come from the board. `WorkLog.story_points` is still accepted
  but no longer counts toward completion, which is what let the headline
  percentage disagree with the burndown.
- Assignment emails are per project, so work put on someone's name in two
  projects sends two. Journal reminders are claimed per person per day, so they
  only ever arrive once.
- A merged pull request without a usable story key enters human-reviewed triage;
  it never creates backlog work automatically. Journal suggestions come from
  the story a linked pull request finishes, not from the pull request itself.
- CSV imports restore finished work when an existing sprint and valid in-range
  completion date are supplied. Finished rows missing either fact are reported
  and left out rather than dated or scheduled by guesswork.
- Retrieval by meaning is query expansion -- the model names other words for
  the question -- not embeddings, which neither model provider here offers.
  Voyage or Atlas Vector Search is the upgrade when a memory outgrows it.
- Deleting an account takes the person's name out of the activity feed ("A
  former member finished Refund webhooks"), but the events stay: they are the
  team's record of what happened.
