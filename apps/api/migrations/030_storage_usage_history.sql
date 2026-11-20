CREATE TABLE storage_usage_days(
 workspace_id uuid NOT NULL REFERENCES workspaces, day date NOT NULL, delta_bytes bigint NOT NULL,
 PRIMARY KEY(workspace_id,day)
);
INSERT INTO storage_usage_days
 SELECT workspace_id,(statement_timestamp() AT TIME ZONE 'UTC')::date,sum(size_bytes)
 FROM note_attachments GROUP BY workspace_id;
ALTER TABLE storage_usage_days ENABLE ROW LEVEL SECURITY;
ALTER TABLE storage_usage_days FORCE ROW LEVEL SECURITY;
CREATE POLICY usage_writer ON storage_usage_days TO CURRENT_USER USING(true);
CREATE POLICY delegated_usage_reader ON storage_usage_days FOR SELECT USING(
 permitted_workspace(workspace_id) AND storage_enabled(workspace_id) AND EXISTS(
 SELECT FROM workspace_storage_managers m WHERE m.workspace_id=storage_usage_days.workspace_id AND m.user_id=app_user_id())
);
GRANT SELECT ON storage_usage_days TO dashboard_runtime;
CREATE FUNCTION record_file_usage() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE delta bigint;
BEGIN
 IF TG_OP='INSERT' THEN delta:=NEW.size_bytes;
 ELSIF TG_OP='DELETE' THEN delta:=-OLD.size_bytes;
 ELSE delta:=NEW.size_bytes-OLD.size_bytes;
 END IF;
 IF delta<>0 THEN
  INSERT INTO public.storage_usage_days AS d(workspace_id,day,delta_bytes)
  VALUES(coalesce(NEW.workspace_id,OLD.workspace_id),(statement_timestamp() AT TIME ZONE 'UTC')::date,delta)
  ON CONFLICT(workspace_id,day) DO UPDATE SET delta_bytes=d.delta_bytes+excluded.delta_bytes;
 END IF;
 RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION record_file_usage() FROM PUBLIC;
CREATE TRIGGER count_file_bytes AFTER INSERT OR UPDATE OF size_bytes OR DELETE ON note_attachments
 FOR EACH ROW EXECUTE FUNCTION record_file_usage();
