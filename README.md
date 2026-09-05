# AI Auto Scrum

A sprint planning and delivery workspace for team leads and engineering teams.

## Project structure

- `app/main.py` assembles the FastAPI application.
- `app/routers/` owns auth, projects, and project-scoped sprint operations.
- `app/dependencies.py` owns authentication and project access guards.
- `app/calculations.py` owns capacity, holiday, and utilisation maths. It is the
  only implementation; the frontend renders the numbers the API returns.
- `app/insights.py` owns the burndown and the risk signals. Pure and offline.
- `app/narrator.py` turns those facts into prose, via Claude or a local fallback.
- `app/store.py` owns memory/MongoDB persistence.
- `app/models.py` owns shared API contracts and their validation.
- `frontend/product.js` is the shell: render, focus, DOM wiring, and actions.
- `frontend/modules/` holds `state` (the model and its cache), `views` (functions
  returning HTML), `sync` (API hydration), `format`, `api`, and `storage`.

## What it does

- Sign up, sign in, and hold a session with a bearer token.
- Create a project; the creator becomes its owner.
- Invite teammates by email, with expiry, owner listing, and cancellation.
- Create sprints with a goal and a story-point commitment.
- Book holidays, which reduce a person's available hours for the sprint.
- Log completed work with story points and hours.
- Track issues on a backlog / in-progress / done board with assignees.
- Read per-person capacity, contribution, and sprint progress from one summary
  endpoint, which also carries a burndown and the sprint's risk signals.
- Get a written read on the sprint from `GET .../narrative`.

Project membership is live: someone invited midway through a sprint can be
assigned work and appears in that sprint's capacity immediately.

### Signals and the narrative

`app/insights.py` computes a burndown of points outstanding per working day
against a straight ideal line, plus the things a lead should see: an
overcommitted or under-scoped board, pace against that line, anyone over 100%
utilisation or with nothing logged, unassigned work, and holidays eating a
quarter of capacity. None of it needs a network.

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
MongoDB at startup and loads existing records; if it cannot reach the database
it refuses to start rather than silently accepting writes it will lose.
`GET /health` reports which store is actually in use.

`ANTHROPIC_API_KEY` is optional and enables the written sprint narrative. Without
it the feature still works, from rules instead of a model.

Set `SMTP_HOST`, `SMTP_PORT`, `SMTP_USERNAME`, `SMTP_PASSWORD`, and `EMAIL_FROM`
to send real invitation emails. Without `SMTP_HOST`, invitations are logged.

## Frontend

The portal in `frontend/` is dependency-free and served by FastAPI. It renders
into an empty shell, so `index.html` holds only a `noscript` message.

Workspace UI state is cached in browser local storage so a reload has something
to draw immediately, but the API is the source of truth: members, sprints,
issues, work logs, and the capacity summary are all hydrated from authenticated
project endpoints on every render.

## Test

```bash
pytest                 # API, capacity maths, burndown, signals, auth
npm test               # the browser portal, in jsdom
ruff check .
npm run format:check
```

The Python suite is order-independent; `conftest.py` resets the store between
tests. The frontend suite imports the same module graph the browser imports, so
an import and export that disagree fail at import time rather than in a browser.

`npm` is here only for the frontend tests and prettier. Nothing the server
serves is built or bundled -- the portal is still plain ES modules.

## Known limits

- The whole database is loaded into memory at startup and every query is a scan.
  Fine at this size, and the ceiling to watch.
- Sprints have no frozen roster, so a member who leaves a project disappears
  from past sprint summaries.
- Signing out revokes every session for that account, not just the one device.
  Per-device revocation needs per-token state, which this does not keep.
- The burndown dates completion from when an issue first reached done. Issues
  finished before this was introduced have no date and do not appear on it.
