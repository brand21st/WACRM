-- ============================================================
-- 120_integration_outbox.sql — durable partner event delivery
--
-- Additive only. Existing webhook_endpoints, engage_connections,
-- and the synchronous message.received / message.status_updated /
-- conversation.created path are unchanged.
--
-- Flow submissions and other versioned integration events are
-- inserted here in the same transaction that accepts them, then a
-- BullMQ worker delivers them. Postgres is the source of truth if
-- Redis or the worker restarts.
-- ============================================================

ALTER TABLE engage_connections
  ADD COLUMN IF NOT EXISTS id uuid DEFAULT gen_random_uuid();

UPDATE engage_connections
SET id = gen_random_uuid()
WHERE id IS NULL;

ALTER TABLE engage_connections
  ALTER COLUMN id SET NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS engage_connections_id_key
  ON engage_connections (id);

CREATE TABLE IF NOT EXISTS integration_flow_submissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  flow_run_id uuid REFERENCES flow_runs(id) ON DELETE SET NULL,
  node_key text NOT NULL,
  idempotency_key text NOT NULL,
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (account_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS integration_flow_submissions_account_created_idx
  ON integration_flow_submissions (account_id, created_at DESC);

CREATE TABLE IF NOT EXISTS integration_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  integration_id uuid NOT NULL,
  endpoint_kind text NOT NULL CHECK (endpoint_kind IN ('webhook_endpoint', 'engage_connection')),
  endpoint_id uuid NOT NULL,
  event_type text NOT NULL,
  schema_version integer NOT NULL DEFAULT 1 CHECK (schema_version >= 1),
  occurred_at timestamptz NOT NULL DEFAULT now(),
  idempotency_key text NOT NULL,
  payload jsonb NOT NULL,
  flow_submission_id uuid REFERENCES integration_flow_submissions(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (
    status IN ('pending', 'processing', 'delivered', 'retry_scheduled', 'dead')
  ),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  max_attempts integer NOT NULL DEFAULT 8 CHECK (max_attempts > 0),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  locked_at timestamptz,
  lock_token uuid,
  last_error text,
  last_status_code integer,
  delivered_at timestamptz,
  dead_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (account_id, integration_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS integration_outbox_due_idx
  ON integration_outbox (next_attempt_at, id)
  WHERE status IN ('pending', 'retry_scheduled');

CREATE INDEX IF NOT EXISTS integration_outbox_stale_idx
  ON integration_outbox (locked_at)
  WHERE status = 'processing';

CREATE INDEX IF NOT EXISTS integration_outbox_account_created_idx
  ON integration_outbox (account_id, created_at DESC);

CREATE TABLE IF NOT EXISTS integration_outbox_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  outbox_id uuid NOT NULL REFERENCES integration_outbox(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  attempt integer NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('delivered', 'retry_scheduled', 'dead')),
  status_code integer,
  error_code text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS integration_outbox_attempts_outbox_idx
  ON integration_outbox_attempts (outbox_id, attempt);

ALTER TABLE integration_flow_submissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE integration_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE integration_outbox_attempts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS integration_flow_submissions_select ON integration_flow_submissions;
CREATE POLICY integration_flow_submissions_select ON integration_flow_submissions
  FOR SELECT USING (is_account_member(account_id));

DROP POLICY IF EXISTS integration_outbox_select ON integration_outbox;
CREATE POLICY integration_outbox_select ON integration_outbox
  FOR SELECT USING (is_account_member(account_id));

DROP POLICY IF EXISTS integration_outbox_attempts_select ON integration_outbox_attempts;
CREATE POLICY integration_outbox_attempts_select ON integration_outbox_attempts
  FOR SELECT USING (is_account_member(account_id));

-- Members can read their own rows. Inserts, claims, and replays go
-- through service-role functions that always take an account id.

CREATE OR REPLACE FUNCTION public.enqueue_integration_outbox(
  p_account_id uuid,
  p_event_type text,
  p_idempotency_key text,
  p_payload jsonb,
  p_occurred_at timestamptz,
  p_targets jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_target jsonb;
  v_outbox_id uuid;
  v_ids uuid[] := '{}';
BEGIN
  IF p_account_id IS NULL OR p_idempotency_key IS NULL OR btrim(p_idempotency_key) = '' THEN
    RAISE EXCEPTION 'invalid_outbox_event';
  END IF;
  IF p_event_type NOT IN (
    'flow.submitted',
    'message.queued',
    'message.sent',
    'message.delivered',
    'message.read',
    'message.failed',
    'sequence.completed',
    'sequence.failed'
  ) THEN
    RAISE EXCEPTION 'unknown_event_type';
  END IF;
  IF p_targets IS NULL OR jsonb_typeof(p_targets) <> 'array' OR jsonb_array_length(p_targets) = 0 THEN
    RETURN jsonb_build_object('outbox_ids', '[]'::jsonb);
  END IF;

  FOR v_target IN SELECT value FROM jsonb_array_elements(p_targets)
  LOOP
    IF (v_target->>'endpoint_kind') NOT IN ('webhook_endpoint', 'engage_connection') THEN
      RAISE EXCEPTION 'invalid_endpoint_kind';
    END IF;

    INSERT INTO integration_outbox (
      account_id,
      integration_id,
      endpoint_kind,
      endpoint_id,
      event_type,
      schema_version,
      occurred_at,
      idempotency_key,
      payload
    ) VALUES (
      p_account_id,
      (v_target->>'integration_id')::uuid,
      v_target->>'endpoint_kind',
      (v_target->>'endpoint_id')::uuid,
      p_event_type,
      1,
      COALESCE(p_occurred_at, now()),
      p_idempotency_key,
      COALESCE(p_payload, '{}'::jsonb)
    )
    ON CONFLICT (account_id, integration_id, idempotency_key) DO NOTHING
    RETURNING id INTO v_outbox_id;

    IF v_outbox_id IS NULL THEN
      SELECT id INTO v_outbox_id
      FROM integration_outbox
      WHERE account_id = p_account_id
        AND integration_id = (v_target->>'integration_id')::uuid
        AND idempotency_key = p_idempotency_key
        AND status IN ('pending', 'retry_scheduled');
    END IF;

    IF v_outbox_id IS NOT NULL THEN
      v_ids := array_append(v_ids, v_outbox_id);
    END IF;
    v_outbox_id := NULL;
  END LOOP;

  RETURN jsonb_build_object('outbox_ids', to_jsonb(v_ids));
END;
$$;

CREATE OR REPLACE FUNCTION public.accept_integration_flow_submission(
  p_account_id uuid,
  p_flow_run_id uuid,
  p_node_key text,
  p_idempotency_key text,
  p_payload jsonb,
  p_occurred_at timestamptz,
  p_targets jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_submission_id uuid;
  v_enqueued jsonb;
BEGIN
  IF p_targets IS NULL OR jsonb_typeof(p_targets) <> 'array' OR jsonb_array_length(p_targets) = 0 THEN
    RAISE EXCEPTION 'no_delivery_targets';
  END IF;

  INSERT INTO integration_flow_submissions (
    account_id, flow_run_id, node_key, idempotency_key, payload, created_at
  ) VALUES (
    p_account_id,
    p_flow_run_id,
    p_node_key,
    p_idempotency_key,
    COALESCE(p_payload, '{}'::jsonb),
    COALESCE(p_occurred_at, now())
  )
  ON CONFLICT (account_id, idempotency_key) DO NOTHING
  RETURNING id INTO v_submission_id;

  IF v_submission_id IS NULL THEN
    SELECT id INTO v_submission_id
    FROM integration_flow_submissions
    WHERE account_id = p_account_id
      AND idempotency_key = p_idempotency_key;
  END IF;

  v_enqueued := public.enqueue_integration_outbox(
    p_account_id,
    'flow.submitted',
    p_idempotency_key,
    COALESCE(p_payload, '{}'::jsonb),
    p_occurred_at,
    p_targets
  );

  UPDATE integration_outbox
  SET flow_submission_id = v_submission_id
  WHERE account_id = p_account_id
    AND idempotency_key = p_idempotency_key
    AND flow_submission_id IS NULL;

  RETURN jsonb_build_object(
    'submission_id', v_submission_id,
    'outbox_ids', COALESCE(v_enqueued->'outbox_ids', '[]'::jsonb)
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.claim_integration_outbox(
  p_id uuid,
  p_lock_token uuid,
  p_stale_seconds int
)
RETURNS SETOF integration_outbox
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  RETURN QUERY
  UPDATE integration_outbox
  SET status = 'processing',
      locked_at = now(),
      lock_token = p_lock_token,
      attempt_count = attempt_count + 1,
      updated_at = now()
  WHERE id = p_id
    AND (
      (status IN ('pending', 'retry_scheduled') AND next_attempt_at <= now())
      OR (
        status = 'processing'
        AND locked_at < now() - make_interval(secs => GREATEST(p_stale_seconds, 30))
      )
    )
  RETURNING *;
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_integration_outbox(
  p_id uuid,
  p_lock_token uuid,
  p_status_code int
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row integration_outbox%ROWTYPE;
BEGIN
  UPDATE integration_outbox
  SET status = 'delivered',
      delivered_at = now(),
      last_status_code = p_status_code,
      last_error = NULL,
      locked_at = NULL,
      lock_token = NULL,
      updated_at = now()
  WHERE id = p_id
    AND lock_token = p_lock_token
    AND status = 'processing'
  RETURNING * INTO v_row;

  IF v_row.id IS NULL THEN
    RETURN;
  END IF;

  INSERT INTO integration_outbox_attempts (outbox_id, account_id, attempt, outcome, status_code)
  VALUES (v_row.id, v_row.account_id, v_row.attempt_count, 'delivered', p_status_code);
END;
$$;

CREATE OR REPLACE FUNCTION public.fail_integration_outbox(
  p_id uuid,
  p_lock_token uuid,
  p_error_code text,
  p_status_code int,
  p_retry_at timestamptz,
  p_dead boolean
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row integration_outbox%ROWTYPE;
  v_outcome text;
BEGIN
  v_outcome := CASE WHEN p_dead THEN 'dead' ELSE 'retry_scheduled' END;

  UPDATE integration_outbox
  SET status = v_outcome,
      next_attempt_at = CASE WHEN p_dead THEN next_attempt_at ELSE p_retry_at END,
      last_error = left(COALESCE(p_error_code, 'delivery_failed'), 200),
      last_status_code = p_status_code,
      dead_at = CASE WHEN p_dead THEN now() ELSE NULL END,
      locked_at = NULL,
      lock_token = NULL,
      updated_at = now()
  WHERE id = p_id
    AND lock_token = p_lock_token
    AND status = 'processing'
  RETURNING * INTO v_row;

  IF v_row.id IS NULL THEN
    RETURN;
  END IF;

  INSERT INTO integration_outbox_attempts (
    outbox_id, account_id, attempt, outcome, status_code, error_code
  ) VALUES (
    v_row.id, v_row.account_id, v_row.attempt_count, v_outcome, p_status_code, left(COALESCE(p_error_code, 'delivery_failed'), 200)
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.list_due_integration_outbox(p_limit int)
RETURNS TABLE (id uuid)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT integration_outbox.id
  FROM integration_outbox
  WHERE (
    status IN ('pending', 'retry_scheduled')
    AND next_attempt_at <= now()
  ) OR (
    status = 'processing'
    AND locked_at < now() - interval '90 seconds'
  )
  ORDER BY next_attempt_at
  LIMIT LEAST(GREATEST(COALESCE(p_limit, 50), 1), 200);
$$;

CREATE OR REPLACE FUNCTION public.replay_integration_outbox(
  p_account_id uuid,
  p_id uuid
)
RETURNS SETOF integration_outbox
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  RETURN QUERY
  UPDATE integration_outbox
  SET status = 'pending',
      attempt_count = 0,
      next_attempt_at = now(),
      locked_at = NULL,
      lock_token = NULL,
      dead_at = NULL,
      last_error = NULL,
      updated_at = now()
  WHERE id = p_id
    AND account_id = p_account_id
    AND status IN ('dead', 'retry_scheduled')
  RETURNING *;
END;
$$;

REVOKE ALL ON FUNCTION public.enqueue_integration_outbox(uuid, text, text, jsonb, timestamptz, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.accept_integration_flow_submission(uuid, uuid, text, text, jsonb, timestamptz, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.claim_integration_outbox(uuid, uuid, int) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.complete_integration_outbox(uuid, uuid, int) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.fail_integration_outbox(uuid, uuid, text, int, timestamptz, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.list_due_integration_outbox(int) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.replay_integration_outbox(uuid, uuid) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.enqueue_integration_outbox(uuid, text, text, jsonb, timestamptz, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.accept_integration_flow_submission(uuid, uuid, text, text, jsonb, timestamptz, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.claim_integration_outbox(uuid, uuid, int) TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_integration_outbox(uuid, uuid, int) TO service_role;
GRANT EXECUTE ON FUNCTION public.fail_integration_outbox(uuid, uuid, text, int, timestamptz, boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.list_due_integration_outbox(int) TO service_role;
GRANT EXECUTE ON FUNCTION public.replay_integration_outbox(uuid, uuid) TO service_role;
