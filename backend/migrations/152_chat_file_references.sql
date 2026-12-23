CREATE TABLE chat_message_files (
  workspace_id uuid NOT NULL,
  thread_id uuid NOT NULL,
  message_seq integer NOT NULL,
  file_id uuid NOT NULL,
  folder_id uuid NOT NULL,
  file_revision integer NOT NULL CHECK (file_revision>0),
  PRIMARY KEY(workspace_id,thread_id,message_seq,file_id),
  FOREIGN KEY(workspace_id,thread_id,message_seq)
    REFERENCES chat_messages(workspace_id,thread_id,seq) ON DELETE CASCADE
);
ALTER TABLE chat_message_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE chat_message_files FORCE ROW LEVEL SECURITY;
CREATE POLICY control_chat_message_files ON chat_message_files TO CURRENT_USER USING (true);

CREATE FUNCTION chat_file_option(w uuid, token_digest text, thread uuid, search text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.chat_actor(w,token_digest,false);
BEGIN
  PERFORM public.require_chat_participant(w,thread,actor);
  IF search IS NULL OR char_length(btrim(search)) NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION USING ERRCODE='PT400',MESSAGE='Invalid attachment search';
  END IF;
  RETURN coalesce((
    SELECT jsonb_agg(to_jsonb(item) ORDER BY lower(item.name),item.id) FROM (
      SELECT a.id,a.filename AS name,f.name AS folder
      FROM public.note_attachments a JOIN public.storage_folders f
        ON (f.workspace_id,f.id)=(a.workspace_id,a.folder_id)
      WHERE a.workspace_id=w AND a.ready AND a.trashed_at IS NULL AND NOT a.purging
        AND a.version_of IS NULL AND public.can_access_folder(w,a.folder_id,false)
        AND strpos(lower(a.filename),lower(btrim(search)))>0
      ORDER BY lower(a.filename),a.id LIMIT 15
    ) item
  ),'[]'::jsonb);
END $$;

CREATE FUNCTION send_chat_message_with_files(
  w uuid,token_digest text,thread uuid,client uuid,content text,recipients uuid[],files uuid[]
) RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.chat_actor(w,token_digest,false);
        existing integer;
        sent integer;
        requested uuid[];
        entries public.chat_message_files[];
BEGIN
  IF files IS NULL OR cardinality(files)>5 OR array_position(files,NULL) IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE='PT400',MESSAGE='Invalid message attachments';
  END IF;
  SELECT ARRAY(SELECT DISTINCT value FROM unnest(files) AS candidate(value) ORDER BY value) INTO requested;
  IF cardinality(requested)<>cardinality(files) THEN
    RAISE EXCEPTION USING ERRCODE='PT400',MESSAGE='Duplicate message attachments';
  END IF;
  PERFORM public.require_chat_participant(w,thread,actor);
  PERFORM 1 FROM public.chat_threads t WHERE (t.workspace_id,t.id)=(w,thread) FOR UPDATE;
  PERFORM public.require_chat_participant(w,thread,actor);
  SELECT m.seq INTO existing FROM public.chat_messages m
    WHERE (m.workspace_id,m.thread_id,m.author_id,m.client_id)=(w,thread,actor,client);
  IF FOUND THEN
    IF requested IS DISTINCT FROM ARRAY(SELECT r.file_id FROM public.chat_message_files r
      WHERE (r.workspace_id,r.thread_id,r.message_seq)=(w,thread,existing) ORDER BY r.file_id) THEN
      RAISE EXCEPTION USING ERRCODE='PT409',MESSAGE='Message attachment retry conflicts';
    END IF;
  ELSIF cardinality(requested)>0 THEN
    SELECT ARRAY(
      SELECT ROW(w,thread,NULL,a.id,a.folder_id,a.file_revision)::public.chat_message_files
      FROM public.note_attachments a
      WHERE a.workspace_id=w AND a.id=ANY(requested) AND a.folder_id IS NOT NULL
        AND a.ready AND a.trashed_at IS NULL AND NOT a.purging AND a.version_of IS NULL
        AND public.can_access_folder(w,a.folder_id,false)
      ORDER BY a.id FOR SHARE
    ) INTO entries;
    IF cardinality(entries)<>cardinality(requested) THEN
      RAISE EXCEPTION USING ERRCODE='PT404',MESSAGE='Attachment unavailable';
    END IF;
  END IF;
  sent := public.send_chat_message_with_mentions(w,token_digest,thread,client,content,recipients);
  INSERT INTO public.chat_message_files(workspace_id,thread_id,message_seq,file_id,folder_id,file_revision)
    SELECT w,thread,sent,e.file_id,e.folder_id,e.file_revision FROM unnest(entries) e;
  RETURN sent;
END $$;

CREATE FUNCTION read_chat_with_files(w uuid,token_digest text,thread uuid,before_seq integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE page jsonb := public.read_chat_with_channel(w,token_digest,thread,before_seq);
BEGIN
  RETURN jsonb_set(page,'{messages}',coalesce((
    SELECT jsonb_agg(
      recorded.message || CASE WHEN files.items IS NOT NULL THEN jsonb_build_object('files',files.items) ELSE '{}'::jsonb END
      ORDER BY recorded.position
    )
    FROM jsonb_array_elements(page->'messages') WITH ORDINALITY AS recorded(message,position)
    LEFT JOIN LATERAL (
      SELECT jsonb_agg(jsonb_build_object('id',r.file_id,'name',a.filename) ORDER BY lower(a.filename),r.file_id) AS items
      FROM public.chat_message_files r
      JOIN public.note_attachments a ON (a.workspace_id,a.id,a.folder_id,a.file_revision)=
        (r.workspace_id,r.file_id,r.folder_id,r.file_revision)
      WHERE (r.workspace_id,r.thread_id,r.message_seq)=(w,thread,(recorded.message->>'seq')::integer)
        AND a.ready AND a.trashed_at IS NULL AND NOT a.purging AND a.version_of IS NULL
        AND public.can_access_folder(w,r.folder_id,false)
        AND NOT (recorded.message ? 'removed')
    ) files ON true
  ),'[]'::jsonb));
END $$;

CREATE FUNCTION chat_attachment_download(w uuid,thread uuid,message integer,file uuid)
RETURNS TABLE(folder_id uuid,object_id uuid,filename text,digest text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF public.permitted_workspace(w) IS NOT TRUE OR public.chat_enabled(w) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='PT404',MESSAGE='Attachment unavailable';
  END IF;
  PERFORM public.require_chat_participant(w,thread,public.app_user_id());
  RETURN QUERY SELECT r.folder_id,a.object_id,a.filename,a.digest
    FROM public.chat_message_files r
    JOIN public.chat_messages m ON (m.workspace_id,m.thread_id,m.seq)=(r.workspace_id,r.thread_id,r.message_seq)
    JOIN public.note_attachments a ON (a.workspace_id,a.id,a.folder_id,a.file_revision)=
      (r.workspace_id,r.file_id,r.folder_id,r.file_revision)
    WHERE (r.workspace_id,r.thread_id,r.message_seq,r.file_id)=(w,thread,message,file)
      AND m.moderated_at IS NULL AND a.ready AND a.trashed_at IS NULL AND NOT a.purging AND a.version_of IS NULL
      AND public.can_access_folder(w,r.folder_id,false)
    FOR SHARE OF a,m;
END $$;

REVOKE ALL ON FUNCTION chat_file_option(uuid,text,uuid,text),
  send_chat_message_with_files(uuid,text,uuid,uuid,text,uuid[],uuid[]),
  read_chat_with_files(uuid,text,uuid,integer),chat_attachment_download(uuid,uuid,integer,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION chat_attachment_download(uuid,uuid,integer,uuid) TO dashboard_runtime;
