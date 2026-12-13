import type { SupabaseClient } from '@supabase/supabase-js';

import {
  listSubscribedWebhookTargets,
  type OutboxTarget,
} from '@/lib/integrations/outbox/publish';
import { enqueueIntegrationOutboxJob } from '@/lib/queue/enqueue';

export interface AcceptedRegistration {
  submissionId: string;
  outboxIds: string[];
}

/**
 * Persist a Flow registration and its outbox rows before the runner
 * acknowledges the node. Engage is not called here.
 */
export async function acceptTalentRegistration(
  db: SupabaseClient,
  input: {
    accountId: string;
    flowRunId: string;
    nodeKey: string;
    idempotencyKey: string;
    occurredAt: string;
    data: unknown;
  }
): Promise<AcceptedRegistration> {
  const targets = await registrationTargets(db, input.accountId);
  if (targets.length === 0) {
    throw new Error('engage_connection_missing');
  }

  const { data, error } = await db.rpc('accept_integration_flow_submission', {
    p_account_id: input.accountId,
    p_flow_run_id: input.flowRunId,
    p_node_key: input.nodeKey,
    p_idempotency_key: input.idempotencyKey,
    p_payload: input.data ?? {},
    p_occurred_at: input.occurredAt,
    p_targets: targets,
  });
  if (error) throw new Error(error.message);

  const result = (data ?? {}) as {
    submission_id?: string;
    outbox_ids?: string[];
  };
  const submissionId = result.submission_id;
  const outboxIds = Array.isArray(result.outbox_ids) ? result.outbox_ids : [];
  if (!submissionId) throw new Error('flow_submission_not_persisted');

  const queued = await Promise.all(
    outboxIds.map((id) => enqueueIntegrationOutboxJob(id, 'a0'))
  );
  if (queued.some((ok) => !ok)) {
    console.warn(
      '[flows] registration accepted but Redis enqueue was deferred',
      submissionId
    );
  }

  return { submissionId, outboxIds };
}

async function registrationTargets(
  db: SupabaseClient,
  accountId: string
): Promise<OutboxTarget[]> {
  const targets: OutboxTarget[] = [];
  const { data, error } = await db
    .from('engage_connections')
    .select('id')
    .eq('account_id', accountId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  const engageId = (data as { id?: string } | null)?.id;
  if (engageId) {
    targets.push({
      integration_id: engageId,
      endpoint_kind: 'engage_connection',
      endpoint_id: engageId,
    });
  }
  const hooks = await listSubscribedWebhookTargets(
    db,
    accountId,
    'flow.submitted'
  );
  for (const hook of hooks) {
    if (!targets.some((target) => target.endpoint_id === hook.endpoint_id)) {
      targets.push(hook);
    }
  }
  return targets;
}
