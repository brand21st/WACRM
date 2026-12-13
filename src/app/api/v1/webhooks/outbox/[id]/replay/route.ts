import { requireApiKey } from '@/lib/auth/api-context';
import { fail, ok, toApiErrorResponse } from '@/lib/api/v1/respond';
import { replayIntegrationOutboxEvent } from '@/lib/integrations/outbox/replay';

/**
 * POST /api/v1/webhooks/outbox/{id}/replay
 * Scope: webhooks:manage
 *
 * Re-queues a dead or retry-scheduled integration event for this account.
 * Delivered events are left alone. The response never includes secrets.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await requireApiKey(request, 'webhooks:manage');
    const { id } = await params;
    const replayed = await replayIntegrationOutboxEvent(
      ctx.supabase,
      ctx.accountId,
      id
    );
    if (!replayed) {
      return fail('not_found', 'Outbox event not found', 404);
    }
    return ok({
      id: replayed.id,
      event: replayed.event_type,
      status: replayed.status,
    });
  } catch (err) {
    return toApiErrorResponse(err);
  }
}
