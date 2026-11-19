-- Audit the explicit employee leave-request switch on upgraded databases.
DO $$
DECLARE
    definition text;
    updated text;
BEGIN
    SELECT pg_get_functiondef('public.arc_capture_change()'::regprocedure) INTO definition;
    IF position('leave_requests_enabled' IN definition) = 0 THEN
        updated := replace(
            definition,
            '''timesheet_enabled'', ''expense_enabled''',
            '''timesheet_enabled'', ''expense_enabled'', ''leave_requests_enabled'''
        );
        IF updated = definition THEN
            RAISE EXCEPTION 'Arc audit function does not contain the expected policy field list';
        END IF;
        EXECUTE updated;
    END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.arc_capture_change() FROM PUBLIC;
INSERT INTO public.arc_schema_versions(version) VALUES (7) ON CONFLICT DO NOTHING;
