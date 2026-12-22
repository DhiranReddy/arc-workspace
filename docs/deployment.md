# Deployment

| Piece | Where | How |
| --- | --- | --- |
| Web app | **Vercel**: [arc.dhiranreddy.cyou](https://arc.dhiranreddy.cyou) | Static build by [`build-vercel.mjs`](../scripts/build-vercel.mjs), which sets the API origin and security headers |
| API | **Render**, Docker web service | [`Dockerfile`](../Dockerfile) runs `python -m app.serve`, a single worker |
| Database | **MongoDB Atlas** | Replica set, TLS, transactions; indexes created at boot |
| Errors | **Sentry** | Release = deployed git commit, environment-tagged, privacy-scrubbed |
| Email | **Resend** | HTTP API, sent through a durable outbox |
| Desktop | **GitHub Actions → GitHub Releases** | [`desktop.yml`](../.github/workflows/desktop.yml): macOS universal `.dmg`, Windows `.exe` and `.msi` |

## Production preflight

The API checks its own configuration before it accepts traffic. The startup
checks require:

- a strong `AUTH_SECRET`, and one database, never two
- the exact public origins for CORS and allowed hosts
- a trusted way to identify the caller behind the proxy (`CLIENT_IP_HEADER` on Render)
- HTTPS everywhere, and desktop download links that are really `.dmg` and `.exe`
- a configured email provider and the OAuth credentials for the enabled sign-in methods

If any check fails, the service refuses to start and lists what's wrong.
Source: [`deployment.py`](../app/deployment.py).

## Topology

Exactly **one** application instance with one Uvicorn worker. The launcher
rejects `--reload` and multiple workers in production. This is deliberate for
the current scale: rate limits, live updates and the scheduler are
process-local. Persistent records and delivery claims live in MongoDB, so a
restart loses nothing durable. Scaling out would need shared rate limits and a
shared live-update channel. Both are written down as known next steps rather
than left as hidden assumptions.

## CI/CD

- **Every push:** API tests, PostgreSQL and MongoDB integration tests, portal unit tests,
  Playwright end-to-end tests, desktop release preflight, and dependency audits for
  Python, npm and Rust.
- **Render and Vercel** deploy `master` automatically.
- **Desktop builds** run on demand or from a `desktop-v*` tag. Tagged releases
  require signing credentials; manual builds produce unsigned installers.

Workflows: [`ci.yml`](../.github/workflows/ci.yml) · [`desktop.yml`](../.github/workflows/desktop.yml).
