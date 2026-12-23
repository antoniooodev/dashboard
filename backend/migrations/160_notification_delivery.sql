-- A deployment enables each external channel only after workspace qualification.
CREATE TABLE workspace_notification_channels (
  workspace_id uuid PRIMARY KEY REFERENCES workspaces ON DELETE CASCADE,
  email boolean NOT NULL DEFAULT false,
  push boolean NOT NULL DEFAULT false
);

CREATE TABLE notification_verified_addresses (
  user_id uuid PRIMARY KEY REFERENCES identities ON DELETE CASCADE,
  address text NOT NULL CHECK (length(address) BETWEEN 3 AND 254)
);

CREATE TABLE notification_delivery_preferences (
  workspace_id uuid NOT NULL,
  user_id uuid NOT NULL,
  email_mode text NOT NULL DEFAULT 'off' CHECK(email_mode IN ('off','instant','digest')),
  email_since timestamptz NOT NULL DEFAULT clock_timestamp(),
  quiet_start smallint CHECK(quiet_start BETWEEN 0 AND 1439),
  quiet_end smallint CHECK(quiet_end BETWEEN 0 AND 1439),
  digest_at smallint NOT NULL DEFAULT 480 CHECK(digest_at BETWEEN 0 AND 1439),
  next_check timestamptz NOT NULL DEFAULT now(),
  failures smallint NOT NULL DEFAULT 0 CHECK(failures BETWEEN 0 AND 10),
  PRIMARY KEY(workspace_id,user_id),
  FOREIGN KEY(workspace_id,user_id) REFERENCES memberships ON DELETE CASCADE,
  CHECK ((quiet_start IS NULL AND quiet_end IS NULL) OR
    (quiet_start IS NOT NULL AND quiet_end IS NOT NULL AND quiet_start<>quiet_end))
);

-- Session deletion also removes the browser destination, including on logout or revocation.
CREATE TABLE notification_push_subscriptions (
  workspace_id uuid NOT NULL,
  user_id uuid NOT NULL,
  session_digest text NOT NULL REFERENCES sessions(digest) ON DELETE CASCADE,
  subscription jsonb NOT NULL,
  subscribed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(workspace_id,user_id,session_digest),
  FOREIGN KEY(workspace_id,user_id) REFERENCES notification_delivery_preferences ON DELETE CASCADE
);

CREATE TABLE notification_delivery_receipts (
  workspace_id uuid NOT NULL,
  user_id uuid NOT NULL,
  channel text NOT NULL,
  notice text NOT NULL,
  sent_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(workspace_id,user_id,channel,notice),
  FOREIGN KEY(workspace_id,user_id) REFERENCES notification_delivery_preferences ON DELETE CASCADE
);

ALTER TABLE workspace_notification_channels ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_notification_channels FORCE ROW LEVEL SECURITY;
CREATE POLICY provision_notification_channels ON workspace_notification_channels TO CURRENT_USER USING(true);
CREATE POLICY read_notification_channels ON workspace_notification_channels FOR SELECT TO dashboard_runtime
  USING(permitted_workspace(workspace_id));
GRANT SELECT ON workspace_notification_channels TO dashboard_runtime;

ALTER TABLE notification_verified_addresses ENABLE ROW LEVEL SECURITY;
ALTER TABLE notification_verified_addresses FORCE ROW LEVEL SECURITY;
CREATE POLICY own_notification_address ON notification_verified_addresses
  USING(user_id=app_user_id());
CREATE POLICY maintain_notification_address ON notification_verified_addresses TO CURRENT_USER USING(true);
GRANT SELECT,INSERT,UPDATE,DELETE ON notification_verified_addresses TO dashboard_runtime;

ALTER TABLE notification_delivery_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE notification_delivery_preferences FORCE ROW LEVEL SECURITY;
CREATE POLICY own_notification_delivery ON notification_delivery_preferences
  USING(user_id=app_user_id() AND permitted_workspace(workspace_id));
CREATE POLICY schedule_notification_delivery ON notification_delivery_preferences TO CURRENT_USER USING(true);
GRANT SELECT,INSERT,UPDATE ON notification_delivery_preferences TO dashboard_runtime;

ALTER TABLE notification_push_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE notification_push_subscriptions FORCE ROW LEVEL SECURITY;
CREATE POLICY own_notification_push ON notification_push_subscriptions
  USING(user_id=app_user_id() AND permitted_workspace(workspace_id))
  WITH CHECK(user_id=app_user_id() AND permitted_workspace(workspace_id)
    AND EXISTS(SELECT FROM sessions s WHERE s.digest=session_digest AND s.user_id=app_user_id()));
CREATE POLICY maintain_notification_push ON notification_push_subscriptions TO CURRENT_USER USING(true);
GRANT SELECT,INSERT,UPDATE,DELETE ON notification_push_subscriptions TO dashboard_runtime;

ALTER TABLE notification_delivery_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE notification_delivery_receipts FORCE ROW LEVEL SECURITY;
CREATE POLICY own_notification_receipts ON notification_delivery_receipts
  USING(user_id=app_user_id() AND permitted_workspace(workspace_id));
GRANT SELECT,INSERT,DELETE ON notification_delivery_receipts TO dashboard_runtime;

CREATE INDEX notification_delivery_due ON notification_delivery_preferences(next_check,workspace_id,user_id);

CREATE FUNCTION due_notification_recipients(email_enabled boolean,push_enabled boolean)
RETURNS TABLE(workspace_id uuid,user_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT p.workspace_id,p.user_id FROM public.notification_delivery_preferences p
  JOIN public.workspace_notification_channels c ON c.workspace_id=p.workspace_id
  JOIN public.memberships m ON (m.workspace_id,m.user_id)=(p.workspace_id,p.user_id)
  JOIN public.workspaces w ON w.id=p.workspace_id
  JOIN public.identities i ON i.id=p.user_id
  WHERE m.active AND w.active AND i.enabled AND p.next_check<=now() AND (
    (email_enabled AND c.email AND p.email_mode<>'off' AND EXISTS (
      SELECT FROM public.notification_verified_addresses a WHERE a.user_id=p.user_id))
    OR (push_enabled AND c.push AND EXISTS (
      SELECT FROM public.notification_push_subscriptions b JOIN public.sessions s ON s.digest=b.session_digest
      WHERE (b.workspace_id,b.user_id)=(p.workspace_id,p.user_id) AND s.expires_at>now()))
  )
  ORDER BY p.next_check,p.workspace_id,p.user_id LIMIT 20
$$;
REVOKE ALL ON FUNCTION due_notification_recipients(boolean,boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION due_notification_recipients(boolean,boolean) TO dashboard_runtime;

-- A new membership must opt in again. Account suspension removes devices and the verified destination.
CREATE FUNCTION revoke_workspace_notification_delivery() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  DELETE FROM public.notification_delivery_preferences WHERE (workspace_id,user_id)=(NEW.workspace_id,NEW.user_id);
  RETURN NEW;
END $$;
CREATE TRIGGER revoke_workspace_notification_delivery AFTER UPDATE OF active ON memberships
  FOR EACH ROW WHEN (OLD.active AND NOT NEW.active) EXECUTE FUNCTION revoke_workspace_notification_delivery();

CREATE FUNCTION clear_disabled_notification_address() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  DELETE FROM public.notification_verified_addresses WHERE user_id=NEW.id;
  RETURN NEW;
END $$;
CREATE TRIGGER clear_disabled_notification_address AFTER UPDATE OF enabled ON identities
  FOR EACH ROW WHEN (OLD.enabled AND NOT NEW.enabled) EXECUTE FUNCTION clear_disabled_notification_address();
REVOKE ALL ON FUNCTION revoke_workspace_notification_delivery(),clear_disabled_notification_address() FROM PUBLIC;

-- Both consumers use the same live reviewer and ownership rules.
CREATE FUNCTION finance_notices_for_actor(target uuid,actor uuid)
RETURNS TABLE(id uuid,claim_id uuid,kind text,occurred_at timestamptz,is_read boolean)
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF EXISTS (
    SELECT FROM public.profile_preferences p WHERE p.user_id=actor AND NOT p.finance_notices
  ) THEN RETURN; END IF;
  RETURN QUERY
  SELECT e.notice_id,c.draft_id,'expense_' || e.status,e.occurred_at,r.notice_id IS NOT NULL
  FROM public.finance_expense_claims c
  JOIN public.finance_expense_events e ON e.workspace_id=c.workspace_id AND e.draft_id=c.draft_id
  LEFT JOIN public.finance_notice_reads r ON r.workspace_id=e.workspace_id AND r.notice_id=e.notice_id AND r.user_id=actor
  WHERE c.workspace_id=target AND e.actor_id<>actor AND (
    (c.owner_id=actor AND e.status IN ('approved','rejected','reimbursed'))
    OR (
      c.approver_id=actor AND e.status IN ('submitted','cancelled')
      AND (e.status<>'submitted' OR e.approval_advanced=(c.initial_approver_id IS NOT NULL AND c.approver_id<>c.initial_approver_id))
      AND EXISTS(SELECT FROM public.finance_workflow_policies p WHERE p.workspace_id=target)
      AND EXISTS(SELECT FROM public.live_finance_approvers(target) a WHERE a.id=actor)
    )
  );
END $$;

CREATE OR REPLACE FUNCTION visible_finance_notices(target uuid,session_digest text)
RETURNS TABLE(id uuid,claim_id uuid,kind text,occurred_at timestamptz,is_read boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid;
BEGIN
  IF NOT public.finance_enabled(target) THEN RETURN; END IF;
  actor := public.require_finance_claim_scope(target,session_digest);
  RETURN QUERY SELECT * FROM public.finance_notices_for_actor(target,actor);
END $$;

CREATE FUNCTION visible_finance_delivery_notices(target uuid)
RETURNS TABLE(id uuid,occurred_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.app_user_id();
BEGIN
  IF public.permitted_workspace(target) IS NOT TRUE OR NOT public.finance_enabled(target)
    OR NOT EXISTS (
      SELECT FROM public.notification_delivery_preferences p
      JOIN public.workspace_notification_channels c ON c.workspace_id=p.workspace_id
      WHERE p.workspace_id=target AND p.user_id=actor AND (
        (c.email AND p.email_mode<>'off' AND EXISTS (
          SELECT FROM public.notification_verified_addresses a WHERE a.user_id=actor))
        OR (c.push AND EXISTS (
          SELECT FROM public.notification_push_subscriptions b JOIN public.sessions s ON s.digest=b.session_digest
          WHERE b.workspace_id=target AND b.user_id=actor AND s.expires_at>now()))
      )
    ) THEN RETURN; END IF;
  RETURN QUERY SELECT n.id,n.occurred_at FROM public.finance_notices_for_actor(target,actor) n
    WHERE NOT n.is_read;
END $$;
REVOKE ALL ON FUNCTION finance_notices_for_actor(uuid,uuid),visible_finance_delivery_notices(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION visible_finance_delivery_notices(uuid) TO dashboard_runtime;

CREATE FUNCTION lock_notification_channels(target uuid)
RETURNS TABLE(email boolean,push boolean)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT c.email,c.push FROM public.workspace_notification_channels c
  WHERE c.workspace_id=target AND public.permitted_workspace(target) FOR SHARE OF c
$$;
REVOKE ALL ON FUNCTION lock_notification_channels(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lock_notification_channels(uuid) TO dashboard_runtime;

CREATE FUNCTION lock_notification_push_session(target uuid,token_digest text)
RETURNS boolean LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT EXISTS(
    SELECT FROM public.sessions s
    JOIN public.notification_push_subscriptions b ON b.session_digest=s.digest AND b.user_id=s.user_id
    WHERE b.workspace_id=target AND s.digest=token_digest AND s.user_id=public.app_user_id()
      AND s.expires_at>clock_timestamp() AND public.permitted_workspace(target)
    FOR SHARE OF s
  )
$$;
REVOKE ALL ON FUNCTION lock_notification_push_session(uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lock_notification_push_session(uuid,text) TO dashboard_runtime;
