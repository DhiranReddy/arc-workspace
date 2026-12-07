# Arc production operations

This is the operator runbook for a production Arc workspace. It complements
the product overview in the root README; it is intentionally procedural. Never
paste secrets, database dumps, customer records, or provider responses into an
incident ticket or chat transcript.

The initial MongoDB deployment uses the [single-instance topology](TOPOLOGY.md).
Start with `python -m app.serve`, exactly one worker and one replica; do not run
overlapping canaries or enable horizontal autoscaling until the documented
shared-state prerequisites are complete.

## Ownership before launch

Assign named people—not only a team—for these responsibilities:

| Responsibility                          | Primary  | Backup   | Evidence before launch                         |
| --------------------------------------- | -------- | -------- | ---------------------------------------------- |
| Application deploy and rollback         | _assign_ | _assign_ | Both can deploy the last known-good version    |
| Database migration and restore          | _assign_ | _assign_ | Restore rehearsal completed and timed          |
| DNS, TLS and desktop releases           | _assign_ | _assign_ | Domain and signed installers verified          |
| Email, AI, OAuth and calendar providers | _assign_ | _assign_ | Synthetic checks pass without customer data    |
| Incident communication                  | _assign_ | _assign_ | Escalation channel and customer owner recorded |

Keep production, migration, backup, updater, OAuth and calendar keys separate.
Store them in the deployment platform's secret manager, not `.env` in the
repository.

## Split static frontend

The browser UI may run as a separate static Vercel project; the FastAPI
application remains one long-lived container service. Configure the Vercel
project at the repository root with `npm run build:vercel` and output directory
`frontend/dist`. Its public build variables are `ARC_API_ORIGIN` (the backend
HTTPS origin) and `ARC_SITE_ORIGIN` (the stable frontend HTTPS origin). Do not
put API keys, OAuth secrets or database credentials in frontend build settings.

On the API service, set `PUBLIC_URL` to the API origin, `FRONTEND_URL` to the
frontend origin, and `CORS_ORIGINS` only for any additional exact HTTPS sites
that need browser access. Never allow wildcard origins. Attach the frontend and
API to subdomains under the same registrable domain (for example
`app.example.com` and `api.example.com`) so browser consent cookies work
reliably. Register provider callbacks on the API host, not the Vercel host:
`/auth/oauth/<provider>/callback` and
`/auth/me/calendars/<provider>/callback`.

## Release procedure

1. Choose an immutable `APP_VERSION` (release tag or full Git SHA).
2. Review migrations under `app/sql/` and take a verified backup.
3. Run all repository CI checks from that exact commit.
4. Copy `.env.production.example` into the secret manager and replace every
   placeholder. Choose exactly one durable store.
5. Run the configuration preflight in the release environment:

   ```bash
   python -m app.deployment
   ```

6. Arc creates MongoDB indexes at startup; grant the runtime account the
   collection and index permissions listed in the topology guide. If you have
   deliberately selected the alternate PostgreSQL adapter, apply its
   migrations once with the schema-owner credential:

   ```bash
   DATABASE_AUTO_MIGRATE=true DATABASE_URL="$ARC_MIGRATION_DATABASE_URL" \
     python -c 'import os; from app.postgres_store import PostgresStore; PostgresStore(os.environ["DATABASE_URL"], migrate=True)'
   ```

   Apply `ops/runtime-grants.sql` deliberately after creating `arc_runtime`.
   Start the service with the runtime URL and `DATABASE_AUTO_MIGRATE=false`.
   The runtime user must not own tables or have schema creation rights.

7. Validate the candidate in isolated staging, then stop the previous app before
   starting its replacement in the initial single-instance topology. Confirm
   `/health/live` returns 200 and `/health`
   returns 200 with the expected database and version.
8. Run the smoke checklist below, then move normal traffic to the release.
9. Observe errors, latency, database saturation and message delivery for at
   least one normal work cycle. Record the release, operator and evidence.

Set `FORWARDED_ALLOW_IPS` to the exact IP address of each reverse proxy or load
balancer in front of Uvicorn. Never use `*`: forwarded client addresses feed
authentication and AI rate limits, so trusting every sender makes them spoofable.

Use `SCHEDULER_ENABLED=true` in the single app instance. A future multi-instance
deployment requires the shared-state work in `TOPOLOGY.md` first. Claims prevent
repeated scheduled messages. Approved-plan assignment
mail is committed to a durable, leased outbox with bounded retries. Email
delivery is still at-least-once: a process failure after a provider accepts a
message but before the sent marker commits can produce a duplicate, so mail must
be safe when repeated. For Resend, set `EMAIL_PROVIDER=resend`,
`RESEND_API_KEY`, and a sender address on a verified domain. For SMTP, set
`EMAIL_PROVIDER=smtp` and use `SMTP_SECURITY=starttls` on port 587 or `ssl` on
port 465; both modes verify the server certificate.

If the selected provider is not configured, assignment emails remain pending without consuming
attempts. List exhausted assignment deliveries without exposing message text,
then deliberately replay an item only after checking its state:

```bash
python -m ops.outbox failed --limit 100
python -m ops.outbox retry DELIVERY_UUID --confirm-at-least-once
```

The retry command resets that item's attempt budget and makes it due for the
next scheduler tick. It requires an explicit at-least-once acknowledgement
because a previous provider acceptance may have been followed by a lost response.
Use the runtime database credentials and never paste delivery IDs or database
output into public logs or support channels.

## Production smoke checklist

Use synthetic accounts and synthetic story text. Do not reuse employee or
customer data.

- Landing page loads at `/`; **Sign in** reaches `/login`; returning sessions
  reach `/app`.
- Create and verify an account through the configured email provider; request and consume one
  password-reset link.
- Create a project, invite a second synthetic account, and verify scoped roles.
- Create a sprint and stories, record member skills and leave, request an AI
  plan, review it, and approve it. Confirm a deliberate rules-only project also
  plans successfully.
- Move a story, log time, run/pause/stop a timer and reload during the flow.
- Confirm a second browser receives a realtime project change.
- Upload and download an allowed synthetic attachment and receipt; if receipt
  scanning is required, verify a scanner outage fails closed.
- Trigger one synthetic email, Slack message, GitHub webhook and Sentry webhook
  for each enabled integration.
- Connect a synthetic calendar account when calendar OAuth ships. Confirm busy
  data changes capacity and disconnect removes provider access.
- Confirm an intentional browser error reaches Sentry with a request ID and no
  body, credential, cookie or query string.
- Install the signed DMG and EXE on clean machines, connect to the production
  workspace, sign in, and verify the updater feed without installing a
  fabricated update.

Record pass/fail, timestamp, release and tester for every enabled item. A failed
core item blocks rollout; an intentionally disabled optional integration must
be labelled disabled, not passed.

## Monitoring and alerts

Use `/health/live` only to decide whether the process should restart. Use
`/health` for load-balancer readiness and uptime monitoring. Alert on:

- readiness failures for two consecutive checks;
- sustained HTTP 5xx responses or an abrupt latency increase;
- PostgreSQL/MongoDB connections, CPU, storage and replication health;
- disk use above 75% and backup age beyond 26 hours;
- Sentry errors grouped by `request_id` and `APP_VERSION`;
- scheduler exceptions and absence of expected standup/reminder activity;
- Email provider rejection or authentication failures;
- AI timeouts/fallback spikes, without recording prompts or answers;
- TLS, domain and desktop-signing certificate expiry.

Logs use `LOG_FORMAT=json`. Retention and access must match the organization's
data policy. Application logs are operational records, not a source for product
analytics or employee measurement.

## PostgreSQL backups and restoration (alternate adapter)

Prefer authenticated encryption and off-host storage. `ops.secure_backup`
creates a mode-0600 custom-format dump, authenticates it with
`ARC_BACKUP_KEY`, refuses overwrite, and never prints credentials.

```bash
mkdir -m 700 /private/arc-backups
export DATABASE_URL='postgresql://arc_backup:...@db.example/arc?sslmode=require'
export ARC_BACKUP_KEY='from-the-secret-manager'
python -m ops.secure_backup backup /private/arc-backups/arc-YYYY-MM-DD.arc --bin /path/to/postgresql/bin
```

Upload the completed file to private, versioned, separately administered
storage. Keep at least one copy outside the production account. Test restore at
least monthly and before destructive schema work:

1. Create an empty isolated database named exactly `arc_restore_test`.
2. Give the rehearsal process a URL for that database, never production.
3. Retrieve one encrypted backup and run:

   ```bash
   DATABASE_URL='postgresql://restore_user:...@isolated-host/arc_restore_test?sslmode=require' \
   ARC_BACKUP_KEY='from-the-secret-manager' \
     python -m ops.secure_backup restore-rehearsal /absolute/path/arc-YYYY-MM-DD.arc \
       --bin /path/to/postgresql/bin
   ```

4. Confirm the command succeeds, inspect synthetic/sample counts, time the
   exercise, then destroy the isolated rehearsal database through the database
   provider's approved process.

The restore helper refuses a non-empty database and any database not named
`arc_restore_test`. Key loss makes encrypted backups unrecoverable; back up the
key under a separate recovery policy.

## MongoDB backups and restoration

The supplied Compose profile makes a daily gzip archive and retains 14 days,
but its host folder is not an off-site or encrypted backup. Copy archives to
encrypted off-host storage. MongoDB must run as a replica set or Atlas cluster
for Arc transactions. Production `MONGODB_URL` must use `mongodb+srv://` or
explicitly include both `replicaSet` and `tls=true`; the Compose URL is for the
private local development network only.

Restore only into an isolated rehearsal replica set first:

```bash
docker compose exec -T mongo mongorestore --gzip --archive --drop \
  < /absolute/private/path/ai_auto_scrum-YYYY-MM-DD.archive.gz
```

Verify document counts, indexes, transaction support, login and one synthetic
planning operation. Never use `--drop` against production as a rehearsal.

## Rollback and incidents

Application rollback and data rollback are separate decisions.

1. Stop rollout or remove the unhealthy version from traffic.
2. Preserve logs, request IDs, release version and a short UTC timeline.
3. Roll application code back only when the previous version is compatible
   with the already-applied schema. Migrations are additive today; never assume
   that makes every future downgrade safe.
4. Do not restore a database merely to undo an application release. Restoration
   discards valid writes made after the backup and requires an incident-owner
   decision, an announced recovery point and a tested isolated restore.
5. Rotate a credential immediately if exposure is suspected, beginning with
   session signing, database and provider credentials affected by the event.
6. After recovery, document cause, detection, customer impact and one owned
   prevention action. Do not include private work content.

## Desktop release

Tagged releases require the Tauri updater key, Apple Developer ID signing and
notarization credentials, and a Windows code-signing certificate. The desktop
workflow validates version/tag identity, signatures, notarization, installer
count and update artifacts. Keep the release draft until the smoke checklist
has passed on clean macOS and Windows machines. See `desktop/README.md` for the
secret names and tag format.

## Launch record

For every production release retain:

- version/SHA and database schema version;
- CI and desktop workflow links;
- migration and backup identifiers;
- restore-rehearsal date and measured recovery time;
- smoke-check evidence and known disabled features;
- approver, deployer, start/end UTC timestamps and rollback version.
