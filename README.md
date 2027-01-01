<p align="center">
  <img src="media/arc-mark.svg" width="72" alt="Arc logo">
</p>

<h1 align="center">Arc</h1>

<p align="center">
  <b>Sprint planning built on who is actually available, and the work journal your reviews are written from.</b>
</p>

<p align="center">
  <a href="https://arc.dhiranreddy.cyou"><b>Live app</b></a> ·
  <a href="media/demo.mp4"><b>Demo video</b></a> ·
  <a href="https://github.com/DhiranReddy/arc-workspace/releases/latest"><b>Desktop downloads</b></a> ·
  <a href="docs/architecture.md">Architecture</a> ·
  <a href="docs/engineering.md">Engineering</a> ·
  <a href="docs/deployment.md">Deployment</a>
</p>

<p align="center">
  <img alt="Python" src="https://img.shields.io/badge/Python-3.11+-3776AB?logo=python&logoColor=white">
  <img alt="FastAPI" src="https://img.shields.io/badge/FastAPI-009688?logo=fastapi&logoColor=white">
  <img alt="MongoDB" src="https://img.shields.io/badge/MongoDB_Atlas-47A248?logo=mongodb&logoColor=white">
  <img alt="JavaScript" src="https://img.shields.io/badge/Vanilla_JS-F7DF1E?logo=javascript&logoColor=black">
  <img alt="Tauri" src="https://img.shields.io/badge/Tauri_2-Rust-24C8DB?logo=tauri&logoColor=white">
  <img alt="Tests" src="https://img.shields.io/badge/tests-1%2C459-0a5c36">
  <img alt="Render" src="https://img.shields.io/badge/API-Render-46E3B7?logo=render&logoColor=white">
  <img alt="Vercel" src="https://img.shields.io/badge/Web-Vercel-000?logo=vercel&logoColor=white">
</p>

<p align="center">
  <a href="media/demo.mp4"><img src="media/signup.gif" width="900" alt="Signing up and opening a demo workspace in Arc"></a>
  <br><sub>Sign up and land in a full demo workspace in seconds. Click the GIF for the 85-second narrated tour.</sub>
</p>

---

## What Arc is

Most sprint tools ask a team to _estimate_ capacity. Arc **measures** it. Leave,
public holidays, each person's working hours and their recorded skills feed a
planner. The planner proposes owners and estimates that never put anyone past
what they can actually do. Day to day, a private work journal captures what
happened. Arc then writes standups, retrospectives and performance reviews from
that evidence, not from memory.

It ships as a **web app**, a **REST API** with 214 routes, and **native desktop apps** for macOS
and Windows. All three are live in production.

> Designed, built, tested and deployed end to end by **Dhiran Reddy**.
> This repository is the full source: API, web app, desktop shell, tests and CI.

---

## Product tour

### Plan a sprint against real availability

<img src="media/plan.gif" width="900" alt="Planning a sprint in Arc">

The planner reads each person's hours after leave, their skills and the team's
historical hours-per-point. It ranks the backlog, proposes owners with the
evidence for each choice, and refuses to overbook anyone. A what-if simulator
shows what happens if someone is away or the work grows. Nothing is saved
until a lead accepts it.

### Run the sprint on a live board

<img src="media/board.gif" width="900" alt="Dragging a story to Done on the sprint board">

Drag work between columns with WIP limits. Changes save instantly, include undo, and appear live on
every teammate's screen. Stories that are running long flag themselves.

### Forecast with Monte Carlo, not gut feel

<img src="media/analytics.gif" width="900" alt="Burndown chart and Monte Carlo forecast">

The burndown carries a Monte Carlo cone, built from 2,000 replays of the team's own
past days, plus a delivery forecast and a release-readiness review that lists its evidence.

### Learn from every closed sprint

<img src="media/history.gif" width="900" alt="Sprint history with velocity">

Velocity, delivery accuracy and retrospectives across closed sprints, with a
ledger for each sprint showing what was committed and what was delivered.

### Standups that write themselves

<img src="media/standup.gif" width="900" alt="Generated daily standup">

The daily standup is assembled from board movement, pull requests and work
journals. It can be previewed and posted to Slack.

### Capacity and workload for every person

<img src="media/team.gif" width="900" alt="Members and capacity planning">

Utilisation, burnout risk and allocation density per person, so a lead can see
overload before it happens.

### Leave and holidays feed the plan

<img src="media/calendar.gif" width="900" alt="Team calendar and leave">

Leave and public holidays come off the plan automatically. The calendar
subscribes to iCal, Google and Apple calendars.

### Backlog, epics and forecast completion

<img src="media/backlog.gif" width="900" alt="Backlog and epics">

Epics with progress and timelines, CSV import from Jira and Trello, AI drafting
from notes, and a forecast date for when the backlog will be done.

### ⌘K everywhere, and a full dark theme

<img src="media/tour.gif" width="900" alt="Command palette and dark theme">

A keyboard-first command palette reaches every view and action. The design
system has full light and dark themes and is accessibility-tested with axe.

---

## AI that is checked, not trusted

Arc can use Anthropic Claude, NVIDIA-hosted models or a local MLX model. The
same rule applies everywhere: **facts are computed, the model only writes,
what it writes is checked, and without a model the facts still arrive.**

- **Ask Arc** answers questions using only data the asker is allowed to see. It
  can propose a change, such as reassigning a story. The proposal becomes a button
  only if every story, person and number in it is real, and a person must
  confirm it before anything is written.
- **AI Sprint Commander** turns verified sprint signals into a daily, ordered
  queue of decisions for the lead.
- **Predictive risk radar** links the Monte Carlo finish chance to the
  specific stories driving the risk.
- A project can switch to **rules only**: from then on nothing is sent to a model.

---

## Download the desktop app

| Platform                          | Download                                                                                                 | Notes                                                                                                    |
| --------------------------------- | -------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| **macOS** (Apple silicon + Intel) | [Arc-macOS.dmg](https://github.com/DhiranReddy/arc-workspace/releases/latest/download/Arc-macOS.dmg)     | Not notarized: the first launch is blocked. Open **System Settings → Privacy & Security → Open Anyway**. |
| **Windows** 10/11                 | [Arc-Windows.exe](https://github.com/DhiranReddy/arc-workspace/releases/latest/download/Arc-Windows.exe) | SmartScreen: **More info** → **Run anyway**. The app is not code-signed.                                 |

The desktop app is a Tauri 2 (Rust) shell around the same production workspace,
locked to a single verified origin. If macOS still refuses to open it, run
`xattr -dr com.apple.quarantine /Applications/Arc.app` once. Sign in with email and password. Google and
GitHub sign-in work in the [web app](https://arc.dhiranreddy.cyou).

---

## Tech stack

| Layer       | Technology                                                                                                                                         |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| **API**     | Python 3.11, FastAPI, Pydantic v2, Uvicorn                                                                                                         |
| **Data**    | MongoDB Atlas (replica set, multi-document transactions); a PostgreSQL adapter exists too                                                          |
| **Web**     | Framework-free ES modules, no build step for the app itself; a Node script prepares the Vercel deploy                                              |
| **Desktop** | Tauri 2 (Rust), unsigned builds from GitHub Actions for macOS universal and Windows x64                                                            |
| **AI**      | Anthropic Claude, NVIDIA-hosted OpenAI-compatible models, or local MLX; streaming responses                                                        |
| **Auth**    | Signed session tokens, Google and GitHub OAuth, TOTP two-step sign-in with hashed recovery codes                                                   |
| **Email**   | Resend HTTP API, or SMTP, through a durable outbox                                                                                                 |
| **Ops**     | Docker on Render, Vercel for the web app, Sentry with privacy scrubbing, JSON logs                                                                 |
| **Quality** | 882 pytest, 521 Vitest and 56 Playwright end-to-end tests; axe accessibility checks; ruff and Prettier; pip-audit, npm audit and cargo-audit in CI |

## By the numbers

|                  |                                                                         |
| ---------------- | ----------------------------------------------------------------------- |
| API routes       | **214**                                                                 |
| Application code | **~37k lines** (Python, JavaScript, Rust)                               |
| Test code        | **~41k lines**, 1,459 tests                                             |
| Deployed on      | Render (API) · Vercel (web) · MongoDB Atlas · GitHub Releases (desktop) |

---

## Read more

- [**Architecture**](docs/architecture.md): how the pieces fit together, and why
- [**Engineering**](docs/engineering.md): testing, security, privacy and reliability decisions
- [**Deployment**](docs/deployment.md): production topology, preflight checks and CI/CD
- [**Development**](docs/development.md): running Arc locally, configuration, the API and module map

<p align="center"><sub>© Dhiran Reddy. All rights reserved. Shared for portfolio review.</sub></p>
