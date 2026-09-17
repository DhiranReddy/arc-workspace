# AI Auto Scrum

The lead writes the stories. The team books their leave. The sprint plans
itself against who is actually available.

## Project structure

- `app/main.py` assembles the FastAPI application.
- `app/routers/` owns auth, projects, and project-scoped sprint operations.
- `app/dependencies.py` owns authentication and project access guards.
- `app/calculations.py` owns capacity, holiday, and utilisation maths. It is the
  only implementation; the frontend renders the numbers the API returns.
- `app/planner.py` owns auto-assignment: estimates, owners, and the guarantee
  that nobody is planned past their capacity.
- `app/insights.py` owns the burndown and the risk signals. Pure and offline.
- `app/narrator.py` turns those facts into prose, via Claude or a local fallback.
- `app/memory.py` owns the team's work memory: retrieval, answers, and extraction.
- `app/review.py` owns quarterly, half-yearly and yearly reviews written from the journal.
- `app/store.py` owns memory/MongoDB persistence.
- `app/models.py` owns shared API contracts and their validation.
- `frontend/product.js` is the shell: render, focus, DOM wiring, and actions.
- `frontend/modules/` holds `state` (the model and its cache), `views` (functions
  returning HTML), `sync` (API hydration), `format`, `api`, and `storage`.

## What it does

- Sign up, sign in, and hold a session with a bearer token.
- Create a project; the creator becomes its owner.
- Invite teammates by email, with expiry, owner listing, and cancellation.
- Collect stories in a backlog before committing to them, and plan them into a
  sprint when you are ready. Unfinished work returns there when a sprint closes.
- Create sprints with a goal and a story-point commitment.
- Book leave on a calendar that shows who is away and shades the sprint days.
  Leave reduces the hours the planner has to work with.
- Set each teammate's daily hours and skills, which is what the planner assigns
  against.
- Plan a sprint: every unassigned story gets an estimate and an owner, chosen
  against real availability. Review and edit it before anything is written.
- Log completed work with story points and hours.
- Track stories on a drag-and-drop board, and open any of them in a side panel
  to edit the title, description, points, owner and status.
- Read the daily standup off the board: what each person finished since the
  last working day, what they have running, and what is in their way.
- Say a story waits on another. Blocked work is marked on the board, raised as
  a signal, and left out of a plan rather than having hours reserved for it.
- Read per-person capacity, contribution, and sprint progress from one summary
  endpoint, which also carries a burndown and the sprint's risk signals.
- Ask when the outstanding work will be done, answered as a range from the
  team's own slowest and fastest sprints.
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
off-scale estimate snaps to 1/2/3/5/8/13, work piled on someone full moves to
someone free, and anything that fits nobody comes back as unplanned with a
reason rather than being crushed onto whoever is left.

Plans leave 15% of everyone's time free by default, so a sprint is not booked
to the last hour; `?headroom=0` packs it. The exception is a story larger than
anyone's headroom, which uses the reserve rather than being called impossible.
`?include_backlog=true` pulls unscheduled work in as candidates.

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
planner matches stories against them.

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
  Only the writer can remove an entry; not even the lead can.
- **The review.** `GET .../members/{id}/review?period=2026-Q3` (or `2026-H1`,
  or `2026`). Counted first, and never judged from the counts: journal entries,
  days with an entry out of working days *less leave*, stories finished and
  their points, hours logged. A period still running is counted up to today.
  With a model it adds a summary, remarks on the work as a developer and as a
  team player, and up to six highlights, each drawn from the record. Without
  one there are no remarks and the record is the review. **Copy for a
  one-to-one** puts all of it on the clipboard as plain text.
- **Who can see it.** A journal and its reviews are about one person's
  performance, so they are open to that person and the project lead only.
  Teammates get a 403 on each other's reviews and never see each other's
  entries.

The review prompt is written for the fact that people forget to journal: a day
with no entry is not a day without work, gaps are never treated as low effort,
and a thin record is called thin. It also forbids scores, rankings, comparisons
with colleagues, claims about how time was split (the journal does not record
time), and guessed pronouns. Journal text is treated as data, not instructions.

Tested against a local Qwen2.5-3B: its output parses, and a journal line telling
it to rate the person 10/10 had no effect. That small model did **not** follow
the time-split or pronoun rules. Whether `claude-opus-5` does is unverified until
it runs with a real key, which is why the page asks readers to check remarks
against the record beneath them.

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
because both can spend model budget. Retrieval is word overlap, so "holiday"
does not find a memory that only says "leave"; embeddings are the upgrade when
a team's memory is large enough for that to matter.

### The standup

`GET .../standup` answers the three standup questions per person from stored
facts, so nobody types an update. It defaults to the previous _working_ day,
which is why a Monday reaches back over the weekend instead of reporting an
empty morning. Nothing in it is generated prose: the value is that every line
is a fact somebody can check.

It also surfaces the two things a round-the-room misses -- someone with nothing
finished, nothing running and no hours logged, and work in flight with nobody's
name on it, which no person's turn would mention.

### Signals and the narrative

`app/insights.py` computes a burndown of points outstanding per working day
against a straight ideal line, plus the things a lead should see: an
overcommitted or under-scoped board, pace against that line, anyone over 100%
utilisation or with nothing logged, anyone owning more work than their hours
after leave, unassigned work, and holidays eating a quarter of capacity. None of it needs a network.

`app/narrator.py` hands those facts to `claude-opus-5` to write two paragraphs.
It runs at low effort -- the analysis is already done, so this is a writing
task -- and is cached on the facts themselves, so a dashboard re-render, a team
all opening the same board, or a refresh that changed nothing costs nothing.

Without `ANTHROPIC_API_KEY`, or if the call fails or is refused, a narrative
assembled from the same signals stands in. The `generated_by` field says which
one you got, and the UI shows it. **The signals are always real**; only the
prose depends on the model.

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

`MONGODB_URL` is optional. Without it the API uses an in-memory store, which is
fine for local work and loses everything on restart. With it, the service pings
MongoDB at startup, creates its indexes, and queries the database directly —
nothing is mirrored in memory. If it cannot reach the database it refuses to
start rather than silently accepting writes it will lose. `GET /health` reports
which store is actually in use.

Every field a query filters on carries an index, and a test asserts that, since
a missing one silently turns a query back into a collection scan.

`ANTHROPIC_API_KEY` is optional. It enables story estimation and skill-matched
assignment in the planner, and the written sprint narrative. Without it both
still work: the planner balances on capacity alone and the narrative is
assembled from the same signals. Check `generated_by` to see which you got.

Set `SMTP_HOST`, `SMTP_PORT`, `SMTP_USERNAME`, `SMTP_PASSWORD`, and `EMAIL_FROM`
to send real invitation emails. Without `SMTP_HOST`, invitations are logged.

### First run

A new workspace opens with a checklist of the six steps in the order they have
to happen, each reading real state so it cannot claim progress that is not
there. It disappears once the workspace is running, and can be hidden before
then.

### Keyboard

`⌘K` (or `/`) opens a command palette over the whole product: jump to any view,
run any action, or open any story by name. Arrow keys move, Enter opens, Escape
closes. Everything reachable by mouse is reachable from there.

## Frontend

The portal in `frontend/` is dependency-free and served by FastAPI. It renders
into an empty shell, so `index.html` holds only a `noscript` message.

`portal.css` is a small design system: every colour, space, radius and type
size is a custom property, which is what makes the dark theme a token swap
rather than a second stylesheet. Add colours as tokens, not as literals.

Modals are declared one per entry in `MODALS` — fields plus an async submit —
and every one writes through the API. Drag-and-drop is native HTML5, the
palette is a filtered list over a plain input, and the burndown and velocity
charts are inline SVG: the portal still has no runtime dependencies.

It works down to 390px: below 900px the sidebar becomes a scrolling tab strip
and the grid collapses to one column. Anything that cannot usefully reflow
scrolls inside its own box rather than dragging the page sideways.

Every text colour clears WCAG AA (4.5:1) against the surfaces it is used on, in
both themes, and `frontend/tests/contrast.test.js` recomputes that from the
tokens so a colour change is what it checks. An axe-core audit across every
view reports no violations.

Workspace UI state is cached in browser local storage so a reload has something
to draw immediately, but the API is the source of truth: members, sprints,
issues, work logs, and the capacity summary are all hydrated from authenticated
project endpoints on every render.

## Deploy

```bash
docker build -t ai-auto-scrum .
docker run -p 8000:8000 \
  -e AUTH_SECRET="$(python -c 'import secrets; print(secrets.token_urlsafe(48))')" \
  -e MONGODB_URL="mongodb://..." \
  ai-auto-scrum
```

The image runs as a non-root user and without `--reload`. `AUTH_SECRET` has no
default and the app refuses to start without one, so a misconfigured container
fails immediately rather than serving with a known secret.

## Test

```bash
pytest                 # API, capacity maths, burndown, signals, planner, auth
npm test               # the browser portal, in jsdom
ruff check .
npm run format:check
```

`.github/workflows/ci.yml` runs all of this on every push and pull request, in
two jobs: the API and planner on Python, the browser portal on Node.

The Anthropic call is covered without contacting it: `tests/test_model_calls.py`
pins the request shape and every way the reply can fail, while the planner and
narrator tests stub it out to exercise the logic around it.

The Python suite is order-independent; `conftest.py` resets the store between
tests. The frontend suite imports the same module graph the browser imports, so
an import and export that disagree fail at import time rather than in a browser.

`npm` is here only for the frontend tests and prettier. Nothing the server
serves is built or bundled -- the portal is still plain ES modules.

## Known limits

- The in-memory store (no `MONGODB_URL`) still scans, and is single-process. It
  is for local work, not for running the product.
- Sprints have no frozen roster, so a member who leaves a project disappears
  from past sprint summaries.
- Signing out revokes every session for that account, not just the one device.
  Per-device revocation needs per-token state, which this does not keep.
- The burndown dates completion from when an issue first reached done. Issues
  finished before this was introduced have no date and do not appear on it;
  `PATCH` an issue's `completed_on` to place them.
- The planner does not split stories or account for dependencies between them.
- Dragging a card writes immediately and rolls back on failure; there is no
  undo beyond dragging it back.
- The board shows the active sprint only. Older sprints are read-only history.
- Story points come from the board. `WorkLog.story_points` is still accepted
  but no longer counts toward completion, which is what let the headline
  percentage disagree with the burndown.
