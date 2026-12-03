import { supabaseAdmin } from '@/lib/ai/admin-client';
import type { WhatsAppHistoryImportJob } from '@/lib/queue/jobs';
import { processHistoryChunk } from '@/lib/whatsapp/coexistence/history-import';

/** Import one captured WhatsApp Business app history chunk. */
export async function processWhatsAppHistoryImport(
  job: WhatsAppHistoryImportJob
): Promise<void> {
  const stats = await processHistoryChunk({
    db: supabaseAdmin(),
    chunkId: job.chunkId,
  });
  if (stats) {
    console.info(
      `[history-import] account ${job.accountId} chunk ${job.chunkId}:`,
      stats
    );
  }
}
