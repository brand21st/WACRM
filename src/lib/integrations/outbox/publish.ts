import type { SupabaseClient } from '@supabase/supabase-js';

import { enqueueIntegrationOutboxJob } from '@/lib/queue/enqueue';
import type { IntegrationOutboxEvent } from '@/lib/webhooks/events';

export type OutboxEndpointKind = 'webhook_endpoint' | 'engage_connection';

export interface OutboxTarget {
  integration_id: string;
  endpoint_kind: OutboxEndpointKind;
  endpoint_id: string;
}

interface EnqueueRpcResult {
  outbox_ids?: string[] | null;
  submission_id?: string | null;
}

function outboxIds(data: unknown): string[] {
  const row = (data ?? {}) as EnqueueRpcResult;
  return Array.isArray(row.outbox_ids)
    ? row.outbox_ids.filter((id) => typeof id === 'string' && id.length > 0)
    : [];
}

export async function listSubscribedWebhookTargets(
  db: SupabaseClient,
  accountId: string,
  eventType: IntegrationOutboxEvent
): Promise<OutboxTarget[]> {
  const { data, error } = await db
    .from('webhook_endpoints')
    .select('id')
    .eq('account_id', accountId)
    .eq('is_active', true)
    .contains('events', [eventType]);
  if (error) throw new Error(error.message);
  return ((data ?? []) as Array<{ id: string }>).map((row) => ({
    integration_id: row.id,
    endpoint_kind: 'webhook_endpoint' as const,
    endpoint_id: row.id,
  }));
}

async function wakeOutbox(ids: string[]): Promise<void> {
  await Promise.all(ids.map((id) => enqueueIntegrationOutboxJob(id, 'a0')));
}

/**
 * Insert one outbox row per target. Duplicate (account, integration,
 * idempotency key) inserts are ignored. Never throws into a caller
 * that has already done its own work — callers that must fail closed
 * use `publishIntegrationEventStrict`.
 */
export async function publishIntegrationEvent(
  db: SupabaseClient,
  input: {
    accountId: string;
    eventType: IntegrationOutboxEvent;
    idempotencyKey: string;
    data: unknown;
    occurredAt?: string;
    targets?: OutboxTarget[];
  }
): Promise<{ outboxIds: string[] }> {
  try {
    return await publishIntegrationEventStrict(db, input);
  } catch (err) {
    console.error(
      '[outbox] publish failed:',
      err instanceof Error ? err.message : err
    );
    return { outboxIds: [] };
  }
}

export async function publishIntegrationEventStrict(
  db: SupabaseClient,
  input: {
    accountId: string;
    eventType: IntegrationOutboxEvent;
    idempotencyKey: string;
    data: unknown;
    occurredAt?: string;
    targets?: OutboxTarget[];
  }
): Promise<{ outboxIds: string[] }> {
  const targets =
    input.targets ??
    (await listSubscribedWebhookTargets(db, input.accountId, input.eventType));
  if (targets.length === 0) return { outboxIds: [] };

  const { data, error } = await db.rpc('enqueue_integration_outbox', {
    p_account_id: input.accountId,
    p_event_type: input.eventType,
    p_idempotency_key: input.idempotencyKey,
    p_payload: input.data ?? {},
    p_occurred_at: input.occurredAt ?? new Date().toISOString(),
    p_targets: targets,
  });
  if (error) throw new Error(error.message);
  const ids = outboxIds(data);
  await wakeOutbox(ids);
  return { outboxIds: ids };
}
