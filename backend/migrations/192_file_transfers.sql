-- Files that one person sends to another. The copies wait in a folder that
-- nobody can open. Accepting hands them to the recipient, who gains no access
-- to the place they came from.
ALTER TABLE storage_folders ADD COLUMN in_transit boolean NOT NULL DEFAULT false,
  ADD CHECK (NOT in_transit OR (scope='personal' AND parent_id IS NULL AND NOT desk AND trashed_at IS NULL));
ALTER POLICY visible_folders ON storage_folders
  USING (trashed_at IS NULL AND NOT in_transit AND storage_folder_is_visible(workspace_id,owner_id,scope,project_id));

CREATE OR REPLACE FUNCTION can_access_folder(w uuid,folder uuid,edit boolean) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
  SELECT EXISTS (
    SELECT FROM public.storage_folders f WHERE (f.workspace_id,f.id)=(w,folder) AND f.trashed_at IS NULL AND NOT f.in_transit
      AND public.storage_folder_is_visible(f.workspace_id,f.owner_id,f.scope,f.project_id)
      AND (NOT edit OR f.owner_id=public.app_user_id() OR f.access_mode='edit')
  )
$$;

-- Archives hold several files, so they may be larger than one of them.
ALTER TABLE note_attachments DROP CONSTRAINT note_attachments_check6,
  ADD CONSTRAINT attachment_size CHECK (size_bytes BETWEEN 1 AND CASE WHEN folder_id IS NULL THEN 2097152
    WHEN filename ~* '\.zip$' THEN 26214400 ELSE 10485760 END);
-- The size of one file has its own limits. This function looks at the space only.
CREATE OR REPLACE FUNCTION attachment_capacity(target uuid, additional integer) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT additional BETWEEN 1 AND 104857600 AND public.permitted_workspace(target) AND EXISTS (
    SELECT FROM public.workspace_storage_policies p WHERE p.workspace_id=target
      AND public.attachment_bytes_used(target)+additional<=p.quota_bytes
  )
$$;

CREATE TABLE file_transfers (
  workspace_id uuid NOT NULL,
  id uuid NOT NULL,
  sender_id uuid NOT NULL,
  recipient_id uuid NOT NULL CHECK (recipient_id<>sender_id),
  message text NOT NULL DEFAULT '' CHECK (char_length(message)<=500),
  -- Names and sizes, so that both people know what was sent.
  items jsonb NOT NULL CHECK (jsonb_typeof(items)='array' AND jsonb_array_length(items) BETWEEN 1 AND 50),
  folder_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'preparing' CHECK (status IN ('preparing','sent','accepted','declined','withdrawn')),
  prepared_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  sent_at timestamptz,
  answered_at timestamptz,
  answer_notice uuid NOT NULL DEFAULT gen_random_uuid(),
  recipient_read_at timestamptz,
  sender_read_at timestamptz,
  PRIMARY KEY (workspace_id,id),
  FOREIGN KEY (workspace_id,sender_id) REFERENCES memberships,
  FOREIGN KEY (workspace_id,recipient_id) REFERENCES memberships,
  FOREIGN KEY (workspace_id,folder_id) REFERENCES storage_folders,
  CHECK ((sent_at IS NULL)=(status='preparing')),
  CHECK ((answered_at IS NULL)=(status IN ('preparing','sent')))
);
CREATE INDEX received_transfers ON file_transfers(workspace_id,recipient_id,sent_at DESC);
CREATE INDEX sent_transfers ON file_transfers(workspace_id,sender_id,sent_at DESC);
ALTER TABLE file_transfers ENABLE ROW LEVEL SECURITY;
ALTER TABLE file_transfers FORCE ROW LEVEL SECURITY;
CREATE POLICY own_transfers ON file_transfers FOR SELECT TO dashboard_runtime
  USING (permitted_workspace(workspace_id) AND storage_enabled(workspace_id) AND (sender_id=app_user_id()
    OR (recipient_id=app_user_id() AND status NOT IN ('preparing','withdrawn'))));
CREATE POLICY control_transfers ON file_transfers TO CURRENT_USER USING (true);
GRANT SELECT ON file_transfers TO dashboard_runtime;

CREATE FUNCTION transfer_scope(w uuid) RETURNS uuid
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,public AS $$
BEGIN
  IF public.permitted_workspace(w) IS NOT TRUE OR public.storage_enabled(w) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='File transfers unavailable';
  END IF;
  RETURN public.app_user_id();
END $$;

CREATE FUNCTION can_receive_transfer(w uuid,actor uuid,person uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
  SELECT person<>actor AND EXISTS (
    SELECT FROM public.memberships m JOIN public.identities i ON i.id=m.user_id
    WHERE (m.workspace_id,m.user_id)=(w,person) AND m.active AND i.enabled
  ) AND NOT public.chat_contact_is_blocked(w,actor,person)
$$;

CREATE FUNCTION transfer_recipients(w uuid,search text) RETURNS SETOF jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT public.person_summary(i.id) FROM public.transfer_scope(w) actor
  JOIN public.memberships m ON m.workspace_id=w JOIN public.identities i ON i.id=m.user_id
  WHERE public.can_receive_transfer(w,actor,i.id) AND position(lower(search) IN lower(i.name))>0
  ORDER BY i.name,i.id LIMIT 40
$$;

-- Reserves the space and the names of the copies. A failed upload leaves
-- unfinished files, which the storage worker removes.
CREATE FUNCTION prepare_file_transfer(w uuid,transfer uuid,recipient uuid,note text,parts jsonb,class text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.transfer_scope(w);
        package uuid := gen_random_uuid();
        existing public.file_transfers%ROWTYPE;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(w::text,6842));
  SELECT * INTO existing FROM public.file_transfers t WHERE (t.workspace_id,t.id)=(w,transfer);
  IF FOUND THEN
    IF existing.sender_id<>actor OR existing.recipient_id<>recipient OR existing.status='preparing' THEN
      RAISE EXCEPTION USING ERRCODE='PT409',MESSAGE='Transfer request conflicts';
    END IF;
    RETURN NULL;
  END IF;
  IF public.can_receive_transfer(w,actor,recipient) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='PT404',MESSAGE='Recipient unavailable';
  END IF;
  IF public.attachment_capacity(w,(SELECT sum((p->>'size')::bigint)::integer FROM jsonb_array_elements(parts) p)) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='PT413',MESSAGE='Workspace quota reached';
  END IF;
  INSERT INTO public.storage_folders(workspace_id,id,owner_id,name,scope,access_mode,revision,classification,in_transit)
    VALUES (w,package,actor,'Transfer','personal','read',1,class,true);
  INSERT INTO public.note_attachments(workspace_id,folder_id,owner_id,id,filename,size_bytes,digest,object_id)
    SELECT w,package,actor,(p->>'id')::uuid,p->>'name',(p->>'size')::integer,p->>'digest',(p->>'object')::uuid
    FROM jsonb_array_elements(parts) p;
  INSERT INTO public.file_transfers(workspace_id,id,sender_id,recipient_id,message,items,folder_id)
    SELECT w,transfer,actor,recipient,note,
      jsonb_agg(jsonb_build_object('name',p->>'name','size',(p->>'size')::integer) ORDER BY position),package
    FROM jsonb_array_elements(parts) WITH ORDINALITY AS part(p,position);
  RETURN package;
END $$;

CREATE FUNCTION send_file_transfer(w uuid,transfer uuid,words jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.transfer_scope(w);
        package uuid;
BEGIN
  UPDATE public.file_transfers t SET status='sent',sent_at=clock_timestamp()
    WHERE (t.workspace_id,t.id,t.sender_id,t.status)=(w,transfer,actor,'preparing')
      AND public.can_receive_transfer(w,actor,t.recipient_id)
    RETURNING t.folder_id INTO package;
  IF package IS NULL THEN RAISE EXCEPTION USING ERRCODE='PT409',MESSAGE='Transfer unavailable'; END IF;
  UPDATE public.note_attachments a SET ready=true,search_document=to_tsvector('simple',words->>a.id::text)
    WHERE (a.workspace_id,a.folder_id)=(w,package);
END $$;

-- One file lands on the desk of the recipient. Several arrive in a folder.
CREATE FUNCTION accept_file_transfer(w uuid,transfer uuid,folder_name text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.transfer_scope(w);
        entry public.file_transfers%ROWTYPE;
        ground uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(w::text,6842));
  SELECT * INTO entry FROM public.file_transfers t
    WHERE (t.workspace_id,t.id,t.recipient_id)=(w,transfer,actor) FOR UPDATE;
  IF NOT FOUND OR entry.status IN ('preparing','withdrawn') THEN
    RAISE EXCEPTION USING ERRCODE='PT404',MESSAGE='Transfer unavailable';
  END IF;
  IF entry.status='declined' THEN
    RAISE EXCEPTION USING ERRCODE='PT409',MESSAGE='The transfer was declined';
  END IF;
  IF entry.status='sent' THEN
    IF jsonb_array_length(entry.items)=1 THEN
      SELECT f.id INTO ground FROM public.storage_folders f WHERE (f.workspace_id,f.owner_id)=(w,actor) AND f.desk;
      IF ground IS NULL THEN
        ground := gen_random_uuid();
        INSERT INTO public.storage_folders(workspace_id,id,owner_id,name,scope,access_mode,revision,desk)
          VALUES (w,ground,actor,'Desk','personal','read',1,true);
        INSERT INTO public.storage_folder_events(workspace_id,folder_id,revision,actor_id,scope,access_mode)
          VALUES (w,ground,1,actor,'personal','read');
      END IF;
      UPDATE public.note_attachments a SET owner_id=actor,stored_under=coalesce(a.stored_under,a.folder_id),folder_id=ground,reserved_at=clock_timestamp()
        WHERE (a.workspace_id,a.folder_id)=(w,entry.folder_id);
    ELSE
      UPDATE public.note_attachments a SET owner_id=actor,reserved_at=clock_timestamp()
        WHERE (a.workspace_id,a.folder_id)=(w,entry.folder_id);
      UPDATE public.storage_folders f SET owner_id=actor,name=folder_name,in_transit=false
        WHERE (f.workspace_id,f.id)=(w,entry.folder_id);
      INSERT INTO public.storage_folder_events(workspace_id,folder_id,revision,actor_id,scope,access_mode)
        VALUES (w,entry.folder_id,1,actor,'personal','read');
    END IF;
    UPDATE public.file_transfers t SET status='accepted',answered_at=clock_timestamp(),
      recipient_read_at=coalesce(t.recipient_read_at,clock_timestamp()),folder_id=coalesce(ground,t.folder_id)
      WHERE (t.workspace_id,t.id)=(w,transfer);
    RETURN coalesce(ground,entry.folder_id);
  END IF;
  RETURN entry.folder_id;
END $$;

-- The recipient declines, or the sender takes the files back.
CREATE FUNCTION stop_file_transfer(w uuid,transfer uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.transfer_scope(w);
        entry public.file_transfers%ROWTYPE;
        outcome text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(w::text,6842));
  SELECT * INTO entry FROM public.file_transfers t WHERE (t.workspace_id,t.id)=(w,transfer)
    AND (t.sender_id=actor OR (t.recipient_id=actor AND t.status NOT IN ('preparing','withdrawn'))) FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='PT404',MESSAGE='Transfer unavailable'; END IF;
  outcome := CASE WHEN entry.sender_id=actor THEN 'withdrawn' ELSE 'declined' END;
  IF entry.status=outcome THEN RETURN; END IF;
  IF entry.status<>'sent' THEN RAISE EXCEPTION USING ERRCODE='PT409',MESSAGE='The transfer was answered'; END IF;
  UPDATE public.note_attachments a SET trashed_at=clock_timestamp()
    WHERE (a.workspace_id,a.folder_id)=(w,entry.folder_id) AND a.ready AND a.trashed_at IS NULL;
  UPDATE public.file_transfers t SET status=outcome,answered_at=clock_timestamp(),
    recipient_read_at=coalesce(t.recipient_read_at,clock_timestamp()) WHERE (t.workspace_id,t.id)=(w,transfer);
END $$;

CREATE FUNCTION read_file_transfers(w uuid) RETURNS SETOF jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT jsonb_build_object('id',t.id,'own',t.sender_id=actor,
    'person',public.person_summary(CASE WHEN t.sender_id=actor THEN t.recipient_id ELSE t.sender_id END),
    'message',t.message,'items',t.items,'status',t.status,'sent_at',t.sent_at,'answered_at',t.answered_at)
    || CASE WHEN t.recipient_id=actor AND t.status='accepted' THEN jsonb_build_object('folder_id',t.folder_id) ELSE '{}'::jsonb END
  FROM public.transfer_scope(w) actor JOIN public.file_transfers t ON t.workspace_id=w AND t.status<>'preparing'
    AND (t.sender_id=actor OR (t.recipient_id=actor AND t.status<>'withdrawn'))
  ORDER BY t.status='sent' AND t.recipient_id=actor DESC,t.sent_at DESC,t.id LIMIT 60
$$;

CREATE FUNCTION acknowledge_transfer_notice(w uuid,notice uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.transfer_scope(w);
BEGIN
  UPDATE public.file_transfers t SET
    recipient_read_at=CASE WHEN t.recipient_id=actor THEN coalesce(t.recipient_read_at,clock_timestamp()) ELSE t.recipient_read_at END,
    sender_read_at=CASE WHEN t.sender_id=actor THEN coalesce(t.sender_read_at,clock_timestamp()) ELSE t.sender_read_at END
    WHERE t.workspace_id=w AND ((t.id=notice AND t.recipient_id=actor AND t.status NOT IN ('preparing','withdrawn'))
      OR (t.answer_notice=notice AND t.sender_id=actor AND t.status IN ('accepted','declined')));
  RETURN FOUND;
END $$;

REVOKE ALL ON FUNCTION transfer_scope(uuid),can_receive_transfer(uuid,uuid,uuid),transfer_recipients(uuid,text),
  prepare_file_transfer(uuid,uuid,uuid,text,jsonb,text),send_file_transfer(uuid,uuid,jsonb),accept_file_transfer(uuid,uuid,text),
  stop_file_transfer(uuid,uuid),read_file_transfers(uuid),acknowledge_transfer_notice(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION transfer_recipients(uuid,text),prepare_file_transfer(uuid,uuid,uuid,text,jsonb,text),
  send_file_transfer(uuid,uuid,jsonb),accept_file_transfer(uuid,uuid,text),stop_file_transfer(uuid,uuid),
  read_file_transfers(uuid),acknowledge_transfer_notice(uuid,uuid) TO dashboard_runtime;
