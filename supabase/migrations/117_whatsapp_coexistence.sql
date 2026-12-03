-- ============================================================
-- 117_whatsapp_coexistence.sql — WhatsApp Business app coexistence
--
-- Merchants who already run their number on the WhatsApp Business
-- app can onboard through Embedded Signup and keep using the phone
-- app. Meta keeps both sides in sync through four extra webhook
-- fields: smb_message_echoes, history, smb_app_state_sync and
-- account_update.
--
--   platform_meta_settings.whatsapp_signup_config_id
--     Facebook Login for Business configuration created from the
--     "WhatsApp Embedded Signup" template. Separate from the
--     Instagram/Messenger login configuration.
--
--   whatsapp_config.*
--     How the number was onboarded, and where the one-shot contact
--     and history sync stands. Meta allows each sync request once,
--     within 24 hours of onboarding.
--
--   messages.sent_via
--     'business_app'   — echo of a message the merchant sent from
--                        the WhatsApp Business app / companion device
--     'history_import' — imported from the shared chat history
--     NULL             — everything else (Cloud API, inbound)
--
--   whatsapp_history_chunks
--     Raw history webhooks, stored before processing. One webhook
--     can carry thousands of messages, so the webhook only captures
--     the chunk and a worker imports it.
--
-- Idempotent — safe to run multiple times.
-- ============================================================

ALTER TABLE platform_meta_settings
  ADD COLUMN IF NOT EXISTS whatsapp_signup_config_id text;

ALTER TABLE whatsapp_config
  ADD COLUMN IF NOT EXISTS onboarding_method text NOT NULL DEFAULT 'manual',
  ADD COLUMN IF NOT EXISTS business_id text,
  ADD COLUMN IF NOT EXISTS is_on_biz_app boolean,
  ADD COLUMN IF NOT EXISTS coexistence_onboarded_at timestamptz,
  ADD COLUMN IF NOT EXISTS contacts_sync_requested_at timestamptz,
  ADD COLUMN IF NOT EXISTS contacts_sync_request_id text,
  ADD COLUMN IF NOT EXISTS history_sync_requested_at timestamptz,
  ADD COLUMN IF NOT EXISTS history_sync_request_id text,
  ADD COLUMN IF NOT EXISTS history_sync_status text,
  ADD COLUMN IF NOT EXISTS history_sync_progress integer,
  ADD COLUMN IF NOT EXISTS history_sync_error text,
  ADD COLUMN IF NOT EXISTS history_synced_at timestamptz,
  ADD COLUMN IF NOT EXISTS partner_removed_at timestamptz,
  ADD COLUMN IF NOT EXISTS disconnection_reason text;

ALTER TABLE whatsapp_config
  DROP CONSTRAINT IF EXISTS whatsapp_config_onboarding_method_check;
ALTER TABLE whatsapp_config
  ADD CONSTRAINT whatsapp_config_onboarding_method_check
  CHECK (onboarding_method IN ('manual', 'embedded_signup', 'coexistence'));

ALTER TABLE whatsapp_config
  DROP CONSTRAINT IF EXISTS whatsapp_config_history_sync_status_check;
ALTER TABLE whatsapp_config
  ADD CONSTRAINT whatsapp_config_history_sync_status_check
  CHECK (
    history_sync_status IS NULL
    OR history_sync_status IN ('requested', 'in_progress', 'complete', 'declined', 'failed')
  );

COMMENT ON COLUMN whatsapp_config.onboarding_method IS
  'manual = pasted credentials; embedded_signup = new Cloud API number via Embedded Signup; coexistence = existing WhatsApp Business app number shared with Cloud API.';

ALTER TABLE messages
  ADD COLUMN IF NOT EXISTS sent_via text;

ALTER TABLE messages
  DROP CONSTRAINT IF EXISTS messages_sent_via_check;
ALTER TABLE messages
  ADD CONSTRAINT messages_sent_via_check
  CHECK (sent_via IS NULL OR sent_via IN ('business_app', 'history_import'));

COMMENT ON COLUMN messages.sent_via IS
  'business_app = merchant sent it from the WhatsApp Business app (coexistence echo); history_import = imported chat history; NULL = Cloud API or inbound.';

CREATE TABLE IF NOT EXISTS whatsapp_history_chunks (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id       uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  phone_number_id  text NOT NULL,
  phase            integer,
  chunk_order      integer,
  progress         integer,
  payload          jsonb NOT NULL,
  status           text NOT NULL DEFAULT 'pending'
                     CHECK (status IN ('pending', 'processing', 'done', 'failed')),
  attempts         integer NOT NULL DEFAULT 0,
  error            text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  processed_at     timestamptz
);

CREATE INDEX IF NOT EXISTS idx_whatsapp_history_chunks_status
  ON whatsapp_history_chunks (status, created_at);
CREATE INDEX IF NOT EXISTS idx_whatsapp_history_chunks_account
  ON whatsapp_history_chunks (account_id, created_at);

ALTER TABLE whatsapp_history_chunks ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE whatsapp_history_chunks FROM PUBLIC;
REVOKE ALL ON TABLE whatsapp_history_chunks FROM anon;
REVOKE ALL ON TABLE whatsapp_history_chunks FROM authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE whatsapp_history_chunks TO service_role;

COMMENT ON TABLE whatsapp_history_chunks IS
  'Raw WhatsApp Business app history webhooks (coexistence), captured before async import. Service role only.';
