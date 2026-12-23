CREATE INDEX chat_messages_sender_recent ON chat_messages(workspace_id,author_id,sent_at DESC);

CREATE FUNCTION enforce_chat_send_limit() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE accepted_at timestamptz;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.workspace_id::text||NEW.author_id::text,16370));
  accepted_at := clock_timestamp();
  IF EXISTS (
    SELECT FROM public.chat_messages m
    WHERE (m.workspace_id,m.author_id)=(NEW.workspace_id,NEW.author_id)
      AND m.sent_at>accepted_at-interval '30 seconds'
    OFFSET 29 LIMIT 1
  ) THEN RAISE EXCEPTION USING ERRCODE='PT429',MESSAGE='Chat message rate limited'; END IF;
  NEW.sent_at := accepted_at;
  RETURN NEW;
END $$;

CREATE TRIGGER chat_send_limit BEFORE INSERT ON chat_messages
FOR EACH ROW WHEN (app_user_id()=NEW.author_id) EXECUTE FUNCTION enforce_chat_send_limit();

REVOKE ALL ON FUNCTION enforce_chat_send_limit() FROM PUBLIC;
