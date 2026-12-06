CREATE TABLE workspace_invitation_security_events (
  workspace_id uuid NOT NULL,
  invitation_id uuid NOT NULL,
  event_id uuid NOT NULL DEFAULT gen_random_uuid(),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (workspace_id,invitation_id),
  UNIQUE (workspace_id,event_id),
  FOREIGN KEY (workspace_id,invitation_id) REFERENCES workspace_invitations
);
CREATE INDEX workspace_invitation_security_events_recent
  ON workspace_invitation_security_events(workspace_id,occurred_at DESC);
ALTER TABLE workspace_invitation_security_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_invitation_security_events FORCE ROW LEVEL SECURITY;
CREATE POLICY read_workspace_invitation_security_events ON workspace_invitation_security_events
  FOR SELECT TO CURRENT_USER USING (true);
CREATE POLICY append_workspace_invitation_security_events ON workspace_invitation_security_events
  FOR INSERT TO CURRENT_USER WITH CHECK (true);

CREATE OR REPLACE FUNCTION accept_workspace_invitation(secret_digest text, provider text, principal text, recipient text, display_name text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE target uuid; invite record; account uuid; joined uuid;
BEGIN
  SELECT i.workspace_id INTO target FROM public.workspace_invitations i WHERE i.token_digest=secret_digest;
  IF NOT FOUND THEN RETURN NULL; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(target::text,5321));
  SELECT i.id,i.issuer_id,i.recipient_email INTO invite FROM public.workspace_invitations i WHERE i.token_digest=secret_digest
    AND i.workspace_id=target AND i.expires_at>clock_timestamp()
    AND i.accepted_at IS NULL AND i.cancelled_at IS NULL FOR UPDATE;
  IF NOT FOUND OR NOT public.invitation_issuer_active(target,invite.issuer_id) THEN RETURN NULL; END IF;
  IF invite.recipient_email IS DISTINCT FROM recipient THEN
    IF recipient IS NOT NULL AND length(recipient) BETWEEN 3 AND 254 THEN
      INSERT INTO public.workspace_invitation_security_events(workspace_id,invitation_id)
      VALUES(target,invite.id) ON CONFLICT (workspace_id,invitation_id) DO NOTHING;
    END IF;
    RETURN NULL;
  END IF;
  INSERT INTO public.identities(issuer,subject,name) VALUES(provider,principal,display_name)
    ON CONFLICT (issuer,subject) DO NOTHING;
  SELECT i.id INTO account FROM public.identities i WHERE i.issuer=provider AND i.subject=principal AND i.enabled FOR SHARE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  INSERT INTO public.memberships(workspace_id,user_id) VALUES(target,account)
    ON CONFLICT (workspace_id,user_id) DO NOTHING RETURNING user_id INTO joined;
  IF joined IS NULL THEN RETURN NULL; END IF;
  UPDATE public.workspace_invitations SET accepted_at=now(),accepted_by=account WHERE workspace_id=target AND id=invite.id;
  RETURN account;
END $$;

CREATE OR REPLACE VIEW workspace_settings_audit_entries AS
  SELECT e.workspace_id, 'module'::text AS source, e.module AS entry_key, e.revision,
    e.occurred_at, e.actor_id, NULL::uuid AS member_id,
    jsonb_build_object('module',e.module,'enabled',e.enabled) AS change
  FROM workspace_module_changes e
  UNION ALL
  SELECT e.workspace_id, 'calendar_publisher',
    encode(sha256(uuid_send(e.workspace_id)||uuid_send(e.member_id)),'hex'), e.revision,
    e.occurred_at, e.actor_id, e.member_id, jsonb_build_object('enabled',e.enabled)
  FROM workspace_calendar_publisher_events e
  UNION ALL
  SELECT e.workspace_id, 'storage_quota', '-', e.revision, e.occurred_at, e.actor_id, NULL::uuid,
    jsonb_build_object('previousQuotaBytes',e.previous_quota_bytes::text,'quotaBytes',e.quota_bytes::text)
  FROM workspace_storage_quota_events e
  UNION ALL
  SELECT e.workspace_id, 'timezone', '-', e.revision, e.occurred_at, e.actor_id, NULL::uuid,
    jsonb_build_object('previousTimezone',e.previous_timezone,'timezone',e.timezone)
  FROM workspace_timezone_changes e
  UNION ALL
  SELECT e.workspace_id, 'team',
    encode(sha256(uuid_send(e.workspace_id)||uuid_send(e.team_id)),'hex'), e.revision,
    e.occurred_at, e.actor_id, NULL::uuid,
    jsonb_build_object(
      'teamName',e.name,'previousTeamName',previous.name,'created',e.revision=1,
      'memberCount',cardinality(e.members),'previousMemberCount',cardinality(previous.members),
      'addedMemberCount',CASE WHEN previous.revision IS NOT NULL THEN (
        SELECT count(*) FROM unnest(e.members) AS member(user_id)
        WHERE member.user_id<>ALL(previous.members)) END,
      'removedMemberCount',CASE WHEN previous.revision IS NOT NULL THEN (
        SELECT count(*) FROM unnest(previous.members) AS member(user_id)
        WHERE member.user_id<>ALL(e.members)) END
    ) || CASE WHEN e.department_change IS NULL THEN '{}'::jsonb
      ELSE jsonb_build_object('departmentChange',e.department_change) END
  FROM workspace_team_events e
  LEFT JOIN workspace_team_events previous ON previous.workspace_id=e.workspace_id
    AND previous.team_id=e.team_id AND previous.revision=e.revision-1
  UNION ALL
  SELECT e.workspace_id, 'invitation_security',
    encode(sha256(uuid_send(e.workspace_id)||uuid_send(e.event_id)),'hex'), 1,
    e.occurred_at, NULL::uuid, NULL::uuid, jsonb_build_object('reason','verified_recipient_mismatch')
  FROM workspace_invitation_security_events e;

CREATE OR REPLACE FUNCTION read_workspace_settings_audit(
  target uuid, session_digest text, source_filter text,
  cursor_source text, cursor_key text, cursor_revision integer
) RETURNS TABLE(source text, entry_key text, revision integer, occurred_at timestamptz,
  actor_name text, target_name text, change jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE cursor_time timestamptz;
BEGIN
  IF public.can_read_workspace_settings_audit(target) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Workspace settings audit access denied';
  END IF;
  IF NOT EXISTS (
    SELECT FROM public.sessions s JOIN public.identities i ON i.id=s.user_id
    WHERE s.digest=session_digest AND s.user_id=public.app_user_id() AND i.enabled
      AND s.expires_at>statement_timestamp() AND s.last_active_at>statement_timestamp()-interval '30 minutes'
      AND s.membership_mfa
      AND s.authenticated_at BETWEEN statement_timestamp()-interval '10 minutes' AND statement_timestamp()
  ) THEN
    RAISE EXCEPTION USING ERRCODE='PT428', MESSAGE='Recent multifactor authentication required';
  END IF;
  IF source_filter IS NOT NULL AND source_filter NOT IN ('module','calendar_publisher','storage_quota','timezone','team','invitation_security') THEN
    RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid audit source';
  END IF;
  IF cursor_source IS NOT NULL OR cursor_key IS NOT NULL OR cursor_revision IS NOT NULL THEN
    SELECT e.occurred_at INTO cursor_time FROM public.workspace_settings_audit_entries e
    WHERE e.workspace_id=target AND e.source=cursor_source AND e.entry_key=cursor_key
      AND e.revision=cursor_revision AND (source_filter IS NULL OR e.source=source_filter);
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid audit cursor';
    END IF;
  END IF;
  RETURN QUERY
    SELECT e.source,e.entry_key,e.revision,e.occurred_at,a.name,m.name,e.change
    FROM (
      SELECT p.* FROM public.workspace_settings_audit_entries p
      WHERE p.workspace_id=target AND (source_filter IS NULL OR p.source=source_filter)
        AND (cursor_time IS NULL OR (p.occurred_at,p.source,p.entry_key,p.revision)
          < (cursor_time,cursor_source,cursor_key,cursor_revision))
      ORDER BY p.occurred_at DESC,p.source DESC,p.entry_key DESC,p.revision DESC LIMIT 51
    ) e
    LEFT JOIN public.identities a ON a.id=e.actor_id
    LEFT JOIN public.identities m ON m.id=e.member_id
    ORDER BY e.occurred_at DESC,e.source DESC,e.entry_key DESC,e.revision DESC;
END $$;
