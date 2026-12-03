-- ============================================================
-- 118_order_shipping_automation.sql — WhatsApp order & shipping
-- automation with PostBus (slice 1: schema only).
--
-- Plan: docs/postbus-order-automation-plan.md
--
-- * postbus_integrations gains the per-workspace automation switches
--   and the PostBus Merchant API v1 credential (AES-256-GCM in app
--   code; never selected into client responses).
-- * whatsapp_commerce_orders gains separate confirmation / address /
--   payment / sync / fulfillment sub-statuses. They are NULL for the
--   existing Meta-cart rows, so the current checkout is untouched.
-- * New tables: versioned order addresses (confirmation tokens), an
--   append-only order audit log, PostBus operation log (idempotency +
--   retry state), and address-confirmation reminders.
--
-- RLS: members read, admins write — same is_account_member pattern
-- as the rest of commerce. Workers use the service role and always
-- filter by account_id.
--
-- Additive and idempotent — safe to run more than once.
-- ============================================================

-- ------------------------------------------------------------
-- 1. Workspace settings
-- ------------------------------------------------------------
ALTER TABLE postbus_integrations
  ADD COLUMN IF NOT EXISTS order_automation jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS merchant_api_base_url text,
  ADD COLUMN IF NOT EXISTS merchant_api_key_encrypted text,
  ADD COLUMN IF NOT EXISTS merchant_api_last_tested_at timestamptz,
  ADD COLUMN IF NOT EXISTS merchant_api_last_test_result text,
  ADD COLUMN IF NOT EXISTS merchant_api_scopes text[] NOT NULL DEFAULT '{}';

COMMENT ON COLUMN postbus_integrations.order_automation IS
  'Order & Shipping Automation switches and defaults. Parsed by src/lib/orders/settings.ts; missing keys mean OFF.';
COMMENT ON COLUMN postbus_integrations.merchant_api_key_encrypted IS
  'PostBus Merchant API v1 key (pb_live_…), encrypted in app code. Never returned to clients or the AI model.';

-- ------------------------------------------------------------
-- 2. Orders: source + independent sub-statuses
-- ------------------------------------------------------------
ALTER TABLE whatsapp_commerce_orders
  ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'meta_cart',
  ADD COLUMN IF NOT EXISTS confirmation_status text,
  ADD COLUMN IF NOT EXISTS address_status text,
  ADD COLUMN IF NOT EXISTS payment_mode text,
  ADD COLUMN IF NOT EXISTS payment_status text,
  ADD COLUMN IF NOT EXISTS postbus_sync_status text,
  ADD COLUMN IF NOT EXISTS fulfillment_status text,
  ADD COLUMN IF NOT EXISTS amount_paid_paise integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS cod_amount_paise integer,
  ADD COLUMN IF NOT EXISTS discount_paise integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS current_address_id uuid,
  ADD COLUMN IF NOT EXISTS hold_reason text,
  ADD COLUMN IF NOT EXISTS order_confirmed_at timestamptz,
  ADD COLUMN IF NOT EXISTS order_confirmed_by text,
  ADD COLUMN IF NOT EXISTS customer_language text,
  ADD COLUMN IF NOT EXISTS postbus_order_id text,
  ADD COLUMN IF NOT EXISTS postbus_order_number text,
  ADD COLUMN IF NOT EXISTS postbus_shipment_id text,
  ADD COLUMN IF NOT EXISTS postbus_status text,
  ADD COLUMN IF NOT EXISTS awb text,
  ADD COLUMN IF NOT EXISTS tracking_url text,
  ADD COLUMN IF NOT EXISTS postbus_synced_at timestamptz,
  ADD COLUMN IF NOT EXISTS booked_at timestamptz,
  ADD COLUMN IF NOT EXISTS delivered_at timestamptz;

ALTER TABLE whatsapp_commerce_orders
  ADD COLUMN IF NOT EXISTS confirmation_requested_at timestamptz;

-- Slice 4: which address version PostBus has (a newer confirmed one → PATCH).
ALTER TABLE whatsapp_commerce_orders
  ADD COLUMN IF NOT EXISTS postbus_synced_address_id uuid;

-- Tracking poller cursor (GET /orders?updated_since=...).
ALTER TABLE postbus_integrations
  ADD COLUMN IF NOT EXISTS order_sync_cursor timestamptz,
  ADD COLUMN IF NOT EXISTS order_sync_polled_at timestamptz;

-- Automation orders use legacy status 'automation' so the Meta-cart
-- checkout queries (which look for status = 'pending') never see them.
ALTER TABLE whatsapp_commerce_orders
  DROP CONSTRAINT IF EXISTS whatsapp_commerce_orders_status_check;
ALTER TABLE whatsapp_commerce_orders
  ADD CONSTRAINT whatsapp_commerce_orders_status_check
  CHECK (status IN (
    'pending',
    'processing',
    'partially_shipped',
    'shipped',
    'completed',
    'canceled',
    'automation'
  ));

DO $$ BEGIN
  ALTER TABLE whatsapp_commerce_orders ADD CONSTRAINT whatsapp_commerce_orders_source_check
    CHECK (source IN ('meta_cart', 'ai_detected', 'manual'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE whatsapp_commerce_orders ADD CONSTRAINT whatsapp_commerce_orders_confirmation_status_check
    CHECK (confirmation_status IS NULL OR confirmation_status IN (
      'draft', 'awaiting_confirmation', 'confirmed', 'cancelled'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE whatsapp_commerce_orders ADD CONSTRAINT whatsapp_commerce_orders_address_status_check
    CHECK (address_status IS NULL OR address_status IN (
      'missing', 'collecting', 'validation_required', 'valid',
      'awaiting_confirmation', 'confirmed'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE whatsapp_commerce_orders ADD CONSTRAINT whatsapp_commerce_orders_payment_mode_check
    CHECK (payment_mode IS NULL OR payment_mode IN ('cod', 'prepaid', 'partial'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE whatsapp_commerce_orders ADD CONSTRAINT whatsapp_commerce_orders_payment_status_check
    CHECK (payment_status IS NULL OR payment_status IN (
      'pending', 'cod', 'partial', 'paid', 'failed', 'refunded'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE whatsapp_commerce_orders ADD CONSTRAINT whatsapp_commerce_orders_postbus_sync_status_check
    CHECK (postbus_sync_status IS NULL OR postbus_sync_status IN (
      'not_synced', 'syncing', 'synced', 'failed'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE whatsapp_commerce_orders ADD CONSTRAINT whatsapp_commerce_orders_fulfillment_status_check
    CHECK (fulfillment_status IS NULL OR fulfillment_status IN (
      'not_ready', 'on_hold', 'ready_to_ship', 'queued', 'booking', 'booked',
      'booking_failed', 'shipped', 'in_transit', 'out_for_delivery',
      'delivered', 'ndr', 'rto', 'cancelled'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE whatsapp_commerce_orders ADD CONSTRAINT whatsapp_commerce_orders_amounts_check
    CHECK (amount_paid_paise >= 0 AND discount_paise >= 0
      AND (cod_amount_paise IS NULL OR cod_amount_paise >= 0));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- One PostBus order per Vachat order, per workspace.
CREATE UNIQUE INDEX IF NOT EXISTS whatsapp_commerce_orders_postbus_order_key
  ON whatsapp_commerce_orders (account_id, postbus_order_id)
  WHERE postbus_order_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS whatsapp_commerce_orders_automation_idx
  ON whatsapp_commerce_orders (account_id, fulfillment_status, updated_at DESC)
  WHERE source <> 'meta_cart';

-- ------------------------------------------------------------
-- 3. Versioned order addresses
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS commerce_order_addresses (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id          uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  order_id            uuid NOT NULL REFERENCES whatsapp_commerce_orders(id) ON DELETE CASCADE,
  contact_id          uuid REFERENCES contacts(id) ON DELETE SET NULL,
  version             integer NOT NULL CHECK (version >= 1),
  receiver_name       text,
  mobile              text,
  alternate_mobile    text,
  house               text,
  street              text,
  landmark            text,
  post_office         text,
  city                text,
  district            text,
  state               text,
  pincode             text,
  country             text NOT NULL DEFAULT 'IN',
  source              text NOT NULL DEFAULT 'conversation'
                        CHECK (source IN ('conversation', 'saved_address', 'address_form', 'merchant')),
  validation          jsonb NOT NULL DEFAULT '{}'::jsonb,
  status              text NOT NULL DEFAULT 'draft'
                        CHECK (status IN ('draft', 'invalid', 'valid',
                          'awaiting_confirmation', 'confirmed', 'superseded')),
  confirm_token       text UNIQUE,
  confirmation_sent_at timestamptz,
  confirmation_wamid  text,
  confirmed_at        timestamptz,
  confirmed_wamid     text,
  created_by          uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (order_id, version)
);

CREATE INDEX IF NOT EXISTS commerce_order_addresses_order_idx
  ON commerce_order_addresses (order_id, version DESC);

DO $$ BEGIN
  ALTER TABLE whatsapp_commerce_orders ADD CONSTRAINT whatsapp_commerce_orders_current_address_fk
    FOREIGN KEY (current_address_id) REFERENCES commerce_order_addresses(id) ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

COMMENT ON TABLE commerce_order_addresses IS
  'Immutable-by-version delivery addresses. A confirm_token approves exactly one version; editing supersedes it.';

-- ------------------------------------------------------------
-- 4. Order audit log (no PII in payload)
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS commerce_order_events (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id    uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  order_id      uuid NOT NULL REFERENCES whatsapp_commerce_orders(id) ON DELETE CASCADE,
  event_type    text NOT NULL,
  actor_type    text NOT NULL CHECK (actor_type IN ('customer', 'merchant', 'ai', 'system', 'postbus')),
  actor_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  payload       jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS commerce_order_events_order_idx
  ON commerce_order_events (order_id, created_at DESC);
CREATE INDEX IF NOT EXISTS commerce_order_events_account_idx
  ON commerce_order_events (account_id, event_type, created_at DESC);

-- ------------------------------------------------------------
-- 5. PostBus operations (idempotency + retry state)
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS postbus_order_operations (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id       uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  order_id         uuid NOT NULL REFERENCES whatsapp_commerce_orders(id) ON DELETE CASCADE,
  operation        text NOT NULL CHECK (operation IN ('create_order', 'patch_order', 'book', 'refresh')),
  idempotency_key  text NOT NULL,
  status           text NOT NULL DEFAULT 'pending'
                     CHECK (status IN ('pending', 'running', 'succeeded', 'failed', 'uncertain', 'cancelled')),
  attempts         integer NOT NULL DEFAULT 0,
  next_run_at      timestamptz,
  last_error_code  text,
  last_error_message text,
  request_id       text,
  request          jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by       uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (account_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS postbus_order_operations_order_idx
  ON postbus_order_operations (order_id, created_at DESC);
CREATE INDEX IF NOT EXISTS postbus_order_operations_due_idx
  ON postbus_order_operations (next_run_at)
  WHERE status IN ('pending', 'uncertain');

-- ------------------------------------------------------------
-- 6. Address-confirmation reminders
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS commerce_order_reminders (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id    uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  order_id      uuid NOT NULL REFERENCES whatsapp_commerce_orders(id) ON DELETE CASCADE,
  address_id    uuid NOT NULL REFERENCES commerce_order_addresses(id) ON DELETE CASCADE,
  step          integer NOT NULL CHECK (step >= 0),
  due_at        timestamptz NOT NULL,
  sent_at       timestamptz,
  cancelled_at  timestamptz,
  cancel_reason text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (address_id, step)
);

CREATE INDEX IF NOT EXISTS commerce_order_reminders_due_idx
  ON commerce_order_reminders (due_at)
  WHERE sent_at IS NULL AND cancelled_at IS NULL;

-- ------------------------------------------------------------
-- 7. RLS + grants
-- ------------------------------------------------------------
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'commerce_order_addresses',
    'commerce_order_events',
    'postbus_order_operations',
    'commerce_order_reminders'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);

    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_select', t);
    EXECUTE format(
      'CREATE POLICY %I ON %I FOR SELECT USING (is_account_member(account_id))',
      t || '_select', t);

    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_insert', t);
    EXECUTE format(
      'CREATE POLICY %I ON %I FOR INSERT WITH CHECK (is_account_member(account_id, ''admin''))',
      t || '_insert', t);

    EXECUTE format('GRANT SELECT, INSERT ON TABLE %I TO authenticated', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE %I TO service_role', t);
  END LOOP;
END $$;

-- The audit log is append-only for users: no UPDATE/DELETE policies.
-- The other three can be updated by admins (merchant actions).
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'commerce_order_addresses',
    'postbus_order_operations',
    'commerce_order_reminders'
  ] LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_update', t);
    EXECUTE format(
      'CREATE POLICY %I ON %I FOR UPDATE USING (is_account_member(account_id, ''admin'')) WITH CHECK (is_account_member(account_id, ''admin''))',
      t || '_update', t);
    EXECUTE format('GRANT UPDATE ON TABLE %I TO authenticated', t);
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION public.touch_updated_at_118()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS commerce_order_addresses_updated_at ON commerce_order_addresses;
CREATE TRIGGER commerce_order_addresses_updated_at
  BEFORE UPDATE ON commerce_order_addresses
  FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at_118();

DROP TRIGGER IF EXISTS postbus_order_operations_updated_at ON postbus_order_operations;
CREATE TRIGGER postbus_order_operations_updated_at
  BEFORE UPDATE ON postbus_order_operations
  FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at_118();

-- ------------------------------------------------------------
-- 8. Dashboard: Orders & Shipping metrics (slice 5)
-- SECURITY INVOKER, so RLS still limits rows to the caller's workspace.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.order_automation_metrics(
  p_account_id uuid,
  p_from timestamptz,
  p_to timestamptz
)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  WITH o AS (
    SELECT id, source, confirmation_status, address_status, postbus_order_id, fulfillment_status
    FROM whatsapp_commerce_orders
    WHERE account_id = p_account_id
      AND status = 'automation'
      AND created_at >= p_from
      AND created_at < p_to
  ),
  booked AS (
    SELECT DISTINCT ON (op.order_id) op.order_id, (op.created_by IS NULL) AS automatic
    FROM postbus_order_operations op
    JOIN o ON o.id = op.order_id
    WHERE op.account_id = p_account_id
      AND op.operation = 'book'
      AND op.status = 'succeeded'
      AND o.fulfillment_status IN ('booked', 'shipped', 'in_transit', 'out_for_delivery', 'delivered', 'ndr', 'rto')
    ORDER BY op.order_id, op.updated_at DESC
  ),
  sent AS (
    SELECT a.confirmation_sent_at, a.confirmed_at
    FROM commerce_order_addresses a
    JOIN o ON o.id = a.order_id
    WHERE a.account_id = p_account_id
      AND a.confirmation_sent_at IS NOT NULL
  )
  SELECT jsonb_build_object(
    'total_orders',            (SELECT count(*) FROM o),
    'detected',                (SELECT count(*) FROM o WHERE source = 'ai_detected'),
    'created_manually',        (SELECT count(*) FROM o WHERE source = 'manual'),
    'confirmed',               (SELECT count(*) FROM o WHERE confirmation_status = 'confirmed'),
    'addresses_pending',       (SELECT count(*) FROM o WHERE confirmation_status = 'confirmed' AND address_status IS DISTINCT FROM 'confirmed'),
    'addresses_confirmed',     (SELECT count(*) FROM o WHERE address_status = 'confirmed'),
    'synced',                  (SELECT count(*) FROM o WHERE postbus_order_id IS NOT NULL),
    'fulfilled_auto',          (SELECT count(*) FROM booked WHERE automatic),
    'fulfilled_manual',        (SELECT count(*) FROM booked WHERE NOT automatic),
    'booking_failed',          (SELECT count(*) FROM o WHERE fulfillment_status = 'booking_failed'),
    'delivered',               (SELECT count(*) FROM o WHERE fulfillment_status = 'delivered'),
    'ndr',                     (SELECT count(*) FROM o WHERE fulfillment_status = 'ndr'),
    'rto',                     (SELECT count(*) FROM o WHERE fulfillment_status = 'rto'),
    'confirmations_sent',      (SELECT count(*) FROM sent),
    'confirmations_confirmed', (SELECT count(*) FROM sent WHERE confirmed_at IS NOT NULL),
    'avg_confirmation_seconds',(SELECT round(avg(extract(epoch FROM confirmed_at - confirmation_sent_at)))
                                  FROM sent WHERE confirmed_at IS NOT NULL)
  );
$$;

REVOKE ALL ON FUNCTION public.order_automation_metrics(uuid, timestamptz, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.order_automation_metrics(uuid, timestamptz, timestamptz) TO authenticated;
