-- The project timeline reads messages, claims and minutes through functions
-- that repeat each module's own access rule, because their tables stay closed
-- to the runtime role. Every function returns entries older than the cursor.
CREATE FUNCTION project_message_entries(target uuid,project uuid,before_at timestamptz,before_id text,page_size integer)
RETURNS TABLE(id text,at timestamptz,actor text,thread_id uuid,seq integer,excerpt text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT 'message:' || m.id,m.sent_at,i.name,t.id,m.seq,
    CASE WHEN char_length(m.body)>160 THEN left(m.body,159) || '…' ELSE m.body END
  FROM public.chat_visible_threads(target,public.app_user_id()) t
  JOIN public.chat_messages m ON m.workspace_id=target AND m.thread_id=t.id
  JOIN public.identities i ON i.id=m.author_id
  WHERE t.project_id=project AND m.moderated_at IS NULL
    AND public.permitted_workspace(target) AND public.chat_enabled(target)
    AND (before_at IS NULL OR (m.sent_at,('message:' || m.id) COLLATE "C")<(before_at,before_id COLLATE "C"))
  ORDER BY m.sent_at DESC,('message:' || m.id) COLLATE "C" DESC LIMIT least(page_size,100)
$$;

CREATE FUNCTION project_claim_entries(
  target uuid,project uuid,session_digest text,before_at timestamptz,before_id text,page_size integer
) RETURNS TABLE(id text,at timestamptz,actor text,claim_id uuid,title text,status text,amount text,currency text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE reader uuid := public.require_finance_claim_scope(target,session_digest);
BEGIN
  RETURN QUERY
  SELECT entry.id,entry.occurred_at,entry.name,entry.draft_id,entry.description,entry.status,
    trim_scale(entry.amount)::text,entry.currency
  FROM (
    SELECT 'claim:' || c.draft_id || ':' || e.revision AS id,e.occurred_at,i.name,c.draft_id,c.description,
      -- A first approval that moves the claim to a second approver leaves it submitted.
      CASE WHEN e.approval_advanced THEN 'advanced' ELSE e.status END AS status,c.amount,c.currency
    FROM public.finance_expense_claims c
    JOIN public.finance_expense_events e ON e.workspace_id=c.workspace_id AND e.draft_id=c.draft_id
    JOIN public.identities i ON i.id=e.actor_id
    WHERE c.workspace_id=target AND c.project_id=project AND (c.owner_id=reader OR (
      c.approver_id=reader
      AND EXISTS (SELECT FROM public.live_finance_approvers(target) a WHERE a.id=reader)
      AND EXISTS (SELECT FROM public.finance_workflow_policies p WHERE p.workspace_id=target)
    ))
  ) entry
  WHERE before_at IS NULL OR (entry.occurred_at,entry.id COLLATE "C")<(before_at,before_id COLLATE "C")
  ORDER BY entry.occurred_at DESC,entry.id COLLATE "C" DESC LIMIT least(page_size,100);
END $$;

CREATE FUNCTION project_minutes_entries(target uuid,project uuid)
RETURNS TABLE(id text,at timestamptz,meeting_id uuid,title text,decided boolean,actions integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT 'minutes:' || m.id,s.saved_at,m.id,e.title,btrim(s.decisions)<>'',(
    SELECT count(*)::int FROM public.meeting_action_items a WHERE (a.workspace_id,a.meeting_id)=(m.workspace_id,m.id)
  )
  FROM public.meetings m JOIN public.calendar_events e USING (workspace_id,id)
  JOIN public.meeting_minutes s ON (s.workspace_id,s.meeting_id)=(m.workspace_id,m.id)
  JOIN public.meeting_participants p ON (p.workspace_id,p.meeting_id,p.user_id)=(m.workspace_id,m.id,public.app_user_id())
  JOIN public.calendar_invitations i ON (i.workspace_id,i.event_id,i.user_id)=(m.workspace_id,m.id,p.user_id)
  WHERE m.workspace_id=target AND e.project_id=project AND public.permitted_workspace(target)
    AND public.meeting_enabled(target) AND public.meeting_member_eligible(target,p.user_id,e.project_id)
    AND (e.organizer_id=p.user_id OR p.access='admitted') AND m.started_at IS NOT NULL AND NOT e.cancelled
$$;

REVOKE ALL ON FUNCTION project_message_entries(uuid,uuid,timestamptz,text,integer),
  project_claim_entries(uuid,uuid,text,timestamptz,text,integer),project_minutes_entries(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION project_message_entries(uuid,uuid,timestamptz,text,integer),
  project_claim_entries(uuid,uuid,text,timestamptz,text,integer),project_minutes_entries(uuid,uuid) TO dashboard_runtime;
