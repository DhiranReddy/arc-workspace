-- Metadata only: successful row changes commit or roll back with domain data.
-- No historical backfill: before deployment, the existing selected-action log
-- is the only evidence available. Runtime credentials receive SELECT only.
CREATE TABLE IF NOT EXISTS public.arc_audit_log (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    at timestamptz NOT NULL DEFAULT clock_timestamp(),
    actor_id text,
    subject_id text,
    organization_id text,
    project_id text,
    collection text NOT NULL,
    target_id text,
    operation text NOT NULL CHECK (operation IN ('created', 'updated', 'deleted')),
    visibility text NOT NULL CHECK (visibility IN ('organization', 'personal')),
    changed_fields text[] NOT NULL DEFAULT '{}',
    request_id text
);
CREATE INDEX IF NOT EXISTS arc_audit_org_time ON public.arc_audit_log(organization_id, at DESC, id DESC) WHERE visibility = 'organization';
CREATE INDEX IF NOT EXISTS arc_audit_actor_time ON public.arc_audit_log(actor_id, at DESC, id DESC);
CREATE INDEX IF NOT EXISTS arc_audit_subject_time ON public.arc_audit_log(subject_id, at DESC, id DESC);
CREATE INDEX IF NOT EXISTS arc_records_user ON public.arc_records(collection, (data ->> 'user_id'));
CREATE INDEX IF NOT EXISTS arc_records_member ON public.arc_records(collection, (data ->> 'member_id'));
CREATE INDEX IF NOT EXISTS arc_records_sprint ON public.arc_records(collection, (data ->> 'sprint_id'));
CREATE INDEX IF NOT EXISTS arc_records_organization ON public.arc_records(collection, (data ->> 'organization_id'));

CREATE OR REPLACE FUNCTION public.arc_capture_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    document jsonb;
    previous jsonb := '{}'::jsonb;
    following jsonb := '{}'::jsonb;
    bucket text;
    target text;
    actor text := nullif(current_setting('arc.actor_id', true), '');
    correlation text := nullif(current_setting('arc.request_id', true), '');
    subject text;
    project text;
    organization text;
    audience text := 'personal';
    fields text[];
    verb text;
BEGIN
    IF TG_OP = 'DELETE' THEN
        document := OLD.data; previous := OLD.data; bucket := OLD.collection;
        target := OLD.id; verb := 'deleted';
    ELSE
        document := NEW.data; following := NEW.data; bucket := NEW.collection;
        target := NEW.id; verb := CASE WHEN TG_OP = 'INSERT' THEN 'created' ELSE 'updated' END;
        IF TG_OP = 'UPDATE' THEN
            previous := OLD.data;
            IF previous = following THEN RETURN NULL; END IF;
        END IF;
    END IF;
    -- Tokens, deduplication claims and redundant derived feeds are not history.
    IF bucket = ANY(ARRAY['sent', 'counters', 'operations', 'timer_settlements', 'activities', 'audit_events']) THEN
        RETURN NULL;
    END IF;
    project := document ->> 'project_id';
    IF bucket = 'projects' THEN project := target; END IF;
    IF project IS NULL AND document ->> 'sprint_id' IS NOT NULL THEN
        SELECT data ->> 'project_id' INTO project FROM public.arc_records
        WHERE collection = 'sprints' AND id = document ->> 'sprint_id';
    END IF;
    organization := document ->> 'organization_id';
    IF bucket = 'organizations' THEN organization := target; END IF;
    IF organization IS NULL AND project IS NOT NULL THEN
        SELECT data ->> 'organization_id' INTO organization FROM public.arc_records
        WHERE collection = 'projects' AND id = project;
    END IF;
    IF bucket = ANY(ARRAY['organizations', 'projects', 'sprints', 'issues', 'epics', 'comments', 'attachments', 'holidays', 'work_logs', 'integrations', 'invitations', 'organization_announcements', 'organization_events', 'triage']) THEN
        audience := 'organization';
    END IF;
    subject := coalesce(document ->> 'user_id', document ->> 'member_id');
    IF bucket = ANY(ARRAY['users', 'members', 'timers']) THEN subject := target; END IF;
    -- A draft's existence is also private. Its employee must not discover an
    -- unpublished manager edit via activity metadata.
    IF bucket = 'saved_reviews' THEN subject := NULL; END IF;
    SELECT coalesce(array_agg(key ORDER BY key), '{}'::text[]) INTO fields
    FROM (SELECT jsonb_object_keys(previous || following) AS key) keys
    WHERE previous -> key IS DISTINCT FROM following -> key
      AND key = ANY(ARRAY['name', 'email', 'title', 'skills', 'avatar', 'password_hash', 'token_version', 'email_verified', 'totp_secret', 'email_notifications', 'digest', 'member_ids', 'lead_ids', 'manager_ids', 'admin_ids', 'owner_id', 'reporting_lines', 'access_policy', 'status', 'column', 'assignee_id', 'member_id', 'sprint_id', 'points', 'hours', 'version', 'feedback_version', 'published_at', 'starts_at', 'ends_at', 'start', 'end', 'day', 'closed_at', 'cancelled_at', 'responses', 'invited_ids', 'timezone', 'workday_start', 'quiet_start', 'quiet_end', 'reminders', 'theme', 'synced_at', 'window_end', 'read', 'sent_at', 'attempts', 'shared', 'capacity_hours_per_day']);
    -- Deleting an account purges private history and pseudonymizes shared
    -- history through this owner-controlled lifecycle path, not an API that
    -- permits arbitrary edits to audit evidence.
    IF bucket = 'users' AND TG_OP = 'DELETE' THEN
        DELETE FROM public.arc_audit_log WHERE visibility = 'personal' AND (actor_id = target OR subject_id = target);
        UPDATE public.arc_audit_log SET actor_id = NULL WHERE actor_id = target;
        UPDATE public.arc_audit_log SET subject_id = NULL WHERE subject_id = target;
        UPDATE public.arc_audit_log SET target_id = NULL WHERE collection IN ('users', 'members', 'timers') AND target_id = target;
        actor := NULL; subject := NULL; target := NULL;
    END IF;
    INSERT INTO public.arc_audit_log(actor_id, subject_id, organization_id, project_id, collection, target_id, operation, visibility, changed_fields, request_id)
    VALUES(actor, subject, organization, project, bucket, target, verb, audience, fields, correlation);
    RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.arc_capture_change() FROM PUBLIC;
CREATE OR REPLACE TRIGGER arc_records_audit AFTER INSERT OR UPDATE OR DELETE ON public.arc_records
FOR EACH ROW EXECUTE FUNCTION public.arc_capture_change();
REVOKE ALL ON public.arc_audit_log FROM PUBLIC;
INSERT INTO public.arc_schema_versions(version) VALUES (2) ON CONFLICT DO NOTHING;
