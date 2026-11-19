-- Example only. Apply deliberately as the migration owner; not on app startup.
-- Create arc_runtime separately with a randomly generated SCRAM password.
-- Connect to the intended database first. Never use postgres as the app user
-- in production. Keep backups and migration credentials separate.
GRANT CONNECT ON DATABASE arc TO arc_runtime;
GRANT USAGE ON SCHEMA public TO arc_runtime;
GRANT SELECT ON TABLE arc_schema_versions TO arc_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE arc_records TO arc_runtime;
GRANT SELECT ON TABLE arc_audit_log TO arc_runtime;
-- Do not grant INSERT, UPDATE, DELETE, TRUNCATE or trigger ownership on history.
-- The schema-owner trigger writes audit rows inside the domain transaction.
-- Run migrations as the owner, then set DATABASE_AUTO_MIGRATE=false and use
-- arc_runtime in DATABASE_URL. This grants no CREATE, ownership or superuser.
