CREATE TABLE finance_category_revisions (
  workspace_id uuid NOT NULL REFERENCES workspaces,
  revision integer NOT NULL CHECK (revision>0),
  categories text[] NOT NULL CHECK (cardinality(categories)<=40),
  actor_id uuid NOT NULL REFERENCES identities,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(workspace_id,revision)
);
ALTER TABLE finance_category_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE finance_category_revisions FORCE ROW LEVEL SECURITY;
CREATE POLICY finance_category_operations ON finance_category_revisions TO CURRENT_USER USING (true);

CREATE FUNCTION can_configure_finance_categories(target uuid) RETURNS boolean
LANGUAGE sql SET search_path=pg_catalog,public AS $$
  SELECT EXISTS (SELECT FROM public.workspace_module_delegations d
    WHERE d.workspace_id=target AND d.module='finance' AND d.user_id=public.app_user_id()
      AND (d.expires_at IS NULL OR d.expires_at>clock_timestamp()))
$$;

CREATE FUNCTION read_finance_categories(target uuid,session_digest text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE previous public.finance_category_revisions%ROWTYPE;
BEGIN
  PERFORM public.require_finance_claim_scope(target,session_digest);
  SELECT r.* INTO previous FROM public.finance_category_revisions r
    WHERE r.workspace_id=target ORDER BY r.revision DESC LIMIT 1;
  RETURN jsonb_build_object(
    'revision',coalesce(previous.revision,0),
    'categories',coalesce(previous.categories,ARRAY[]::text[]),
    'can_manage',public.can_configure_finance_categories(target)
  );
END $$;

CREATE FUNCTION change_finance_categories(target uuid,session_digest text,expected integer,submitted text[])
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.app_user_id();
        previous public.finance_category_revisions%ROWTYPE;
        canonical text[];
        current_revision integer;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(target::text,5321));
  PERFORM public.require_finance_claim_scope(target,session_digest);
  IF public.can_configure_finance_categories(target) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Finance category administration denied';
  END IF;
  PERFORM public.require_workspace_module_mfa(session_digest);
  IF expected IS NULL OR expected<0 OR expected=2147483647 OR submitted IS NULL
    OR cardinality(submitted)>40 OR EXISTS (
      SELECT FROM unnest(submitted) AS category(name)
      WHERE name IS NULL OR char_length(btrim(name)) NOT BETWEEN 1 AND 120 OR name~'[[:cntrl:]]'
    ) THEN
    RAISE EXCEPTION USING ERRCODE='PT400',MESSAGE='Invalid Finance categories';
  END IF;
  IF (SELECT count(DISTINCT btrim(name)) FROM unnest(submitted) AS category(name))<>cardinality(submitted) THEN
    RAISE EXCEPTION USING ERRCODE='PT400',MESSAGE='Duplicate Finance category';
  END IF;
  SELECT ARRAY(SELECT btrim(name) FROM unnest(submitted) AS category(name) ORDER BY btrim(name)) INTO canonical;
  SELECT r.* INTO previous FROM public.finance_category_revisions r
    WHERE r.workspace_id=target ORDER BY r.revision DESC LIMIT 1;
  current_revision := coalesce(previous.revision,0);
  IF canonical=coalesce(previous.categories,ARRAY[]::text[]) AND (
    expected=current_revision OR (current_revision-expected=1 AND previous.actor_id=actor)
  ) THEN
    RETURN jsonb_build_object('revision',current_revision,'categories',canonical,'can_manage',true);
  END IF;
  IF expected<>current_revision THEN
    RAISE EXCEPTION USING ERRCODE='PT409',MESSAGE='Finance categories changed';
  END IF;
  INSERT INTO public.finance_category_revisions(workspace_id,revision,categories,actor_id)
    VALUES(target,current_revision+1,canonical,actor);
  RETURN jsonb_build_object('revision',current_revision+1,'categories',canonical,'can_manage',true);
END $$;

CREATE FUNCTION enforce_finance_category() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE allowed text[];
BEGIN
  SELECT r.categories INTO allowed FROM public.finance_category_revisions r
    WHERE r.workspace_id=NEW.workspace_id ORDER BY r.revision DESC LIMIT 1;
  IF cardinality(allowed)>0 AND NOT (NEW.category=ANY(allowed)) THEN
    RAISE EXCEPTION USING ERRCODE='PT422',MESSAGE='Expense category unavailable under current policy';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER finance_claim_category BEFORE INSERT ON finance_expense_claims
FOR EACH ROW WHEN (app_user_id()=NEW.owner_id) EXECUTE FUNCTION enforce_finance_category();

REVOKE ALL ON FUNCTION can_configure_finance_categories(uuid),read_finance_categories(uuid,text),
  change_finance_categories(uuid,text,integer,text[]),enforce_finance_category() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION read_finance_categories(uuid,text),change_finance_categories(uuid,text,integer,text[])
  TO dashboard_runtime;
