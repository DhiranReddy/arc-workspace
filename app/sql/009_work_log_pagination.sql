-- Support stable, bounded project work-log history on the optional adapter.
CREATE INDEX IF NOT EXISTS arc_records_work_log_page
    ON public.arc_records (
        (data ->> 'sprint_id'),
        (data ->> 'logged_at') DESC,
        (data ->> 'id') DESC
    )
    WHERE collection = 'work_logs';

INSERT INTO public.arc_schema_versions(version) VALUES (9) ON CONFLICT DO NOTHING;
