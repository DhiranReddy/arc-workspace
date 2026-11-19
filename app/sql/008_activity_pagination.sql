-- Support the bounded, stable project activity feed on the optional adapter.
CREATE INDEX IF NOT EXISTS arc_records_activity_page
    ON public.arc_records (
        (data ->> 'project_id'),
        (data ->> 'at') DESC,
        (data ->> 'id') DESC
    )
    WHERE collection = 'activities';

INSERT INTO public.arc_schema_versions(version) VALUES (8) ON CONFLICT DO NOTHING;
