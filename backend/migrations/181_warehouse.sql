-- Warehouse: articles, places, an append-only ledger of movements, loans,
-- reservations, orders and counts. Balances follow the ledger and nobody writes them.
ALTER TABLE workspace_modules DROP CONSTRAINT workspace_modules_module_check,
  ADD CHECK (module IN ('calendar','chat','finance','meetings','notes','projects','storage','tasks','warehouse'));
ALTER TABLE workspace_module_delegations DROP CONSTRAINT workspace_module_delegations_module_check,
  ADD CHECK (module IN ('calendar','chat','finance','meetings','notes','projects','storage','tasks','warehouse'));
ALTER TABLE workspace_module_changes DROP CONSTRAINT workspace_module_changes_module_check,
  ADD CHECK (module IN ('calendar','chat','finance','meetings','notes','projects','storage','tasks','warehouse'));
ALTER TABLE workspace_custom_roles DROP CONSTRAINT workspace_custom_roles_capabilities_check,
  ADD CHECK (
    cardinality(capabilities) BETWEEN 1 AND 10 AND array_position(capabilities,NULL) IS NULL
    AND capabilities <@ ARRAY['membership.audit','modules.calendar','modules.chat','modules.finance','modules.meetings',
      'modules.notes','modules.projects','modules.storage','modules.tasks','modules.warehouse']::text[]
  );
ALTER TABLE platform_workspace_default_events DROP CONSTRAINT platform_workspace_default_events_modules_check,
  ADD CHECK (modules <@ ARRAY['calendar','finance','notes','projects','storage','tasks','warehouse']::text[]);

CREATE OR REPLACE FUNCTION change_workspace_module(target uuid, session_digest text, feature text,
  next_enabled boolean, expected_revision integer)
RETURNS TABLE(module text,enabled boolean,revision integer,can_enable boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.app_user_id();
        previous public.workspace_module_changes%ROWTYPE;
        current_revision integer;
        current_enabled boolean;
        available boolean;
BEGIN
  IF feature IS NULL OR feature NOT IN ('calendar','chat','finance','meetings','notes','projects','storage','tasks','warehouse') OR next_enabled IS NULL
     OR expected_revision IS NULL OR expected_revision<0 THEN
    RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid workspace module change';
  END IF;
  IF public.permitted_workspace(target) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Workspace module administration denied';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(target::text,5321));
  PERFORM 1 FROM public.workspace_module_delegations d
    WHERE d.workspace_id=target AND d.user_id=actor AND d.module=feature
      AND (d.expires_at IS NULL OR d.expires_at>clock_timestamp()) FOR SHARE;
  IF NOT FOUND AND ('modules.'||feature) NOT IN (SELECT public.active_workspace_custom_capabilities(target)) THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Workspace module administration denied';
  END IF;
  PERFORM public.require_workspace_module_mfa(session_digest);

  SELECT EXISTS (SELECT FROM public.workspace_modules m
    WHERE m.workspace_id=target AND m.module=feature) INTO current_enabled;
  SELECT * INTO previous FROM public.workspace_module_changes h
    WHERE h.workspace_id=target AND h.module=feature ORDER BY h.revision DESC LIMIT 1;
  current_revision := coalesce(previous.revision,0);
  available := public.workspace_module_can_enable(target,feature);
  IF current_enabled=next_enabled AND (expected_revision=current_revision OR (
    current_revision-expected_revision=1 AND previous.actor_id=actor AND previous.enabled=next_enabled
  )) THEN
    RETURN QUERY SELECT feature,current_enabled,current_revision,available;
    RETURN;
  END IF;
  IF expected_revision<>current_revision OR current_revision=2147483647 THEN
    RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Workspace module revision changed';
  END IF;
  IF next_enabled AND NOT available THEN
    RAISE EXCEPTION USING ERRCODE='PT422', MESSAGE='Workspace module dependency unavailable';
  END IF;
  IF next_enabled THEN
    INSERT INTO public.workspace_modules(workspace_id,module) VALUES(target,feature);
  ELSE
    DELETE FROM public.workspace_modules m WHERE m.workspace_id=target AND m.module=feature;
  END IF;
  INSERT INTO public.workspace_module_changes(workspace_id,module,revision,actor_id,enabled)
    VALUES(target,feature,current_revision+1,actor,next_enabled);
  RETURN QUERY SELECT feature,next_enabled,current_revision+1,available;
END $$;

CREATE OR REPLACE FUNCTION save_workspace_custom_role(target uuid,session_digest text,role uuid,expected integer,
  label text,rights text[],enabled boolean) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE current_revision integer;
BEGIN
  PERFORM public.check_scoped_role_command(target,session_digest);
  IF label IS NULL OR length(btrim(label)) NOT BETWEEN 1 AND 80 OR enabled IS NULL
    OR rights IS NULL OR cardinality(rights) NOT BETWEEN 1 AND 10
    OR cardinality(rights)<>(SELECT count(DISTINCT value) FROM unnest(rights) value)
    OR NOT rights <@ ARRAY['membership.audit','modules.calendar','modules.chat','modules.finance','modules.meetings',
        'modules.notes','modules.projects','modules.storage','modules.tasks','modules.warehouse']::text[] THEN
    RAISE EXCEPTION USING ERRCODE='PT400',MESSAGE='Invalid custom role';
  END IF;
  SELECT r.revision INTO current_revision FROM public.workspace_custom_roles r WHERE (r.workspace_id,r.id)=(target,role);
  PERFORM public.check_scoped_role_revision(expected,coalesce(current_revision,0));
  INSERT INTO public.workspace_custom_roles VALUES(target,role,btrim(label),rights,enabled,expected+1)
    ON CONFLICT(workspace_id,id) DO UPDATE SET name=excluded.name,capabilities=excluded.capabilities,
      active=excluded.active,revision=excluded.revision;
  IF NOT enabled THEN
    UPDATE public.workspace_custom_role_grants g SET expires_at=NULL,revision=g.revision+1
    WHERE (g.workspace_id,g.role_id)=(target,role) AND g.expires_at IS NOT NULL;
  END IF;
  INSERT INTO public.workspace_scoped_role_events(workspace_id,actor_id,command,subject_id,revision,state)
    VALUES(target,public.app_user_id(),'custom_role',role,expected+1,jsonb_build_object('active',enabled,'capabilities',rights));
  RETURN expected+1;
END $$;

CREATE OR REPLACE FUNCTION change_platform_workspace_defaults(
  session_digest text,expected_revision integer,next_modules text[],next_quota bigint,next_retention integer,request_key uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.app_user_id();
        current_revision integer;
        normalized_modules text[];
        snapshot public.platform_workspace_default_events%ROWTYPE;
BEGIN
  IF NOT public.platform_owner_can_manage(session_digest) THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Workspace defaults change denied';
  END IF;
  IF request_key IS NULL OR expected_revision IS NULL OR expected_revision<0 OR next_modules IS NULL
    OR NOT next_modules <@ ARRAY['calendar','finance','notes','projects','storage','tasks','warehouse']::text[]
    OR array_position(next_modules,NULL) IS NOT NULL
    OR (next_quota IS NULL)<>(next_retention IS NULL)
    OR next_quota<=0 OR next_retention NOT BETWEEN 0 AND 36500 THEN
    RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid workspace defaults';
  END IF;
  SELECT coalesce(array_agg(module ORDER BY module COLLATE "C"),ARRAY[]::text[])
    INTO normalized_modules FROM (SELECT DISTINCT module FROM unnest(next_modules) AS input(module)) input;
  IF cardinality(next_modules)<>cardinality(normalized_modules) THEN
    RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Duplicate workspace module defaults';
  END IF;
  IF ('storage'=ANY(next_modules) AND next_quota IS NULL)
    OR (next_modules && ARRAY['calendar','tasks']::text[] AND NOT 'projects'=ANY(next_modules)) THEN
    RAISE EXCEPTION USING ERRCODE='PT422', MESSAGE='A default module dependency is unavailable';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('platform_workspace_defaults',4422));
  IF NOT public.platform_owner_can_manage(session_digest) THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Workspace defaults change denied';
  END IF;
  SELECT e.* INTO snapshot FROM public.platform_workspace_default_events e
  WHERE e.actor_id=actor AND e.request_id=request_key;
  IF FOUND THEN
    IF ROW(snapshot.revision-1,snapshot.modules,snapshot.quota_bytes,snapshot.retention_days)
      IS DISTINCT FROM ROW(expected_revision,normalized_modules,next_quota,next_retention) THEN
      RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Workspace defaults request key was already used';
    END IF;
    RETURN public.platform_workspace_defaults_payload(snapshot);
  END IF;

  SELECT * INTO snapshot FROM public.platform_workspace_default_events ORDER BY revision DESC LIMIT 1;
  current_revision := coalesce(snapshot.revision,0);
  IF expected_revision<>current_revision OR current_revision=2147483647 THEN
    RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Workspace defaults revision changed';
  END IF;
  IF ROW(coalesce(snapshot.modules,ARRAY[]::text[]),snapshot.quota_bytes,snapshot.retention_days)
    IS NOT DISTINCT FROM ROW(normalized_modules,next_quota,next_retention) THEN
    RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Workspace defaults already have that state';
  END IF;
  INSERT INTO public.platform_workspace_default_events(revision,actor_id,request_id,modules,quota_bytes,retention_days)
    VALUES(current_revision+1,actor,request_key,normalized_modules,next_quota,next_retention) RETURNING * INTO snapshot;
  RETURN public.platform_workspace_defaults_payload(snapshot);
END $$;

ALTER TABLE create_requests DROP CONSTRAINT create_requests_operation_check,
  ADD CHECK (operation IN ('project','task','calendar_event','note','task_link','task_comment','expense','meeting',
    'note_comment','warehouse'));

-- What each member may do. Without a row a member only reads.
CREATE TABLE stock_roles (
  workspace_id uuid NOT NULL,
  user_id uuid NOT NULL,
  level text NOT NULL CHECK (level IN ('read','move','manage')),
  revision integer NOT NULL CHECK (revision>0),
  PRIMARY KEY (workspace_id,user_id),
  FOREIGN KEY (workspace_id,user_id) REFERENCES memberships
);
CREATE TABLE stock_role_events (
  workspace_id uuid NOT NULL,
  user_id uuid NOT NULL,
  revision integer NOT NULL,
  actor_id uuid NOT NULL REFERENCES identities,
  level text NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (workspace_id,user_id,revision),
  FOREIGN KEY (workspace_id,user_id) REFERENCES memberships
);

CREATE FUNCTION stock_level(target uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT CASE WHEN public.permitted_workspace(target) AND EXISTS (
      SELECT FROM public.workspace_modules m WHERE m.workspace_id=target AND m.module='warehouse'
    ) THEN coalesce((
      SELECT r.level FROM public.stock_roles r WHERE (r.workspace_id,r.user_id)=(target,public.app_user_id())
    ),'read') END
$$;
CREATE FUNCTION stock_moves(target uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
  SELECT coalesce(public.stock_level(target) IN ('move','manage'),false)
$$;
-- The first manager comes from whoever administers the module.
CREATE FUNCTION stock_role_admin(target uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT coalesce(public.stock_level(target)='manage' OR (public.stock_level(target) IS NOT NULL
    AND 'warehouse' IN (SELECT public.manageable_workspace_modules(target))),false)
$$;

-- The register keeps the names of people who left the workspace.
CREATE FUNCTION stock_person(target uuid,person uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT public.person_summary(m.user_id) FROM public.memberships m
  WHERE (m.workspace_id,m.user_id)=(target,person) AND public.stock_level(target) IS NOT NULL
$$;

-- Who works in the warehouse hands things to colleagues, so the names of active members are theirs to see.
CREATE FUNCTION read_stock_people(target uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT coalesce(jsonb_agg(public.person_summary(i.id) ORDER BY lower(i.name),i.id),'[]')
  FROM public.memberships m JOIN public.identities i ON i.id=m.user_id AND i.enabled
  WHERE m.workspace_id=target AND m.active AND public.stock_level(target) IN ('move','manage')
$$;

-- Writers of one workspace take turns on this row. Its numbers tell readers
-- whether what they keep in memory is still current.
CREATE TABLE stock_state (
  workspace_id uuid PRIMARY KEY REFERENCES workspaces,
  revision bigint NOT NULL DEFAULT 1,
  catalogue_revision bigint NOT NULL DEFAULT 1
);
CREATE FUNCTION start_stock_change(target uuid,catalogue boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF NOT public.stock_moves(target) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Warehouse change denied';
  END IF;
  INSERT INTO public.stock_state(workspace_id) VALUES(target)
  ON CONFLICT(workspace_id) DO UPDATE SET revision=stock_state.revision+1,
    catalogue_revision=stock_state.catalogue_revision+catalogue::int;
END $$;

CREATE TABLE stock_places (
  workspace_id uuid NOT NULL REFERENCES workspaces,
  id uuid NOT NULL,
  code text NOT NULL CHECK (code ~ '^[A-Z0-9]{1,12}(-[0-9]{2}(-[0-9]{1,2})?)?$'),
  shelf text NOT NULL GENERATED ALWAYS AS (split_part(code,'-',1)) STORED,
  PRIMARY KEY (workspace_id,id),
  UNIQUE (workspace_id,code)
);

CREATE TABLE stock_items (
  workspace_id uuid NOT NULL REFERENCES workspaces,
  id uuid NOT NULL,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 160),
  code text NOT NULL CHECK (code ~ '^[A-Z0-9][A-Z0-9._/-]{0,39}$'),
  barcode text CHECK (barcode ~ '^[0-9]{8,14}$'),
  shape text NOT NULL CHECK (shape ~ '^[a-z][a-z0-9-]{0,23}$'),
  project_id uuid,
  category text NOT NULL DEFAULT '' CHECK (length(category)<=80),
  brand text NOT NULL DEFAULT '' CHECK (length(brand)<=80),
  unit text NOT NULL DEFAULT 'pezzi' CHECK (length(btrim(unit)) BETWEEN 1 AND 20),
  note text NOT NULL DEFAULT '' CHECK (length(note)<=1000),
  aliases text NOT NULL DEFAULT '' CHECK (length(aliases)<=300),
  place_id uuid,
  -- Without a number of its own the warehouse works the minimum out from use.
  min_quantity numeric(14,3) CHECK (min_quantity>=0),
  archived_at timestamptz,
  version integer NOT NULL DEFAULT 1 CHECK (version>0),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (workspace_id,id),
  UNIQUE (workspace_id,code),
  UNIQUE (workspace_id,barcode),
  FOREIGN KEY (workspace_id,project_id) REFERENCES projects,
  FOREIGN KEY (workspace_id,place_id) REFERENCES stock_places,
  FOREIGN KEY (workspace_id,created_by) REFERENCES memberships
);

CREATE TABLE stock_offers (
  workspace_id uuid NOT NULL,
  id uuid NOT NULL,
  item_id uuid NOT NULL,
  supplier text NOT NULL CHECK (length(btrim(supplier)) BETWEEN 1 AND 120),
  unit_cost numeric(12,4) CHECK (unit_cost>=0),
  lead_days integer NOT NULL CHECK (lead_days BETWEEN 0 AND 365),
  lot_quantity numeric(14,3) CHECK (lot_quantity>0),
  preferred boolean NOT NULL DEFAULT false,
  PRIMARY KEY (workspace_id,id),
  UNIQUE (workspace_id,item_id,supplier),
  FOREIGN KEY (workspace_id,item_id) REFERENCES stock_items
);
CREATE UNIQUE INDEX stock_offer_preferred ON stock_offers(workspace_id,item_id) WHERE preferred;

CREATE TABLE stock_orders (
  workspace_id uuid NOT NULL REFERENCES workspaces,
  id uuid NOT NULL,
  number integer NOT NULL CHECK (number>0),
  supplier text NOT NULL CHECK (length(btrim(supplier)) BETWEEN 1 AND 120),
  expected_on date,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  closed_at timestamptz,
  PRIMARY KEY (workspace_id,id),
  UNIQUE (workspace_id,number),
  FOREIGN KEY (workspace_id,created_by) REFERENCES memberships
);
CREATE TABLE stock_order_lines (
  workspace_id uuid NOT NULL,
  order_id uuid NOT NULL,
  item_id uuid NOT NULL,
  quantity numeric(14,3) NOT NULL CHECK (quantity>0),
  received numeric(14,3) NOT NULL DEFAULT 0 CHECK (received>=0),
  unit_cost numeric(12,4) CHECK (unit_cost>=0),
  PRIMARY KEY (workspace_id,order_id,item_id),
  FOREIGN KEY (workspace_id,order_id) REFERENCES stock_orders,
  FOREIGN KEY (workspace_id,item_id) REFERENCES stock_items
);
CREATE INDEX stock_order_lines_item ON stock_order_lines(workspace_id,item_id);

CREATE TABLE stock_counts (
  workspace_id uuid NOT NULL REFERENCES workspaces,
  id uuid NOT NULL,
  shelf text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','review','applied','cancelled')),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  closed_by uuid,
  closed_at timestamptz,
  PRIMARY KEY (workspace_id,id),
  FOREIGN KEY (workspace_id,created_by) REFERENCES memberships,
  FOREIGN KEY (workspace_id,closed_by) REFERENCES memberships
);
CREATE UNIQUE INDEX stock_count_running ON stock_counts(workspace_id,shelf) WHERE status IN ('open','review');
CREATE TABLE stock_count_lines (
  workspace_id uuid NOT NULL,
  count_id uuid NOT NULL,
  item_id uuid NOT NULL,
  place_id uuid NOT NULL,
  -- The balance when the line was counted, so the warehouse never stops for a count.
  expected numeric(14,3) NOT NULL,
  counted numeric(14,3) NOT NULL CHECK (counted>=0),
  counted_by uuid NOT NULL,
  counted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (workspace_id,count_id,item_id,place_id),
  FOREIGN KEY (workspace_id,count_id) REFERENCES stock_counts,
  FOREIGN KEY (workspace_id,item_id) REFERENCES stock_items,
  FOREIGN KEY (workspace_id,place_id) REFERENCES stock_places,
  FOREIGN KEY (workspace_id,counted_by) REFERENCES memberships
);

CREATE TABLE stock_movements (
  workspace_id uuid NOT NULL REFERENCES workspaces,
  id uuid NOT NULL,
  seq bigint NOT NULL GENERATED ALWAYS AS IDENTITY,
  item_id uuid NOT NULL,
  kind text NOT NULL,
  quantity numeric(14,3) NOT NULL CHECK (quantity>0),
  from_place uuid,
  to_place uuid,
  person_id uuid,
  project_id uuid,
  order_id uuid,
  count_id uuid,
  loan_id uuid,
  reverses uuid,
  reason text NOT NULL DEFAULT 'other' CHECK (reason IN ('order','back','project','person','sale','broken','import','count','other')),
  note text NOT NULL DEFAULT '' CHECK (length(note)<=500),
  due_on date,
  actor_id uuid NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (workspace_id,id),
  UNIQUE (workspace_id,reverses),
  CHECK (CASE kind
    WHEN 'in' THEN from_place IS NULL AND to_place IS NOT NULL
    WHEN 'out' THEN from_place IS NOT NULL AND to_place IS NULL
    WHEN 'move' THEN from_place<>to_place
    WHEN 'loan' THEN from_place IS NOT NULL AND to_place IS NULL AND person_id IS NOT NULL
    WHEN 'return' THEN from_place IS NULL AND to_place IS NOT NULL AND loan_id IS NOT NULL
    WHEN 'correct' THEN num_nonnulls(from_place,to_place)=1
    ELSE false END),
  CHECK (kind='return' OR loan_id IS NULL),
  CHECK (kind='loan' OR due_on IS NULL),
  FOREIGN KEY (workspace_id,item_id) REFERENCES stock_items,
  FOREIGN KEY (workspace_id,from_place) REFERENCES stock_places,
  FOREIGN KEY (workspace_id,to_place) REFERENCES stock_places,
  FOREIGN KEY (workspace_id,person_id) REFERENCES memberships,
  FOREIGN KEY (workspace_id,project_id) REFERENCES projects,
  FOREIGN KEY (workspace_id,order_id) REFERENCES stock_orders,
  FOREIGN KEY (workspace_id,count_id) REFERENCES stock_counts,
  FOREIGN KEY (workspace_id,loan_id) REFERENCES stock_movements,
  FOREIGN KEY (workspace_id,reverses) REFERENCES stock_movements,
  FOREIGN KEY (workspace_id,actor_id) REFERENCES memberships
);
CREATE INDEX stock_movements_recent ON stock_movements(workspace_id,seq DESC);
CREATE INDEX stock_movements_item ON stock_movements(workspace_id,item_id,seq DESC);
CREATE INDEX stock_movements_time ON stock_movements(workspace_id,occurred_at DESC);
CREATE INDEX stock_loans ON stock_movements(workspace_id,item_id) WHERE kind='loan';
CREATE INDEX stock_returns ON stock_movements(workspace_id,loan_id) WHERE loan_id IS NOT NULL;

CREATE TABLE stock_balances (
  workspace_id uuid NOT NULL,
  item_id uuid NOT NULL,
  place_id uuid NOT NULL,
  quantity numeric(14,3) NOT NULL CHECK (quantity>=0),
  PRIMARY KEY (workspace_id,item_id,place_id),
  FOREIGN KEY (workspace_id,item_id) REFERENCES stock_items,
  FOREIGN KEY (workspace_id,place_id) REFERENCES stock_places
);
CREATE INDEX stock_balances_place ON stock_balances(workspace_id,place_id);

CREATE TABLE stock_reservations (
  workspace_id uuid NOT NULL,
  id uuid NOT NULL,
  item_id uuid NOT NULL,
  project_id uuid NOT NULL,
  quantity numeric(14,3) NOT NULL CHECK (quantity>0),
  taken numeric(14,3) NOT NULL DEFAULT 0 CHECK (taken>=0 AND taken<=quantity),
  -- The day after this one the reservation no longer counts.
  until_on date NOT NULL,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  released_at timestamptz,
  PRIMARY KEY (workspace_id,id),
  FOREIGN KEY (workspace_id,item_id) REFERENCES stock_items,
  FOREIGN KEY (workspace_id,project_id) REFERENCES projects,
  FOREIGN KEY (workspace_id,created_by) REFERENCES memberships
);
CREATE INDEX stock_reservations_live ON stock_reservations(workspace_id,item_id) WHERE released_at IS NULL;

CREATE FUNCTION apply_stock_movement() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE original public.stock_movements%ROWTYPE;
        returned numeric;
        held numeric;
        left_to_take numeric := NEW.quantity;
        reservation public.stock_reservations%ROWTYPE;
BEGIN
  IF NEW.from_place IS NOT NULL THEN
    UPDATE public.stock_balances b SET quantity=b.quantity-NEW.quantity
      WHERE (b.workspace_id,b.item_id,b.place_id)=(NEW.workspace_id,NEW.item_id,NEW.from_place)
        AND b.quantity>=NEW.quantity;
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='PT409',MESSAGE='Not enough stock in this place'; END IF;
  END IF;
  IF NEW.to_place IS NOT NULL THEN
    INSERT INTO public.stock_balances AS b(workspace_id,item_id,place_id,quantity)
      VALUES(NEW.workspace_id,NEW.item_id,NEW.to_place,NEW.quantity)
      ON CONFLICT(workspace_id,item_id,place_id) DO UPDATE SET quantity=b.quantity+excluded.quantity;
  END IF;
  IF NEW.reverses IS NOT NULL THEN
    SELECT * INTO original FROM public.stock_movements m WHERE (m.workspace_id,m.id)=(NEW.workspace_id,NEW.reverses);
    IF original.reverses IS NOT NULL OR original.kind NOT IN ('in','out','move','correct')
      OR (original.item_id,original.quantity) IS DISTINCT FROM (NEW.item_id,NEW.quantity)
      OR original.from_place IS DISTINCT FROM NEW.to_place OR original.to_place IS DISTINCT FROM NEW.from_place
      OR original.order_id IS DISTINCT FROM NEW.order_id THEN
      RAISE EXCEPTION USING ERRCODE='PT422',MESSAGE='This movement cannot be reversed';
    END IF;
  END IF;
  IF NEW.kind='return' THEN
    SELECT * INTO original FROM public.stock_movements m WHERE (m.workspace_id,m.id)=(NEW.workspace_id,NEW.loan_id);
    SELECT sum(m.quantity) INTO returned FROM public.stock_movements m
      WHERE (m.workspace_id,m.loan_id)=(NEW.workspace_id,NEW.loan_id);
    IF original.kind<>'loan' OR original.item_id<>NEW.item_id OR returned>original.quantity THEN
      RAISE EXCEPTION USING ERRCODE='PT409',MESSAGE='More pieces than the loan';
    END IF;
  END IF;
  IF NEW.order_id IS NOT NULL THEN
    UPDATE public.stock_order_lines l SET received=l.received+CASE NEW.kind WHEN 'in' THEN NEW.quantity ELSE -NEW.quantity END
      WHERE (l.workspace_id,l.order_id,l.item_id)=(NEW.workspace_id,NEW.order_id,NEW.item_id);
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='PT422',MESSAGE='The order has no such article'; END IF;
  END IF;
  IF NEW.kind IN ('out','loan') AND NEW.reverses IS NULL THEN
    -- A project takes what was kept for it first. Nobody takes what others keep.
    FOR reservation IN SELECT * FROM public.stock_reservations r
      WHERE (r.workspace_id,r.item_id)=(NEW.workspace_id,NEW.item_id) AND r.project_id=NEW.project_id
        AND r.released_at IS NULL AND r.until_on>=current_date AND r.taken<r.quantity
      ORDER BY r.until_on,r.created_at,r.id FOR UPDATE
    LOOP
      EXIT WHEN left_to_take=0;
      UPDATE public.stock_reservations r SET taken=r.taken+least(left_to_take,reservation.quantity-reservation.taken)
        WHERE (r.workspace_id,r.id)=(reservation.workspace_id,reservation.id);
      left_to_take := left_to_take-least(left_to_take,reservation.quantity-reservation.taken);
    END LOOP;
    SELECT coalesce(sum(r.quantity-r.taken),0) INTO held FROM public.stock_reservations r
      WHERE (r.workspace_id,r.item_id)=(NEW.workspace_id,NEW.item_id)
        AND r.released_at IS NULL AND r.until_on>=current_date;
    IF held>(SELECT coalesce(sum(b.quantity),0) FROM public.stock_balances b
      WHERE (b.workspace_id,b.item_id)=(NEW.workspace_id,NEW.item_id)) THEN
      RAISE EXCEPTION USING ERRCODE='PT422',MESSAGE='The rest is reserved for a project';
    END IF;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER apply_stock_movement AFTER INSERT ON stock_movements
  FOR EACH ROW EXECUTE FUNCTION apply_stock_movement();

CREATE FUNCTION change_stock_role(target uuid,member uuid,next_level text,expected integer) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE current_revision integer;
BEGIN
  IF NOT public.stock_role_admin(target) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Warehouse role change denied';
  END IF;
  IF next_level IS NULL OR next_level NOT IN ('read','move','manage') OR expected IS NULL OR expected<0 THEN
    RAISE EXCEPTION USING ERRCODE='PT400',MESSAGE='Invalid warehouse role';
  END IF;
  IF NOT public.active_workspace_member(member,target) THEN
    RAISE EXCEPTION USING ERRCODE='PT404',MESSAGE='Active member unavailable';
  END IF;
  SELECT r.revision INTO current_revision FROM public.stock_roles r WHERE (r.workspace_id,r.user_id)=(target,member) FOR UPDATE;
  IF coalesce(current_revision,0)<>expected THEN
    RAISE EXCEPTION USING ERRCODE='PT409',MESSAGE='Warehouse role changed';
  END IF;
  INSERT INTO public.stock_roles VALUES(target,member,next_level,expected+1)
    ON CONFLICT(workspace_id,user_id) DO UPDATE SET level=excluded.level,revision=excluded.revision;
  INSERT INTO public.stock_role_events(workspace_id,user_id,revision,actor_id,level)
    VALUES(target,member,expected+1,public.app_user_id(),next_level);
  RETURN expected+1;
END $$;
CREATE FUNCTION read_stock_roles(target uuid)
RETURNS TABLE(id uuid,name text,level text,revision integer,changed_by text,changed_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF NOT public.stock_role_admin(target) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Warehouse roles denied';
  END IF;
  RETURN QUERY SELECT i.id,i.name,coalesce(r.level,'read'),coalesce(r.revision,0),a.name,e.occurred_at
    FROM public.memberships m JOIN public.identities i ON i.id=m.user_id
    LEFT JOIN public.stock_roles r ON (r.workspace_id,r.user_id)=(m.workspace_id,m.user_id)
    LEFT JOIN public.stock_role_events e ON (e.workspace_id,e.user_id,e.revision)=(r.workspace_id,r.user_id,r.revision)
    LEFT JOIN public.identities a ON a.id=e.actor_id
    WHERE m.workspace_id=target AND m.active AND i.enabled ORDER BY i.name,i.id;
END $$;

-- The owner of the functions above works on every row. The application works under the policies.
ALTER TABLE stock_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE stock_roles FORCE ROW LEVEL SECURITY;
CREATE POLICY stock_roles_functions ON stock_roles TO CURRENT_USER USING (true) WITH CHECK (true);
ALTER TABLE stock_role_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE stock_role_events FORCE ROW LEVEL SECURITY;
CREATE POLICY stock_role_events_functions ON stock_role_events TO CURRENT_USER USING (true) WITH CHECK (true);
ALTER TABLE stock_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE stock_state FORCE ROW LEVEL SECURITY;
CREATE POLICY stock_state_functions ON stock_state TO CURRENT_USER USING (true) WITH CHECK (true);
ALTER TABLE stock_places ENABLE ROW LEVEL SECURITY;
ALTER TABLE stock_places FORCE ROW LEVEL SECURITY;
CREATE POLICY stock_places_functions ON stock_places TO CURRENT_USER USING (true) WITH CHECK (true);
ALTER TABLE stock_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE stock_items FORCE ROW LEVEL SECURITY;
CREATE POLICY stock_items_functions ON stock_items TO CURRENT_USER USING (true) WITH CHECK (true);
ALTER TABLE stock_offers ENABLE ROW LEVEL SECURITY;
ALTER TABLE stock_offers FORCE ROW LEVEL SECURITY;
CREATE POLICY stock_offers_functions ON stock_offers TO CURRENT_USER USING (true) WITH CHECK (true);
ALTER TABLE stock_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE stock_orders FORCE ROW LEVEL SECURITY;
CREATE POLICY stock_orders_functions ON stock_orders TO CURRENT_USER USING (true) WITH CHECK (true);
ALTER TABLE stock_order_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE stock_order_lines FORCE ROW LEVEL SECURITY;
CREATE POLICY stock_order_lines_functions ON stock_order_lines TO CURRENT_USER USING (true) WITH CHECK (true);
ALTER TABLE stock_counts ENABLE ROW LEVEL SECURITY;
ALTER TABLE stock_counts FORCE ROW LEVEL SECURITY;
CREATE POLICY stock_counts_functions ON stock_counts TO CURRENT_USER USING (true) WITH CHECK (true);
ALTER TABLE stock_count_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE stock_count_lines FORCE ROW LEVEL SECURITY;
CREATE POLICY stock_count_lines_functions ON stock_count_lines TO CURRENT_USER USING (true) WITH CHECK (true);
ALTER TABLE stock_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE stock_movements FORCE ROW LEVEL SECURITY;
CREATE POLICY stock_movements_functions ON stock_movements TO CURRENT_USER USING (true) WITH CHECK (true);
ALTER TABLE stock_balances ENABLE ROW LEVEL SECURITY;
ALTER TABLE stock_balances FORCE ROW LEVEL SECURITY;
CREATE POLICY stock_balances_functions ON stock_balances TO CURRENT_USER USING (true) WITH CHECK (true);
ALTER TABLE stock_reservations ENABLE ROW LEVEL SECURITY;
ALTER TABLE stock_reservations FORCE ROW LEVEL SECURITY;
CREATE POLICY stock_reservations_functions ON stock_reservations TO CURRENT_USER USING (true) WITH CHECK (true);

CREATE POLICY stock_state_read ON stock_state FOR SELECT TO dashboard_runtime USING (stock_level(workspace_id) IS NOT NULL);
CREATE POLICY stock_places_read ON stock_places FOR SELECT TO dashboard_runtime USING (stock_level(workspace_id) IS NOT NULL);
CREATE POLICY stock_items_read ON stock_items FOR SELECT TO dashboard_runtime USING (stock_level(workspace_id) IS NOT NULL);
CREATE POLICY stock_offers_read ON stock_offers FOR SELECT TO dashboard_runtime USING (stock_level(workspace_id) IS NOT NULL);
CREATE POLICY stock_orders_read ON stock_orders FOR SELECT TO dashboard_runtime USING (stock_level(workspace_id) IS NOT NULL);
CREATE POLICY stock_order_lines_read ON stock_order_lines FOR SELECT TO dashboard_runtime USING (stock_level(workspace_id) IS NOT NULL);
CREATE POLICY stock_counts_read ON stock_counts FOR SELECT TO dashboard_runtime USING (stock_level(workspace_id) IS NOT NULL);
CREATE POLICY stock_count_lines_read ON stock_count_lines FOR SELECT TO dashboard_runtime USING (stock_level(workspace_id) IS NOT NULL);
CREATE POLICY stock_movements_read ON stock_movements FOR SELECT TO dashboard_runtime USING (stock_level(workspace_id) IS NOT NULL);
CREATE POLICY stock_balances_read ON stock_balances FOR SELECT TO dashboard_runtime USING (stock_level(workspace_id) IS NOT NULL);
CREATE POLICY stock_reservations_read ON stock_reservations FOR SELECT TO dashboard_runtime USING (stock_level(workspace_id) IS NOT NULL);
GRANT SELECT ON stock_state,stock_places,stock_items,stock_offers,stock_orders,stock_order_lines,stock_counts,stock_count_lines,stock_movements,stock_balances,stock_reservations TO dashboard_runtime;

-- Managers keep the catalogue and the orders. Others only move what is there.
CREATE POLICY stock_places_create ON stock_places FOR INSERT TO dashboard_runtime WITH CHECK (stock_level(workspace_id)='manage');
CREATE POLICY stock_places_delete ON stock_places FOR DELETE TO dashboard_runtime USING (stock_level(workspace_id)='manage');
CREATE POLICY stock_items_create ON stock_items FOR INSERT TO dashboard_runtime
  WITH CHECK (stock_level(workspace_id)='manage' AND created_by=app_user_id());
CREATE POLICY stock_items_change ON stock_items FOR UPDATE TO dashboard_runtime USING (stock_level(workspace_id)='manage');
CREATE POLICY stock_offers_change ON stock_offers TO dashboard_runtime
  USING (stock_level(workspace_id)='manage') WITH CHECK (stock_level(workspace_id)='manage');
CREATE POLICY stock_orders_create ON stock_orders FOR INSERT TO dashboard_runtime
  WITH CHECK (stock_level(workspace_id)='manage' AND created_by=app_user_id());
-- An arrival closes the order, and whoever moves the goods records it.
CREATE POLICY stock_orders_close ON stock_orders FOR UPDATE TO dashboard_runtime USING (stock_moves(workspace_id));
CREATE POLICY stock_order_lines_create ON stock_order_lines FOR INSERT TO dashboard_runtime
  WITH CHECK (stock_level(workspace_id)='manage');
CREATE POLICY stock_movements_create ON stock_movements FOR INSERT TO dashboard_runtime WITH CHECK (
  actor_id=app_user_id() AND CASE kind WHEN 'correct' THEN stock_level(workspace_id)='manage' ELSE stock_moves(workspace_id) END
);
CREATE POLICY stock_reservations_create ON stock_reservations FOR INSERT TO dashboard_runtime
  WITH CHECK (stock_moves(workspace_id) AND created_by=app_user_id() AND taken=0 AND released_at IS NULL);
CREATE POLICY stock_reservations_release ON stock_reservations FOR UPDATE TO dashboard_runtime USING (stock_moves(workspace_id));
CREATE POLICY stock_counts_create ON stock_counts FOR INSERT TO dashboard_runtime
  WITH CHECK (stock_moves(workspace_id) AND created_by=app_user_id() AND status='open');
CREATE POLICY stock_counts_change ON stock_counts FOR UPDATE TO dashboard_runtime USING (stock_moves(workspace_id));
CREATE POLICY stock_count_lines_write ON stock_count_lines TO dashboard_runtime
  USING (stock_moves(workspace_id)) WITH CHECK (stock_moves(workspace_id) AND counted_by=app_user_id());

GRANT INSERT,DELETE ON stock_places TO dashboard_runtime;
GRANT INSERT ON stock_items,stock_orders,stock_order_lines,stock_movements,stock_reservations,stock_counts TO dashboard_runtime;
GRANT INSERT,UPDATE,DELETE ON stock_offers,stock_count_lines TO dashboard_runtime;
GRANT UPDATE(name,code,barcode,shape,project_id,category,brand,unit,note,aliases,place_id,min_quantity,archived_at,version)
  ON stock_items TO dashboard_runtime;
GRANT UPDATE(closed_at) ON stock_orders TO dashboard_runtime;
GRANT UPDATE(released_at) ON stock_reservations TO dashboard_runtime;
GRANT UPDATE(status,closed_by,closed_at) ON stock_counts TO dashboard_runtime;

CREATE POLICY warehouse_requests ON create_requests AS RESTRICTIVE TO dashboard_runtime
  USING (operation<>'warehouse' OR stock_moves(workspace_id))
  WITH CHECK (operation<>'warehouse' OR stock_moves(workspace_id));

REVOKE ALL ON FUNCTION stock_level(uuid),stock_moves(uuid),stock_role_admin(uuid),stock_person(uuid,uuid),read_stock_people(uuid),start_stock_change(uuid,boolean),
  apply_stock_movement(),change_stock_role(uuid,uuid,text,integer),read_stock_roles(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION stock_level(uuid),stock_moves(uuid),stock_role_admin(uuid),stock_person(uuid,uuid),read_stock_people(uuid),start_stock_change(uuid,boolean),
  change_stock_role(uuid,uuid,text,integer),read_stock_roles(uuid) TO dashboard_runtime;
