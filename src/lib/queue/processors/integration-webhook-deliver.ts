import type { IntegrationWebhookDeliverJob } from '@/lib/queue/jobs';
import { processIntegrationOutboxJob } from '@/lib/integrations/outbox/process';

export async function processIntegrationWebhookDeliver(
  data: IntegrationWebhookDeliverJob
): Promise<void> {
  await processIntegrationOutboxJob(data.outboxId);
}
