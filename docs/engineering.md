# Engineering

## Testing

| Suite | Count | What it covers |
| --- | --- | --- |
| **pytest** | 882 | API contracts, permissions, planner and forecast maths, transactions, deployment preflight |
| **Vitest + jsdom** | 521 | Frontend state, views, drafts, offline recovery, request handling |
| **Playwright** | 56 | Real browser against the real server: sign-up, board drag-and-drop, planning, roles, recovery after a lost connection |
| **axe-core** | in e2e | Accessibility checks on key screens |

CI runs each suite as its own job: API, PostgreSQL, MongoDB, portal,
end-to-end, desktop preflight and supply chain (`pip-audit`, `npm audit`,
`cargo-audit`). Tests are in [`tests/`](../tests).

## Security

- **Startup refuses unsafe production settings.** [`deployment.py`](../app/deployment.py)
  blocks startup if production settings are weak or contradictory. Examples: a
  short auth secret, wildcard CORS, ambiguous dual databases, a plain-HTTP origin,
  or a desktop link that isn't a real `.dmg` or `.exe`.
- **Strict browser policy.** [`security_headers.py`](../app/security_headers.py)
  sends a `default-src 'self'` CSP with no inline scripts, `frame-ancestors 'none'`
  and related headers on every response.
- **Accounts:** signed session tokens with per-device revocation and "sign out
  everywhere"; Google and GitHub OAuth; [TOTP](../app/totp.py)
  two-step sign-in; recovery codes stored only as hashes.
- **Rate limiting.** [`ratelimit.py`](../app/ratelimit.py) limits
  sign-up, sign-in and model calls per caller. Behind Render's Cloudflare edge the
  caller is read from `CF-Connecting-IP`, and only when configured, so the
  header can't be spoofed elsewhere.
- **Role-scoped data.** Every read goes through project-access guards, and the AI
  assistant sees only what the asker may see.
- **Unknown fields are rejected.** Update bodies refuse unknown fields, so a
  typo returns an error instead of "200 OK, nothing changed".

## Privacy

[`observability.py`](../app/observability.py) sends errors to
Sentry with personal data stripped: no messages, request bodies, cookies,
headers, query strings or local variables. Long IDs in URLs are redacted. Logs
are JSON lines with a request ID, and never include exception text, so provider
replies and user content stay out of logs.

## Reliability

- **Transactions** for critical multi-document writes (MongoDB replica set).
- **Idempotency receipts** make retries safe; **version checks** stop lost updates.
- **Durable outbox** for email: what to send is committed with the write that
  caused it, so a crash can't lose a message. Delivery is at-least-once, with
  worker leases and stable IDs that stop ordinary duplicates.
- **Draft recovery** in the browser: comments, journals and reviews survive a
  closed tab or a dropped connection.
- **A health check that pings the database**: a server that can't reach its
  data reports 503 instead of "up".

## Real bugs found in production, and their fixes

- **The scheduler failed every minute in the container.** The slim image ships no
  IANA timezone database, so `Asia/Calcutta` failed validation. Fix: bundle
  `tzdata`, plus a regression test that runs with no system timezone database.
- **Rate limits keyed on the proxy, not the user.** Render publishes no fixed
  proxy IPs. Fix: an opt-in, validated client-IP header (`CF-Connecting-IP`), with
  the preflight accepting it in place of a proxy allow-list.
- **Unsigned desktop builds failed on both platforms.** Windows converted CSS to
  CRLF line endings and hid the design tokens from the build; macOS had no
  signature at all. Fix: normalise line endings, and sign ad hoc when there is no
  certificate.
