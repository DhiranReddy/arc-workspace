-- Project/member recognition feeds are visibility-filtered and ordered by date.
CREATE INDEX IF NOT EXISTS arc_records_recognition_page
    ON public.arc_records (
        (data ->> 'project_id'),
        (data ->> 'created_at') DESC,
        (data ->> 'id') DESC
    )
    WHERE collection = 'recognitions';

INSERT INTO public.arc_schema_versions(version) VALUES (10) ON CONFLICT DO NOTHING;
