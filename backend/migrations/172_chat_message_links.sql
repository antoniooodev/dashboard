-- Messages keep references only. Titles are resolved for each reader, so a
-- link never shows content outside the reader's current permissions.
CREATE TABLE chat_message_links (
  workspace_id uuid NOT NULL,
  thread_id uuid NOT NULL,
  message_seq integer NOT NULL,
  kind text NOT NULL CHECK (kind IN ('task','note','meeting')),
  resource_id uuid NOT NULL,
  added_by uuid NOT NULL,
  sent_with_message boolean NOT NULL,
  added_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(workspace_id,thread_id,message_seq,kind,resource_id),
  FOREIGN KEY(workspace_id,thread_id,message_seq)
    REFERENCES chat_messages(workspace_id,thread_id,seq) ON DELETE CASCADE,
  FOREIGN KEY(workspace_id,added_by) REFERENCES memberships
);
ALTER TABLE chat_message_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE chat_message_links FORCE ROW LEVEL SECURITY;
CREATE POLICY control_chat_message_links ON chat_message_links TO CURRENT_USER USING (true);

CREATE TRIGGER chat_direct_link_contact BEFORE INSERT ON chat_message_links
FOR EACH ROW EXECUTE FUNCTION enforce_direct_chat_contact();

-- The function owner can read more rows than the actor. Each branch therefore
-- states the actor's own access instead of relying on row policies.
CREATE FUNCTION chat_link_targets(w uuid,wanted uuid[],search text)
RETURNS TABLE(kind text,id uuid,title text,project_id uuid,private boolean,details jsonb)
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
  SELECT 'task',t.id,t.title,t.project_id,NOT t.shared,
    jsonb_build_object('due',t.due,'status',CASE WHEN t.completed_at IS NULL THEN t.uncompleted_status ELSE 'done' END)
  FROM public.tasks t
  WHERE t.workspace_id=w AND (wanted IS NULL OR t.id=ANY(wanted))
    AND (search IS NULL OR strpos(lower(t.title),lower(search))>0)
    AND public.permitted_workspace(w) AND public.workspace_module_enabled(w,'tasks')
    AND CASE WHEN t.shared THEN t.assignee_id=public.app_user_id() OR public.project_manager(w,t.project_id)
      ELSE t.owner_id=public.app_user_id() END
  UNION ALL
  SELECT 'note',n.id,n.title,NULL,n.owned AND NOT EXISTS (
      SELECT FROM public.note_sharing s WHERE s.workspace_id=w AND s.page_id=n.id AND s.scope<>'private'
    ),'{}'::jsonb
  FROM public.visible_note_pages n
  WHERE n.workspace_id=w AND NOT n.archived AND (wanted IS NULL OR n.id=ANY(wanted))
    AND (search IS NULL OR strpos(lower(n.title),lower(search))>0)
  UNION ALL
  SELECT 'meeting',m.id,payload.item->>'title',(payload.item->>'project_id')::uuid,false,
    jsonb_build_object('starts_at',payload.item->'starts_at','ends_at',payload.item->'ends_at','state',payload.item->'state')
  FROM public.meetings m JOIN public.calendar_events e USING (workspace_id,id)
  CROSS JOIN LATERAL (SELECT public.meeting_payload(w,m.id) AS item) payload
  WHERE m.workspace_id=w AND (wanted IS NULL OR m.id=ANY(wanted))
    AND (search IS NULL OR strpos(lower(e.title),lower(search))>0)
    AND payload.item IS NOT NULL
$$;

CREATE FUNCTION chat_link_item(kind text,id uuid,title text,project_id uuid,private boolean,details jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,public AS $$
  SELECT jsonb_build_object('kind',kind,'id',id,'title',title,'project_id',project_id,'private',private)||details
$$;

CREATE FUNCTION search_chat_links(w uuid,token_digest text,thread uuid,search text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.chat_actor(w,token_digest,false);
BEGIN
  PERFORM public.require_chat_participant(w,thread,actor);
  IF search IS NULL OR char_length(btrim(search)) NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION USING ERRCODE='PT400',MESSAGE='Invalid link search';
  END IF;
  -- Up to five results of each kind keep a common word from hiding the others.
  RETURN coalesce((
    SELECT jsonb_agg(public.chat_link_item(r.kind,r.id,r.title,r.project_id,r.private,r.details)
      ORDER BY r.kind DESC,r.place)
    FROM (
      SELECT t.*,row_number() OVER (PARTITION BY t.kind ORDER BY lower(t.title),t.id) AS place
      FROM public.chat_link_targets(w,NULL,btrim(search)) t
    ) r WHERE r.place<=5
  ),'[]'::jsonb);
END $$;

CREATE FUNCTION send_chat_message_with_links(
  w uuid,token_digest text,thread uuid,client uuid,content text,recipients uuid[],files uuid[],
  link_kinds text[],link_ids uuid[]
) RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.chat_actor(w,token_digest,false);
        existing integer;
        sent integer;
        requested text[];
BEGIN
  IF link_kinds IS NULL OR link_ids IS NULL OR cardinality(link_kinds)<>cardinality(link_ids)
    OR cardinality(link_ids)>5 OR array_position(link_kinds,NULL) IS NOT NULL OR array_position(link_ids,NULL) IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE='PT400',MESSAGE='Invalid message links';
  END IF;
  SELECT ARRAY(SELECT DISTINCT l.kind||':'||l.id FROM unnest(link_kinds,link_ids) AS l(kind,id) ORDER BY 1) INTO requested;
  IF cardinality(requested)<>cardinality(link_ids) THEN
    RAISE EXCEPTION USING ERRCODE='PT400',MESSAGE='Duplicate message links';
  END IF;
  PERFORM public.require_chat_participant(w,thread,actor);
  PERFORM 1 FROM public.chat_threads t WHERE (t.workspace_id,t.id)=(w,thread) FOR UPDATE;
  PERFORM public.require_chat_participant(w,thread,actor);
  SELECT m.seq INTO existing FROM public.chat_messages m
    WHERE (m.workspace_id,m.thread_id,m.author_id,m.client_id)=(w,thread,actor,client);
  IF FOUND THEN
    IF requested IS DISTINCT FROM ARRAY(SELECT l.kind||':'||l.resource_id FROM public.chat_message_links l
      WHERE (l.workspace_id,l.thread_id,l.message_seq)=(w,thread,existing) AND l.sent_with_message ORDER BY 1) THEN
      RAISE EXCEPTION USING ERRCODE='PT409',MESSAGE='Message link retry conflicts';
    END IF;
  ELSIF (SELECT count(*) FROM public.chat_link_targets(w,link_ids,NULL) t
    WHERE t.kind||':'||t.id=ANY(requested))<>cardinality(requested) THEN
    RAISE EXCEPTION USING ERRCODE='PT404',MESSAGE='Linked item unavailable';
  END IF;
  sent := public.send_chat_message_with_files(w,token_digest,thread,client,content,recipients,files);
  IF existing IS NULL THEN
    INSERT INTO public.chat_message_links(workspace_id,thread_id,message_seq,kind,resource_id,added_by,sent_with_message)
      SELECT w,thread,sent,l.kind,l.id,actor,true FROM unnest(link_kinds,link_ids) AS l(kind,id);
  END IF;
  RETURN sent;
END $$;

-- Any participant can link their own work to a message. Only the person who
-- added such a link can remove it. Links sent with the message are permanent.
CREATE FUNCTION set_chat_message_link(
  w uuid,token_digest text,thread uuid,message integer,link_kind text,target uuid,linked boolean
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.chat_actor(w,token_digest,true);
BEGIN
  IF message IS NULL OR message<1 OR link_kind IS NULL OR link_kind NOT IN ('task','note','meeting')
    OR target IS NULL OR linked IS NULL THEN
    RAISE EXCEPTION USING ERRCODE='PT400',MESSAGE='Invalid message link';
  END IF;
  PERFORM public.require_chat_participant(w,thread,actor);
  PERFORM 1 FROM public.chat_threads t WHERE (t.workspace_id,t.id)=(w,thread) FOR UPDATE;
  PERFORM public.require_chat_participant(w,thread,actor);
  IF NOT EXISTS (SELECT FROM public.chat_messages m
    WHERE (m.workspace_id,m.thread_id,m.seq)=(w,thread,message) AND m.moderated_at IS NULL) THEN
    RAISE EXCEPTION USING ERRCODE='PT404',MESSAGE='Message unavailable';
  END IF;
  IF linked THEN
    IF NOT EXISTS (SELECT FROM public.chat_link_targets(w,ARRAY[target],NULL) t WHERE t.kind=link_kind) THEN
      RAISE EXCEPTION USING ERRCODE='PT404',MESSAGE='Linked item unavailable';
    END IF;
    IF EXISTS (SELECT FROM public.chat_message_links l
      WHERE (l.workspace_id,l.thread_id,l.message_seq,l.kind,l.resource_id)=(w,thread,message,link_kind,target)) THEN
      RETURN;
    END IF;
    IF (SELECT count(*) FROM public.chat_message_links l
      WHERE (l.workspace_id,l.thread_id,l.message_seq)=(w,thread,message))>=10 THEN
      RAISE EXCEPTION USING ERRCODE='PT409',MESSAGE='Message link limit reached';
    END IF;
    INSERT INTO public.chat_message_links(workspace_id,thread_id,message_seq,kind,resource_id,added_by,sent_with_message)
      VALUES(w,thread,message,link_kind,target,actor,false);
  ELSE
    DELETE FROM public.chat_message_links l
      WHERE (l.workspace_id,l.thread_id,l.message_seq,l.kind,l.resource_id)=(w,thread,message,link_kind,target)
        AND l.added_by=actor AND NOT l.sent_with_message;
    IF NOT FOUND THEN RETURN; END IF;
  END IF;
  UPDATE public.chat_threads t SET updated_at=clock_timestamp() WHERE (t.workspace_id,t.id)=(w,thread);
END $$;

CREATE FUNCTION read_chat_with_links(w uuid,token_digest text,thread uuid,before_seq integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE page jsonb := public.read_chat_with_contact(w,token_digest,thread,before_seq);
        shown integer[];
        found jsonb;
BEGIN
  SELECT ARRAY(SELECT (item->>'seq')::integer FROM jsonb_array_elements(page->'messages') item
    WHERE NOT item ? 'removed') INTO shown;
  SELECT jsonb_object_agg(per_message.seq,per_message.items) INTO found FROM (
    SELECT l.message_seq AS seq,jsonb_agg(
      public.chat_link_item(t.kind,t.id,t.title,t.project_id,t.private,t.details)
        ||jsonb_build_object('removable',l.added_by=public.app_user_id() AND NOT l.sent_with_message)
      ORDER BY l.added_at,l.kind,l.resource_id) AS items
    FROM public.chat_message_links l
    JOIN public.chat_link_targets(w,ARRAY(
      SELECT DISTINCT r.resource_id FROM public.chat_message_links r
      WHERE (r.workspace_id,r.thread_id)=(w,thread) AND r.message_seq=ANY(shown)
    ),NULL) t ON (t.kind,t.id)=(l.kind,l.resource_id)
    WHERE (l.workspace_id,l.thread_id)=(w,thread) AND l.message_seq=ANY(shown)
    GROUP BY l.message_seq
  ) per_message;
  IF found IS NULL THEN RETURN page; END IF;
  RETURN jsonb_set(page,'{messages}',(
    SELECT jsonb_agg(CASE WHEN found ? (m.item->>'seq')
      THEN m.item||jsonb_build_object('links',found->(m.item->>'seq')) ELSE m.item END ORDER BY m.position)
    FROM jsonb_array_elements(page->'messages') WITH ORDINALITY AS m(item,position)
  ));
END $$;

-- Everything the reader can still open among the links and files of a conversation.
CREATE FUNCTION read_chat_resources(w uuid,token_digest text,thread uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.chat_actor(w,token_digest,false);
BEGIN
  PERFORM public.require_chat_participant(w,thread,actor);
  RETURN jsonb_build_object('links',coalesce((
    WITH recent AS (
      SELECT l.kind,l.resource_id,max(l.message_seq) AS seq
      FROM public.chat_message_links l
      JOIN public.chat_messages m ON (m.workspace_id,m.thread_id,m.seq)=(l.workspace_id,l.thread_id,l.message_seq)
      WHERE (l.workspace_id,l.thread_id)=(w,thread) AND m.moderated_at IS NULL
      GROUP BY l.kind,l.resource_id ORDER BY seq DESC,l.kind,l.resource_id LIMIT 100
    )
    SELECT jsonb_agg(public.chat_link_item(t.kind,t.id,t.title,t.project_id,t.private,t.details)
      ||jsonb_build_object('seq',r.seq) ORDER BY r.seq DESC,t.kind,t.id)
    FROM recent r
    JOIN public.chat_link_targets(w,ARRAY(SELECT resource_id FROM recent),NULL) t ON (t.kind,t.id)=(r.kind,r.resource_id)
  ),'[]'::jsonb),'files',coalesce((
    SELECT jsonb_agg(jsonb_build_object('id',f.id,'name',f.filename,'seq',f.seq) ORDER BY f.seq DESC,f.id) FROM (
      SELECT a.id,a.filename,max(r.message_seq) AS seq
      FROM public.chat_message_files r
      JOIN public.chat_messages m ON (m.workspace_id,m.thread_id,m.seq)=(r.workspace_id,r.thread_id,r.message_seq)
      JOIN public.note_attachments a ON (a.workspace_id,a.id,a.folder_id,a.file_revision)=
        (r.workspace_id,r.file_id,r.folder_id,r.file_revision)
      WHERE (r.workspace_id,r.thread_id)=(w,thread) AND m.moderated_at IS NULL
        AND a.ready AND a.trashed_at IS NULL AND NOT a.purging AND a.version_of IS NULL
        AND public.can_access_folder(w,r.folder_id,false)
      GROUP BY a.id,a.filename ORDER BY seq DESC,a.id LIMIT 100
    ) f
  ),'[]'::jsonb));
END $$;

CREATE FUNCTION list_chat_with_previews(w uuid,token_digest text,before_thread uuid) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT coalesce(jsonb_agg(item||CASE WHEN m.seq IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('last',
    CASE WHEN m.moderated_at IS NOT NULL THEN '{"removed":true}'::jsonb
    ELSE jsonb_build_object('author',i.name,'own',m.author_id=public.app_user_id(),'body',left(m.body,160)) END) END
    ORDER BY position),'[]'::jsonb)
  FROM jsonb_array_elements(public.list_chat_with_channels(w,token_digest,before_thread)) WITH ORDINALITY AS summaries(item,position)
  LEFT JOIN public.chat_messages m
    ON (m.workspace_id,m.thread_id,m.seq)=(w,(item->>'id')::uuid,(item->>'last_seq')::integer)
  LEFT JOIN public.identities i ON i.id=m.author_id
$$;

REVOKE ALL ON FUNCTION list_chat_with_previews(uuid,text,uuid),chat_link_targets(uuid,uuid[],text),chat_link_item(text,uuid,text,uuid,boolean,jsonb),
  search_chat_links(uuid,text,uuid,text),
  send_chat_message_with_links(uuid,text,uuid,uuid,text,uuid[],uuid[],text[],uuid[]),
  set_chat_message_link(uuid,text,uuid,integer,text,uuid,boolean),
  read_chat_with_links(uuid,text,uuid,integer),read_chat_resources(uuid,text,uuid) FROM PUBLIC;
