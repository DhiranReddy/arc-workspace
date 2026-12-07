# Initial MongoDB production topology (REL-01)

Status: MongoDB selected by the product owner; implementation baseline awaiting
staging evidence. This records the pilot architecture and does not migrate or
modify an existing database.

## Components

| Component         | Initial deployment contract                                                                                |
| ----------------- | ---------------------------------------------------------------------------------------------------------- |
| Public edge       | One HTTPS origin, certificate renewal, exact trusted proxy addresses; app port private                     |
| Application       | Exactly one running instance, one Uvicorn worker, no development reload, no horizontal autoscaling         |
| Storage           | MongoDB 8 replica set or Atlas; TLS, authenticated runtime and backup users, indexes available at app boot |
| Scheduler         | `SCHEDULER_ENABLED=true` in that single app process; no second scheduler service                           |
| Realtime          | Process-local invalidations; clients reconnect and reread authorized state                                 |
| Limits            | Process-local counters; shared by all requests in the one worker, reset on restart                         |
| External services | Configure and test the email provider, AI, scanner and OAuth/calendar services required by the enabled release scope |
| Desktop           | Connects to the same HTTPS origin; a desktop binary does not run a separate backend                        |

One worker can process multiple requests, but this architecture has no application
high availability. Restart/deploy interrupts connections and resets in-memory
rate windows. Persistent records and durable delivery claims live in MongoDB.
An external edge limit is needed if an abuse allowance must survive restarts.

Persistent records and delivery claims live in MongoDB. It must be configured as
a replica set because critical writes use transactions. The application creates
required indexes at startup, so the runtime identity needs the specific index
creation permissions documented in `ops/README.md`. A single-node replica set is
durable but not highly available; Atlas or another managed replica set needs its
own failover and restore evidence.

## Startup contract

Set `MONGODB_URL` and `MONGODB_DATABASE` through the platform's secret manager.
Keep `DATABASE_URL` empty; Arc refuses ambiguous dual-database configuration.
Supply the remaining production settings through the secret manager, then start:

```sh
python -m app.serve --host 0.0.0.0 --port 8000
```

The launcher honors `PORT` when `--port` is absent and `WEB_CONCURRENCY` when
`--workers` is absent. It rejects multiple workers or `--reload` in production.
Proxy trust comes from validated application settings, including settings loaded
from `.env`. The Docker image uses this launcher and fixes its internal port to
8000 so its healthcheck and proxy continue to address the same port.

Direct `uvicorn`/Gunicorn commands bypass the launcher and are outside this
supported production startup contract. The launcher cannot detect another
container or VM. Enforce one replica in the deployment platform. Use a
stop-before-start rollout until shared limits and realtime delivery are available;
two overlapping canaries would temporarily violate this topology too. Accept and
measure the resulting brief unavailability before a real pilot.

Production preflight still requires all currently mandatory services. REL-02 will
make optional-capability requirements explicit; this document does not claim
that web-only/rules-only configurations pass today's preflight.

## Pilot scope and provisional test envelope

Initial acceptance focuses on one organization and one non-critical project:
identity, invitations, roles, skills/history, sprint planning and human review,
board edits, timers, journals and authorized realtime refresh. People/finance,
OAuth/calendar and integration workflows need their separate acceptance before
being invited into the pilot. This is a rollout instruction, not a technical
feature flag; do not claim those endpoints are globally disabled.

Use synthetic data and target at least 10 simultaneous browser sessions, two
concurrent AI requests, and a seeded project with 1,000 stories for the first
measurement. These are proposed test targets, not demonstrated product capacity
or approved customer limits. Record achieved throughput, latency, resource use,
DB lock waits and failures. Set admission limits from the measured result before
inviting real users. OPS-05 owns the broader load/soak work.

## Evidence needed to close REL-01

- [ ] Record release SHA, exact deployment command, database version, one replica,
      one worker and scheduler configuration from staging.
- [ ] Run the real MongoDB replica-set transaction suite against the supported
      MongoDB version, then verify required index privileges (DB-03).
- [ ] Use two independent authorized accounts and browser contexts against that
      database; edit from each, confirm the other refreshes, and revoke membership
      to verify the former member cannot reread private data.
- [ ] Send concurrent requests and confirm a shared worker allowance; restart
      and record the known counter reset and any edge protection.
- [ ] Restart with an open SSE stream, saved edit and pending delivery; measure
      unavailability, reconnection, persistence and retry recovery.
- [ ] Record the provisional load measurement and agree on actual pilot admission.
- [ ] Rehearse stop-before-start deployment and application rollback. Confirm
      recovery objectives with the release owner.

Do not close REL-01 based on startup unit tests alone. The next deployment task
(DEP-01) must encode this contract, and staging acceptance must prove it.

## Prerequisites for later scaling

Shared rate limits with bounded identity retention; MongoDB-backed/shared realtime
transport with reconnect convergence; bounded pooled DB connections; measured
write contention; explicit scheduler/delivery ownership; graceful drain and an
overlap-safe rollout. Complete the related audit items before enabling replicas.
