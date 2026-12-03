import type { SupabaseClient } from '@supabase/supabase-js'

import {
  applyHistoryMediaMessage,
  importHistoryThread,
  type CoexistenceConfig,
  type HistoryImportStats,
  type HistoryThread,
} from '@/lib/whatsapp/coexistence/persist'
import type { CoexistenceMessage } from '@/lib/whatsapp/coexistence/message-content'

/** Meta error code: the business declined to share chat history. */
export const HISTORY_DECLINED_CODE = 2593109

export interface HistoryWebhookValue {
  metadata?: { display_phone_number?: string; phone_number_id?: string }
  history?: Array<{
    metadata?: { phase?: number; chunk_order?: number; progress?: number }
    threads?: HistoryThread[]
    errors?: Array<{ code?: number; title?: string; message?: string }>
  }>
  /** Follow-up webhook with content for an earlier media_placeholder. */
  messages?: CoexistenceMessage[]
}

export function historyDeclined(value: HistoryWebhookValue): boolean {
  return (value.history ?? []).some((h) =>
    (h.errors ?? []).some((e) => e.code === HISTORY_DECLINED_CODE),
  )
}

function chunkMeta(value: HistoryWebhookValue) {
  const meta = value.history?.[0]?.metadata
  return {
    phase: typeof meta?.phase === 'number' ? meta.phase : null,
    chunk_order: typeof meta?.chunk_order === 'number' ? meta.chunk_order : null,
    progress: typeof meta?.progress === 'number' ? meta.progress : null,
  }
}

/**
 * Store a history webhook before importing it. Meta warns a single
 * webhook can describe thousands of messages, so the webhook request
 * only captures the payload; `processHistoryChunk` does the work.
 * Returns the chunk id, or null when nothing needs importing.
 */
export async function captureHistoryChunk(args: {
  db: SupabaseClient
  config: CoexistenceConfig
  value: HistoryWebhookValue
}): Promise<string | null> {
  const { db, config, value } = args

  if (historyDeclined(value)) {
    await db
      .from('whatsapp_config')
      .update({
        history_sync_status: 'declined',
        history_sync_error: null,
        updated_at: new Date().toISOString(),
      })
      .eq('account_id', config.account_id)
    return null
  }

  const meta = chunkMeta(value)
  const { data, error } = await db
    .from('whatsapp_history_chunks')
    .insert({
      account_id: config.account_id,
      phone_number_id: config.phone_number_id,
      ...meta,
      payload: value,
    })
    .select('id')
    .single()
  if (error || !data) {
    throw new Error(`history chunk capture failed: ${error?.message ?? 'no row'}`)
  }

  await db
    .from('whatsapp_config')
    .update({
      history_sync_status: 'in_progress',
      updated_at: new Date().toISOString(),
    })
    .eq('account_id', config.account_id)
    .in('history_sync_status', ['requested', 'in_progress'])

  return data.id as string
}

/**
 * Import one captured chunk. Safe to re-run: message upserts ignore
 * duplicates on (conversation_id, message_id).
 */
export async function processHistoryChunk(args: {
  db: SupabaseClient
  chunkId: string
}): Promise<HistoryImportStats | null> {
  const { db, chunkId } = args

  const { data: chunk, error } = await db
    .from('whatsapp_history_chunks')
    .select('id, account_id, phone_number_id, status, attempts, progress, payload')
    .eq('id', chunkId)
    .maybeSingle()
  if (error) throw new Error(`history chunk load failed: ${error.message}`)
  if (!chunk || chunk.status === 'done') return null

  await db
    .from('whatsapp_history_chunks')
    .update({ status: 'processing', attempts: (chunk.attempts ?? 0) + 1 })
    .eq('id', chunkId)

  const value = chunk.payload as HistoryWebhookValue
  const config: CoexistenceConfig = {
    account_id: chunk.account_id as string,
    phone_number_id: chunk.phone_number_id as string,
  }
  const businessPhone = value.metadata?.display_phone_number ?? ''
  const stats: HistoryImportStats = {
    threads: 0,
    inserted: 0,
    updated: 0,
    skipped: 0,
  }

  try {
    for (const entry of value.history ?? []) {
      for (const thread of entry.threads ?? []) {
        await importHistoryThread({ db, config, businessPhone, thread, stats })
      }
    }
    for (const message of value.messages ?? []) {
      await applyHistoryMediaMessage({ db, config, businessPhone, message, stats })
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    await db
      .from('whatsapp_history_chunks')
      .update({ status: 'failed', error: message })
      .eq('id', chunkId)
    throw err
  }

  await db
    .from('whatsapp_history_chunks')
    .update({
      status: 'done',
      error: null,
      processed_at: new Date().toISOString(),
    })
    .eq('id', chunkId)

  await refreshHistorySyncProgress(db, config.account_id)
  return stats
}

/**
 * Progress is the highest `progress` Meta reported. The sync is
 * complete once Meta reported 100 and no captured chunk is left.
 */
export async function refreshHistorySyncProgress(
  db: SupabaseClient,
  accountId: string,
): Promise<void> {
  const { data: top } = await db
    .from('whatsapp_history_chunks')
    .select('progress')
    .eq('account_id', accountId)
    .not('progress', 'is', null)
    .order('progress', { ascending: false })
    .limit(1)
  const progress = (top?.[0]?.progress as number | undefined) ?? null

  const { count: open } = await db
    .from('whatsapp_history_chunks')
    .select('id', { count: 'exact', head: true })
    .eq('account_id', accountId)
    .in('status', ['pending', 'processing', 'failed'])

  const complete = progress !== null && progress >= 100 && (open ?? 0) === 0
  const now = new Date().toISOString()
  await db
    .from('whatsapp_config')
    .update({
      history_sync_progress: progress,
      ...(complete
        ? { history_sync_status: 'complete', history_synced_at: now }
        : {}),
      updated_at: now,
    })
    .eq('account_id', accountId)
    .in('history_sync_status', ['requested', 'in_progress'])
}
