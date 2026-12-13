import type { SupabaseClient } from '@supabase/supabase-js';

import { enqueueIntegrationOutboxJob } from '@/lib/queue/enqueue';

export interface ReplayedOutboxEvent {
  id: string;
  account_id: string;
  event_type: string;
  status: string;
}

/**
 * Manual replay for a dead or waiting event. The account id comes from
 * the API key, so a foreign id is a no-op rather than a cross-tenant write.
 * The event id is unchanged, so receivers can dedupe the replay.
 */
export async function replayIntegrationOutboxEvent(
  db: SupabaseClient,
  accountId: string,
  outboxId: string
): Promise<ReplayedOutboxEvent | null> {
  const { data, error } = await db.rpc('replay_integration_outbox', {
    p_account_id: accountId,
    p_id: outboxId,
  });
  if (error) throw new Error(error.message);
  const row = Array.isArray(data) ? data[0] : data;
  if (!row || typeof row !== 'object') return null;
  const event = row as ReplayedOutboxEvent;
  if (!event.id) return null;
  await enqueueIntegrationOutboxJob(event.id, `replay-${Date.now()}`);
  return {
    id: event.id,
    account_id: event.account_id,
    event_type: event.event_type,
    status: 'pending',
  };
}
