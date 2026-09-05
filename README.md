# AI Auto Scrum

A sprint planning and delivery workspace for team leads and engineering teams.

## Project structure

- `app/main.py` assembles the FastAPI application.
- `app/routers/` owns auth, projects, scoped sprint operations, and legacy compatibility routes.
- `app/dependencies.py` owns authentication and project access guards.
- `app/store.py` owns memory/MongoDB persistence.
- `app/models.py` owns shared API contracts.
- `frontend/modules/` owns reusable browser storage and API clients.
- `frontend/product.js` owns the product shell and composes the browser modules.

## First slice

- Create teams and sprints with a story-point commitment.
- Add team members and planned holidays.
- Log completed work with story points and hours.
- Review per-person capacity, contribution, and sprint progress.
- Keep the summary endpoint ready for an AI narrative layer.

## Run locally

Requires Python 3.11+. MongoDB is optional for local development; the API uses an in-memory store when `MONGODB_URL` is not configured. When configured, the service pings MongoDB at startup, loads existing records, and persists members, sprints, holidays, work logs, and issues.

```bash
python -m venv .venv
source .venv/bin/activate
pip install -e '.[dev]'
cp .env.example .env
uvicorn app.main:app --reload
```

Open `http://127.0.0.1:8000/` for the sprint dashboard or `http://127.0.0.1:8000/docs` for the interactive API.

The dependency-free product portal lives in `frontend/` and is served by FastAPI. It includes:

- Public landing, sign-in, and sign-up flows.
- First-project setup where the creator becomes project lead.
- Workspace navigation for overview, analytics, sprints, calendar, and team.
- Real signup, login, password hashing, bearer tokens, and current-user validation.
- Authenticated projects with owner/member boundaries and invitation records.
- Secure invitation acceptance with email matching and membership activation.
- Background invitation email delivery with SMTP configuration and local logging fallback.
- Invitation lifecycle management with expiry, owner listing, and cancellation.
- Project-scoped sprint creation and history endpoints restricted to members.
- Authenticated frontend hydration for project members, sprints, and issues.
- New API projects start with an empty state and a guided first-sprint action.
- Jira-style sprint work board with backlog, in-progress, and done issue columns.
- Persistent issue creation, assignees, story points, and status movement.
- Live planning signal showing scoped points, sprint room, and completed points.
- Work board search and assignee filters for daily team use.
- Teammate invitation and project creation modals.
- Year-oriented sprint history, capacity graphs, delivery trends, and holidays.

The portal stores its workspace UI state in browser local storage, while account identity is authenticated through the FastAPI auth endpoints. Configure `AUTH_SECRET` and `MONGODB_URL` before using this beyond local development.

When a project was created through the API, the dashboard hydrates its team, sprint, and issue data from authenticated project endpoints. Older local-only sessions continue to use the browser fallback until migrated.

Set `SMTP_HOST`, `SMTP_PORT`, `SMTP_USERNAME`, `SMTP_PASSWORD`, and `EMAIL_FROM` to send real invitation emails. Without `SMTP_HOST`, invitation messages are logged for local development.

## Test

```bash
pytest
ruff check .
```
