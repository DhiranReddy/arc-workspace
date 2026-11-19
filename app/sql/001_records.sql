-- A durable JSONB bridge for the existing typed entities, not a RAM snapshot.
-- Incremental normalized domain tables can follow without changing the API.
CREATE TABLE IF NOT EXISTS arc_schema_versions (
    version integer PRIMARY KEY,
    applied_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS arc_records (
    collection text NOT NULL,
    id text NOT NULL,
    data jsonb NOT NULL CHECK (jsonb_typeof(data) = 'object'),
    PRIMARY KEY (collection, id)
);
CREATE INDEX IF NOT EXISTS arc_records_data ON arc_records USING gin(data jsonb_path_ops);
CREATE INDEX IF NOT EXISTS arc_records_project ON arc_records(collection, (data ->> 'project_id'));
CREATE UNIQUE INDEX IF NOT EXISTS arc_users_email ON arc_records(lower(data ->> 'email')) WHERE collection = 'users';
CREATE UNIQUE INDEX IF NOT EXISTS arc_projects_key ON arc_records((data ->> 'owner_id'), (data ->> 'key')) WHERE collection = 'projects';
INSERT INTO arc_schema_versions(version) VALUES (1) ON CONFLICT DO NOTHING;
