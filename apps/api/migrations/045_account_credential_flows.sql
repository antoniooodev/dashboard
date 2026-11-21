ALTER TABLE login_flows ADD COLUMN initiator_digest text
  CHECK (initiator_digest ~ '^[0-9a-f]{64}$');
