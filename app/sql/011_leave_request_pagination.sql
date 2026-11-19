-- Leave request feeds are scoped to project and an explicitly authorized member set.
CREATE INDEX IF NOT EXISTS arc_records_leave_request_page
    ON public.arc_records (
        (data ->> 'project_id'),
        (data ->> 'member_id'),
        (data ->> 'created_at') DESC,
        (data ->> 'id') DESC
    )
    WHERE collection = 'leave_requests';

INSERT INTO public.arc_schema_versions(version) VALUES (11) ON CONFLICT DO NOTHING;
