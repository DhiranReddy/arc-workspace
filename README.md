# AI Auto Scrum

A sprint planning and delivery workspace for team leads and engineering teams.

## Project structure

- `app/main.py` assembles the FastAPI application.
- `app/routers/` owns auth, projects, and project-scoped sprint operations.
- `app/dependencies.py` owns authentication and project access guards.
- `app/calculations.py` owns capacity, holiday, and utilisation maths. It is the
  only implementation; the frontend renders the numbers the API returns.
- `app/store.py` owns memory/MongoDB persistence.
- `app/models.py` owns shared API contracts and their validation.
- `frontend/product.js` owns the product shell and composes the browser modules.
- `frontend/modules/` owns reusable browser storage and API clients.

## What it does

- Sign up, sign in, and hold a session with a bearer token.
- Create a project; the creator becomes its owner.
- Invite teammates by email, with expiry, owner listing, and cancellation.
- Create sprints with a goal and a story-point commitment.
- Book holidays, which reduce a person's available hours for the sprint.
- Log completed work with story points and hours.
- Track issues on a backlog / in-progress / done board with assignees.
- Read per-person capacity, contribution, and sprint progress from one summary
  endpoint, which is also where an AI narrative layer would attach.

Project membership is live: someone invited midway through a sprint can be
assigned work and appears in that sprint's capacity immediately.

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
pytest
ruff check .
npx prettier --check 'frontend/**/*.{js,css,html}'
```

The suite is order-independent; `conftest.py` resets the store between tests.
There is no browser test harness, so frontend changes are checked by hand.

## Known limits

- The whole database is loaded into memory at startup and every query is a scan.
  Fine at this size, and the ceiling to watch.
- Sprints have no frozen roster, so a member who leaves a project disappears
  from past sprint summaries.
- Session tokens cannot be revoked before they expire after seven days.
