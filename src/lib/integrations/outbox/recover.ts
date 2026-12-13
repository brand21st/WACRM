import { supabaseAdmin } from '@/lib/flows/admin-client';
import { enqueueIntegrationOutboxJob } from '@/lib/queue/enqueue';

const RECOVERY_INTERVAL_MS = 15_000;

/**
 * Re-queue outbox rows whose BullMQ job was lost (worker crash, Redis
 * restart, or a publish that could not reach Redis). Claiming stays in
 * Postgres, so a duplicate job does not deliver twice.
 */
export async function recoverDueOutboxEvents(limit = 100): Promise<number> {
  const db = supabaseAdmin();
  const { data, error } = await db.rpc('list_due_integration_outbox', {
    p_limit: limit,
  });
  if (error) {
    console.error('[outbox] recovery list failed:', error.message);
    return 0;
  }
  const ids = Array.isArray(data)
    ? data
        .map((row) => (row as { id?: string }).id)
        .filter((id): id is string => typeof id === 'string')
    : [];
  const bucket = Math.floor(Date.now() / 60_000);
  let queued = 0;
  for (const id of ids) {
    const ok = await enqueueIntegrationOutboxJob(id, `r${bucket}`);
    if (ok) queued += 1;
  }
  return queued;
}

export function startIntegrationOutboxRecovery(
  intervalMs = RECOVERY_INTERVAL_MS
): () => void {
  const tick = () => {
    void recoverDueOutboxEvents().catch((err) => {
      console.error(
        '[outbox] recovery failed:',
        err instanceof Error ? err.message : err
      );
    });
  };
  tick();
  const timer = setInterval(tick, intervalMs);
  timer.unref?.();
  return () => clearInterval(timer);
}
