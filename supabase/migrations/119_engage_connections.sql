-- Per-account Engage OS webhook used by the talent registration Flow.
-- The shared secret is encrypted in app code and never returned to the browser.

CREATE TABLE IF NOT EXISTS engage_connections (
  account_id uuid PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  webhook_url text NOT NULL,
  webhook_secret_encrypted text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE engage_connections ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS engage_connections_select ON engage_connections;
CREATE POLICY engage_connections_select ON engage_connections FOR SELECT
  USING (is_account_member(account_id));

DROP POLICY IF EXISTS engage_connections_insert ON engage_connections;
CREATE POLICY engage_connections_insert ON engage_connections FOR INSERT
  WITH CHECK (is_account_member(account_id, 'admin'));

DROP POLICY IF EXISTS engage_connections_update ON engage_connections;
CREATE POLICY engage_connections_update ON engage_connections FOR UPDATE
  USING (is_account_member(account_id, 'admin'))
  WITH CHECK (is_account_member(account_id, 'admin'));

DROP POLICY IF EXISTS engage_connections_delete ON engage_connections;
CREATE POLICY engage_connections_delete ON engage_connections FOR DELETE
  USING (is_account_member(account_id, 'admin'));
