import { randomUUID } from 'node:crypto';

import type { SupabaseClient } from '@supabase/supabase-js';

import { supabaseAdmin } from '@/lib/flows/admin-client';
import { enqueueIntegrationOutboxJob } from '@/lib/queue/enqueue';
import { decrypt } from '@/lib/whatsapp/encryption';
import { MAX_CONSECUTIVE_FAILURES } from '@/lib/webhooks/deliver';
import { buildSignatureHeader } from '@/lib/webhooks/sign';
import { isDeliverableUrl } from '@/lib/webhooks/ssrf';
import {
  classifyHttpStatus,
  isDeadLetter,
  OUTBOX_STALE_LOCK_SECONDS,
  retryDelayMs,
} from '@/lib/integrations/outbox/backoff';
import {
  buildIntegrationEventBody,
  type IntegrationEventEnvelope,
} from '@/lib/integrations/outbox/envelope';

export const OUTBOX_DELIVERY_TIMEOUT_MS = 10_000;

export interface OutboxRow {
  id: string;
  account_id: string;
  integration_id: string;
  endpoint_kind: 'webhook_endpoint' | 'engage_connection';
  endpoint_id: string;
  event_type: string;
  schema_version: number;
  occurred_at: string;
  payload: unknown;
  attempt_count: number;
  max_attempts: number;
}

export interface ProcessOutboxDeps {
  db?: SupabaseClient;
  fetchImpl?: typeof fetch;
  now?: () => number;
  random?: () => number;
}

type TerminalCode =
  | 'endpoint_missing'
  | 'decrypt_failed'
  | 'ssrf_refused'
  | 'http_client_error';

export async function processIntegrationOutboxJob(
  outboxId: string,
  deps: ProcessOutboxDeps = {}
): Promise<'delivered' | 'retry_scheduled' | 'dead' | 'skipped'> {
  const db = deps.db ?? supabaseAdmin();
  const lockToken = randomUUID();
  const { data, error } = await db.rpc('claim_integration_outbox', {
    p_id: outboxId,
    p_lock_token: lockToken,
    p_stale_seconds: OUTBOX_STALE_LOCK_SECONDS,
  });
  if (error) throw new Error(error.message);
  const row = firstRow<OutboxRow>(data);
  if (!row) return 'skipped';

  const destination = await loadDestination(db, row);
  if ('terminal' in destination) {
    await failRow(db, row, lockToken, destination.terminal, null, true, deps);
    return 'dead';
  }

  const envelope: IntegrationEventEnvelope = {
    id: row.id,
    event: row.event_type,
    schema_version: row.schema_version,
    occurred_at: row.occurred_at,
    account_id: row.account_id,
    integration_id: row.integration_id,
    data: row.payload,
  };
  const rawBody = buildIntegrationEventBody(envelope);
  const timestampSeconds = Math.floor((deps.now?.() ?? Date.now()) / 1000);
  const signature = buildSignatureHeader(
    rawBody,
    destination.secret,
    timestampSeconds
  );

  if (!(await isDeliverableUrl(destination.url))) {
    await failRow(db, row, lockToken, 'ssrf_refused', null, true, deps);
    return 'dead';
  }

  const fetchImpl = deps.fetchImpl ?? fetch;
  let status = 0;
  let errorCode = 'network_error';
  try {
    const res = await fetchImpl(destination.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Wacrm-Event': row.event_type,
        'X-Wacrm-Webhook-Id': row.endpoint_id,
        'X-Wacrm-Signature': signature,
        'engage-signature': signature,
      },
      body: rawBody,
      redirect: 'manual',
      signal: AbortSignal.timeout(OUTBOX_DELIVERY_TIMEOUT_MS),
    });
    status = res.status;
    if (status >= 300 && status < 400) {
      errorCode = 'redirect_refused';
    }
  } catch {
    status = 0;
    errorCode = 'network_error';
  }

  if (status > 0 && status < 300) {
    await succeedRow(db, row, lockToken, status);
    return 'delivered';
  }
  if (status > 0) {
    const kind = classifyHttpStatus(status);
    if (kind === 'delivered') {
      await succeedRow(db, row, lockToken, status);
      return 'delivered';
    }
    const terminal = kind === 'terminal';
    await failRow(
      db,
      row,
      lockToken,
      terminal ? 'http_client_error' : `http_${status}`,
      status,
      terminal,
      deps
    );
    return terminal || isDeadLetter(row.attempt_count, row.max_attempts)
      ? 'dead'
      : 'retry_scheduled';
  }

  await failRow(db, row, lockToken, errorCode, null, false, deps);
  return isDeadLetter(row.attempt_count, row.max_attempts)
    ? 'dead'
    : 'retry_scheduled';
}

async function succeedRow(
  db: SupabaseClient,
  row: OutboxRow,
  lockToken: string,
  status: number
): Promise<void> {
  const { error } = await db.rpc('complete_integration_outbox', {
    p_id: row.id,
    p_lock_token: lockToken,
    p_status_code: status,
  });
  if (error) throw new Error(error.message);
  if (row.endpoint_kind === 'webhook_endpoint') {
    await db
      .from('webhook_endpoints')
      .update({
        failure_count: 0,
        last_delivery_at: new Date().toISOString(),
      })
      .eq('id', row.endpoint_id)
      .eq('account_id', row.account_id);
  }
}

async function failRow(
  db: SupabaseClient,
  row: OutboxRow,
  lockToken: string,
  errorCode: TerminalCode | string,
  statusCode: number | null,
  forceDead: boolean,
  deps: ProcessOutboxDeps
): Promise<void> {
  const dead = forceDead || isDeadLetter(row.attempt_count, row.max_attempts);
  const delay = retryDelayMs(row.attempt_count, deps.random?.() ?? Math.random());
  const retryAt = new Date(
    (deps.now?.() ?? Date.now()) + delay
  ).toISOString();
  const { error } = await db.rpc('fail_integration_outbox', {
    p_id: row.id,
    p_lock_token: lockToken,
    p_error_code: errorCode,
    p_status_code: statusCode,
    p_retry_at: retryAt,
    p_dead: dead,
  });
  if (error) throw new Error(error.message);
  if (!dead) {
    await enqueueIntegrationOutboxJob(row.id, `a${row.attempt_count}`, delay);
    return;
  }
  if (row.endpoint_kind !== 'webhook_endpoint') return;
  const { error: failureError } = await db.rpc('record_webhook_failure', {
    endpoint_id: row.endpoint_id,
    max_failures: MAX_CONSECUTIVE_FAILURES,
  });
  if (failureError) {
    console.error(
      '[outbox] endpoint failure count failed:',
      failureError.message
    );
  }
}

async function loadDestination(
  db: SupabaseClient,
  row: OutboxRow
): Promise<{ url: string; secret: string } | { terminal: TerminalCode }> {
  if (row.endpoint_kind === 'webhook_endpoint') {
    const { data, error } = await db
      .from('webhook_endpoints')
      .select('url, secret, is_active')
      .eq('id', row.endpoint_id)
      .eq('account_id', row.account_id)
      .maybeSingle();
    if (error || !data || data.is_active === false) {
      return { terminal: 'endpoint_missing' };
    }
    const endpoint = data as { url: string; secret: string };
    try {
      return { url: endpoint.url, secret: decrypt(endpoint.secret) };
    } catch {
      return { terminal: 'decrypt_failed' };
    }
  }

  const { data, error } = await db
    .from('engage_connections')
    .select('webhook_url, webhook_secret_encrypted')
    .eq('id', row.endpoint_id)
    .eq('account_id', row.account_id)
    .maybeSingle();
  if (error || !data) return { terminal: 'endpoint_missing' };
  const endpoint = data as {
    webhook_url: string;
    webhook_secret_encrypted: string;
  };
  try {
    return {
      url: endpoint.webhook_url,
      secret: decrypt(endpoint.webhook_secret_encrypted),
    };
  } catch {
    return { terminal: 'decrypt_failed' };
  }
}

function firstRow<T>(data: unknown): T | null {
  if (Array.isArray(data)) return (data[0] as T | undefined) ?? null;
  if (data && typeof data === 'object') return data as T;
  return null;
}
