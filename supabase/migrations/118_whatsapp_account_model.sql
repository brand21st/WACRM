-- ============================================================
-- 118_whatsapp_account_model.sql — Meta account-model evolution +
-- Cloud API PIN deprecation
--
-- Meta is splitting the old WhatsApp Business Account (WABA) into:
--   * a WhatsApp account (WAAC) — the phone number identity. Phase 1
--     does not expose WAAC IDs; phone_number_id keeps working for
--     every endpoint until Meta's Phase 3 (H1 2028).
--   * a Messaging account — templates, billing and webhook
--     subscriptions. "Existing WABA IDs remain the same and denote
--     Messaging account IDs", so whatsapp_config.waba_id is kept as-is
--     and still means "the Messaging account Vachat uses for this
--     number".
-- One number can be reachable through several Messaging accounts
-- (one per partner). When the token can send through more than one of
-- them, POST /{phone_number_id}/messages must carry
-- `messaging_account_id`, otherwise Meta may bill the wrong account
-- or reject the send.
--
-- What this migration adds (all additive, all nullable or defaulted):
--
--   whatsapp_messaging_accounts
--     Messaging accounts linked to a connected number, per tenant.
--     Many-to-one with whatsapp_config, so one number can carry
--     several. Exactly one may be the default (the account Vachat
--     bills sends to and syncs templates from). Backfilled from
--     whatsapp_config.waba_id.
--
--   whatsapp_config.send_messaging_account_id
--     Denormalised: the Messaging account to put on every send, or
--     NULL when the number has a single Messaging account (Meta picks
--     it). Maintained by the app whenever the link set changes.
--   whatsapp_config.messaging_account_ambiguous
--     TRUE when several Messaging accounts are linked and none is the
--     default. Sends are refused until an admin chooses one — Vachat
--     never guesses which account to bill.
--   whatsapp_config.whatsapp_account_id
--     Reserved for the WAAC ID Meta starts returning in Phase 2. Not
--     used for any API call yet.
--
--   whatsapp_config.cloud_api_pin_mode
--     How /register is called. Meta exposes no API field saying
--     whether a number's Cloud API PIN is deprecated; the only signal
--     is whether WhatsApp Manager still shows the "Two-step
--     verification" tab. The admin states which case applies:
--       unknown        — not stated yet (all existing rows)
--       legacy_pin     — tab is shown; the existing PIN is required
--       pin_deprecated — tab is gone; Meta ignores the PIN value but
--                        still requires a 6-digit `pin` parameter
--   whatsapp_config.registration_attempts / registration_blocked_until
--   / last_registration_error_code
--     Meta allows 10 /register calls per number per 72h (error 133016
--     blocks the number for 72h). The app counts attempts locally and
--     never retries automatically.
--
--   whatsapp_config.last_webhook_at / inbound_verified_at /
--   outbound_verified_at
--     "Connected in Meta" (GET /{phone_number_id} works) is not the
--     same as "Vachat actually receives and delivers". These record
--     the first inbound message webhook and the first delivered/read
--     receipt Vachat processed for the number.
--
--   messages.status_error / status_updated_at
--     Redacted Meta error details for failed sends, and when the
--     status last moved.
--
--   contacts.whatsapp_user_id
--     Business-scoped user ID (BSUID, `contacts[].user_id` /
--     `messages[].from_user_id`). Customers who adopted a WhatsApp
--     username can arrive without a phone number; this lets their
--     messages still land on the right contact.
--
-- Backfill: existing numbers get one default Messaging account row
-- equal to their waba_id, so behaviour is unchanged (single account →
-- no messaging_account_id on sends, exactly as before).
--
-- Rollback (manual; nothing else depends on these objects):
--   DROP TABLE IF EXISTS whatsapp_messaging_accounts;
--   ALTER TABLE whatsapp_config
--     DROP COLUMN IF EXISTS send_messaging_account_id,
--     DROP COLUMN IF EXISTS messaging_account_ambiguous,
--     DROP COLUMN IF EXISTS whatsapp_account_id,
--     DROP COLUMN IF EXISTS cloud_api_pin_mode,
--     DROP COLUMN IF EXISTS registration_attempts,
--     DROP COLUMN IF EXISTS registration_blocked_until,
--     DROP COLUMN IF EXISTS last_registration_error_code,
--     DROP COLUMN IF EXISTS last_webhook_at,
--     DROP COLUMN IF EXISTS inbound_verified_at,
--     DROP COLUMN IF EXISTS outbound_verified_at;
--   ALTER TABLE messages
--     DROP COLUMN IF EXISTS status_error,
--     DROP COLUMN IF EXISTS status_updated_at;
--   DROP INDEX IF EXISTS idx_contacts_account_whatsapp_user_id;
--   ALTER TABLE contacts DROP COLUMN IF EXISTS whatsapp_user_id;
-- The previous application build ignores every column added here, so
-- rolling the app back first and the schema later is safe.
--
-- Idempotent — safe to re-run.
-- ============================================================

-- ------------------------------------------------------------
-- whatsapp_config: account model + registration state
-- ------------------------------------------------------------
ALTER TABLE whatsapp_config
  ADD COLUMN IF NOT EXISTS send_messaging_account_id text,
  ADD COLUMN IF NOT EXISTS messaging_account_ambiguous boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS whatsapp_account_id text,
  ADD COLUMN IF NOT EXISTS cloud_api_pin_mode text NOT NULL DEFAULT 'unknown',
  ADD COLUMN IF NOT EXISTS registration_attempts timestamptz[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS registration_blocked_until timestamptz,
  ADD COLUMN IF NOT EXISTS last_registration_error_code integer,
  ADD COLUMN IF NOT EXISTS last_webhook_at timestamptz,
  ADD COLUMN IF NOT EXISTS inbound_verified_at timestamptz,
  ADD COLUMN IF NOT EXISTS outbound_verified_at timestamptz;

ALTER TABLE whatsapp_config
  DROP CONSTRAINT IF EXISTS whatsapp_config_cloud_api_pin_mode_check;
ALTER TABLE whatsapp_config
  ADD CONSTRAINT whatsapp_config_cloud_api_pin_mode_check
  CHECK (cloud_api_pin_mode IN ('unknown', 'legacy_pin', 'pin_deprecated'));

COMMENT ON COLUMN whatsapp_config.waba_id IS
  'Default Messaging account ID for this number (Meta: existing WABA IDs denote Messaging account IDs). Used for templates, billing and webhook subscription.';
COMMENT ON COLUMN whatsapp_config.send_messaging_account_id IS
  'messaging_account_id sent on every outbound message; NULL when the number has a single Messaging account and Meta selects it.';
COMMENT ON COLUMN whatsapp_config.messaging_account_ambiguous IS
  'TRUE when several Messaging accounts are linked and no default is chosen; outbound sends are refused until an admin picks one.';
COMMENT ON COLUMN whatsapp_config.whatsapp_account_id IS
  'Reserved for the WhatsApp account (WAAC) ID Meta exposes from Phase 2. Not used for API calls; phone_number_id stays authoritative.';
COMMENT ON COLUMN whatsapp_config.cloud_api_pin_mode IS
  'unknown | legacy_pin (Two-step verification tab shown; existing PIN required) | pin_deprecated (tab gone; Meta ignores the PIN value).';
COMMENT ON COLUMN whatsapp_config.registration_attempts IS
  'Timestamps of /register calls in the last 72h (Meta limit: 10 per number per 72h).';
COMMENT ON COLUMN whatsapp_config.inbound_verified_at IS
  'First inbound message webhook Vachat processed for this number.';
COMMENT ON COLUMN whatsapp_config.outbound_verified_at IS
  'First delivered/read receipt Vachat processed for a message sent from this number.';

-- ------------------------------------------------------------
-- whatsapp_messaging_accounts
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS whatsapp_messaging_accounts (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id             uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  whatsapp_config_id     uuid NOT NULL REFERENCES whatsapp_config(id) ON DELETE CASCADE,
  messaging_account_id   text NOT NULL CHECK (messaging_account_id ~ '^[0-9]{5,32}$'),
  label                  text,
  is_default             boolean NOT NULL DEFAULT false,
  source                 text NOT NULL DEFAULT 'manual'
                           CHECK (source IN ('waba_backfill', 'manual', 'embedded_signup')),
  subscribed_apps_at     timestamptz,
  last_subscription_error text,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  UNIQUE (whatsapp_config_id, messaging_account_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_whatsapp_messaging_accounts_one_default
  ON whatsapp_messaging_accounts (whatsapp_config_id)
  WHERE is_default;
CREATE INDEX IF NOT EXISTS idx_whatsapp_messaging_accounts_account
  ON whatsapp_messaging_accounts (account_id);
CREATE INDEX IF NOT EXISTS idx_whatsapp_messaging_accounts_meta_id
  ON whatsapp_messaging_accounts (messaging_account_id);

ALTER TABLE whatsapp_messaging_accounts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS whatsapp_messaging_accounts_select ON whatsapp_messaging_accounts;
CREATE POLICY whatsapp_messaging_accounts_select ON whatsapp_messaging_accounts
  FOR SELECT USING (is_account_member(account_id));
DROP POLICY IF EXISTS whatsapp_messaging_accounts_insert ON whatsapp_messaging_accounts;
CREATE POLICY whatsapp_messaging_accounts_insert ON whatsapp_messaging_accounts
  FOR INSERT WITH CHECK (is_account_member(account_id, 'admin'));
DROP POLICY IF EXISTS whatsapp_messaging_accounts_update ON whatsapp_messaging_accounts;
CREATE POLICY whatsapp_messaging_accounts_update ON whatsapp_messaging_accounts
  FOR UPDATE USING (is_account_member(account_id, 'admin'));
DROP POLICY IF EXISTS whatsapp_messaging_accounts_delete ON whatsapp_messaging_accounts;
CREATE POLICY whatsapp_messaging_accounts_delete ON whatsapp_messaging_accounts
  FOR DELETE USING (is_account_member(account_id, 'admin'));

DROP TRIGGER IF EXISTS set_updated_at ON whatsapp_messaging_accounts;
CREATE TRIGGER set_updated_at
  BEFORE UPDATE ON whatsapp_messaging_accounts
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

COMMENT ON TABLE whatsapp_messaging_accounts IS
  'Meta Messaging accounts (formerly WABAs) a connected number can send through. Many per number; at most one default.';

-- Backfill: one default row per existing number with a numeric waba_id.
INSERT INTO whatsapp_messaging_accounts (
  account_id, whatsapp_config_id, messaging_account_id, is_default, source, subscribed_apps_at
)
SELECT wc.account_id, wc.id, btrim(wc.waba_id), true, 'waba_backfill', wc.subscribed_apps_at
FROM whatsapp_config wc
WHERE wc.waba_id IS NOT NULL
  AND btrim(wc.waba_id) ~ '^[0-9]{5,32}$'
ON CONFLICT (whatsapp_config_id, messaging_account_id) DO NOTHING;

-- ------------------------------------------------------------
-- messages: delivery-status error detail
-- ------------------------------------------------------------
ALTER TABLE messages
  ADD COLUMN IF NOT EXISTS status_error jsonb,
  ADD COLUMN IF NOT EXISTS status_updated_at timestamptz;

COMMENT ON COLUMN messages.status_error IS
  'Redacted Meta error detail ({code, title, message, details}) from a failed status webhook.';

-- ------------------------------------------------------------
-- contacts: business-scoped user ID
-- ------------------------------------------------------------
ALTER TABLE contacts
  ADD COLUMN IF NOT EXISTS whatsapp_user_id text;

CREATE INDEX IF NOT EXISTS idx_contacts_account_whatsapp_user_id
  ON contacts (account_id, whatsapp_user_id)
  WHERE whatsapp_user_id IS NOT NULL;

COMMENT ON COLUMN contacts.whatsapp_user_id IS
  'WhatsApp business-scoped user ID (BSUID). Present when Meta sends it; the only identifier for customers who hide their phone number behind a username.';
