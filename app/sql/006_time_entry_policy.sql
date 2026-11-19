-- Add the explicit time-entry policy switch to the safe audit-field taxonomy
-- without rewriting an already-applied migration.
DO $$
DECLARE
    definition text;
    updated text;
BEGIN
    SELECT pg_get_functiondef('public.arc_capture_change()'::regprocedure) INTO definition;
    IF position('timesheet_enabled' IN definition) = 0 THEN
        updated := replace(
            definition,
            '''policy_snapshot'', ''expense_enabled''',
            '''policy_snapshot'', ''timesheet_enabled'', ''expense_enabled'''
        );
        IF updated = definition THEN
            RAISE EXCEPTION 'Arc audit function does not contain the expected policy field list';
        END IF;
        EXECUTE updated;
    END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.arc_capture_change() FROM PUBLIC;
INSERT INTO public.arc_schema_versions(version) VALUES (6) ON CONFLICT DO NOTHING;
