-- Dedicated, non-public schema. Never expose it through a client database API.
CREATE SCHEMA rain_tree;
REVOKE ALL ON SCHEMA rain_tree FROM PUBLIC;
CREATE TABLE rain_tree.users (
  id uuid PRIMARY KEY, app_id text NOT NULL, openid text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(app_id, openid)
);
CREATE TABLE rain_tree.sessions (
  token_hash text PRIMARY KEY, user_id uuid NOT NULL REFERENCES rain_tree.users(id),
  expires_at timestamptz NOT NULL, revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON rain_tree.sessions(user_id);
CREATE TABLE rain_tree.teams (
  id uuid PRIMARY KEY, name text NOT NULL CHECK(length(name) BETWEEN 1 AND 60),
  creator_user_id uuid NOT NULL REFERENCES rain_tree.users(id),
  creation_key text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(creator_user_id, creation_key)
);
CREATE TABLE rain_tree.memberships (
  team_id uuid NOT NULL REFERENCES rain_tree.teams(id),
  user_id uuid NOT NULL REFERENCES rain_tree.users(id),
  role text NOT NULL CHECK(role IN ('creator','admin','member')),
  status text NOT NULL DEFAULT 'active' CHECK(status IN ('active','left','removed')),
  joined_at timestamptz NOT NULL DEFAULT now(), removed_at timestamptz,
  PRIMARY KEY(team_id,user_id)
);
CREATE UNIQUE INDEX one_active_creator ON rain_tree.memberships(team_id) WHERE role='creator' AND status='active';
CREATE TABLE rain_tree.customers (
  id uuid PRIMARY KEY, team_id uuid NOT NULL REFERENCES rain_tree.teams(id),
  profile_enc text NOT NULL, status text NOT NULL DEFAULT 'active' CHECK(status IN ('active','merged')),
  created_by uuid NOT NULL REFERENCES rain_tree.users(id), created_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1, UNIQUE(team_id,id)
);
CREATE INDEX ON rain_tree.customers(team_id, created_at DESC, id DESC);
CREATE TABLE rain_tree.documents (
  id uuid PRIMARY KEY, team_id uuid NOT NULL, customer_id uuid NOT NULL,
  type_code text NOT NULL, number_enc text NOT NULL, number_hmac text NOT NULL,
  is_primary boolean NOT NULL, status text NOT NULL DEFAULT 'valid' CHECK(status IN ('valid','invalid')),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(team_id,customer_id) REFERENCES rain_tree.customers(team_id,id)
);
CREATE UNIQUE INDEX document_identity ON rain_tree.documents(team_id,type_code,number_hmac) WHERE status='valid';
CREATE UNIQUE INDEX primary_document ON rain_tree.documents(team_id,customer_id,type_code) WHERE status='valid' AND is_primary;
CREATE TABLE rain_tree.audit_events (
  id uuid PRIMARY KEY, team_id uuid NOT NULL REFERENCES rain_tree.teams(id),
  actor_id uuid NOT NULL REFERENCES rain_tree.users(id), action text NOT NULL,
  target_id uuid NOT NULL, detail_enc text NOT NULL, request_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), retention_class text NOT NULL DEFAULT 'ordinary'
);
CREATE INDEX ON rain_tree.audit_events(team_id, created_at DESC);
CREATE FUNCTION rain_tree.reject_audit_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'audit events are append-only'; END $$;
CREATE TRIGGER audit_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON rain_tree.audit_events
  FOR EACH STATEMENT EXECUTE FUNCTION rain_tree.reject_audit_mutation();
REVOKE ALL ON ALL TABLES IN SCHEMA rain_tree FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA rain_tree FROM PUBLIC;
