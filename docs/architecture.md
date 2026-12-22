# Architecture

Arc is a **modular monolith**: one FastAPI process owns every domain. It has one
database and three clients (web, desktop and API). That choice is deliberate: one
team and one deploy, with transactions that span domains and no network hops
between services.

```mermaid
flowchart LR
  subgraph Clients
    W[Web app<br/>Vercel · ES modules]
    D[Desktop app<br/>Tauri 2 · Rust]
  end
  subgraph Render["Render (Docker)"]
    API[FastAPI · one Uvicorn worker]
    S[Scheduler<br/>reminders · digests · outbox]
    L[Live updates<br/>SSE]
  end
  DB[(MongoDB Atlas<br/>replica set)]
  AI[[Claude · NVIDIA · local MLX]]
  M[[Resend email]]
  O[[Google · GitHub OAuth]]
  SE[[Sentry]]

  W -- HTTPS + bearer token --> API
  D -- loads the same origin --> W
  API <--> DB
  S <--> DB
  L -- "changed" events --> W
  API --> AI
  S --> M
  API --> O
  API --> SE
```

## Backend layout

```
app/
  main.py               assembles the app: middleware, routers, startup checks
  config.py             typed settings (pydantic-settings), validated at boot
  deployment.py         production preflight; refuses to start with unsafe settings
  routers/              25 routers: auth, projects, sprints, epics, people, assistant, ...
  models.py             API contracts; unknown fields are rejected, not ignored
  store.py              typed repository with MongoDB write-through
  transactions.py       multi-document transactions for critical writes
  mutations.py          idempotency receipts scoped to person, project and request
  planner.py            capacity-aware auto-assignment
  calculations.py       capacity, holiday and utilisation maths (the only copy)
  forecast.py           Monte Carlo completion forecast from completed sprints
  insights.py           burndown and risk signals; pure and offline
  narrator.py           turns computed facts into prose, with a local fallback
  assistant.py          "Ask Arc": permission-scoped answers and checked proposals
  memory.py             team work memory: retrieval, answers, extraction
  live.py               tells open pages a project changed
  notify.py, delivery.py, emailer.py   outbound: Slack, email, durable outbox
  observability.py      JSON logs, Sentry with privacy scrubbing, health
```

The real module structure, with every signature and docstring, is in
[`app/`](../app).

## Key design decisions

**The server computes, the client renders.** Capacity, utilisation and forecast
numbers are calculated once, in Python. The frontend never re-derives them, so
the web app, the desktop app and the API can never disagree.

**Facts first, model second.** Every AI feature takes computed facts as input.
The model only writes prose, and its output is validated: a proposed
reassignment becomes a button only if every story, person and number in it
exists. Each response records `generated_by`, and with no model configured every
feature still returns the facts.

**Idempotent, versioned writes.** Mutating requests carry an `operation_id`, and
a retry with the same request replays the original receipt instead of writing
twice. Edits carry an `expected_version`, so concurrent edits fail loudly rather
than overwrite each other.

**Live updates without leaking data.** A change inside a project is broadcast as a
bare "changed" signal. Each open page then re-reads through the normal,
permission-checked endpoints, so the broadcast never carries data a viewer
shouldn't see.

**One process, honestly documented.** Rate limits, live updates and the
scheduler are process-local by design. Production runs exactly one worker, and
the launcher refuses `--reload` or multiple workers. The limits of that choice
are written down rather than hidden. See [deployment](deployment.md).

## Frontend

The web app uses no framework and needs no build step: native ES modules, one
state module, view functions that return HTML, and a sync layer that hydrates
from the API. A small Node script adds the production API origin and
security headers for Vercel. The desktop app's entry screen is generated from
the same design tokens, so the two never drift apart.

## Desktop

The Tauri 2 shell does three things:

- discovers the workspace for an email address
- verifies the server by checking its web manifest before connecting
- locks the window to that one origin

The app has no backend of its own; it is the same production workspace.
