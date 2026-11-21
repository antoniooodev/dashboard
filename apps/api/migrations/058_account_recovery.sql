ALTER TABLE login_flows ADD COLUMN recovery boolean NOT NULL DEFAULT false
  CHECK (NOT recovery OR (fresh AND initiator_digest IS NULL AND invitation_digest IS NULL));
