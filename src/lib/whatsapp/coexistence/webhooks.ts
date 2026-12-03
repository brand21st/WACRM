import type { SupabaseClient } from '@supabase/supabase-js'

import { mapPool } from '@/lib/concurrency'
import { enqueueWhatsAppHistoryImport } from '@/lib/queue/enqueue'
import {
  captureHistoryChunk,
  processHistoryChunk,
  type HistoryWebhookValue,
} from '@/lib/whatsapp/coexistence/history-import'
import type { CoexistenceMessage } from '@/lib/whatsapp/coexistence/message-content'
import {
  loadConfigByPhoneNumberId,
  persistMessageEcho,
  persistStateSyncContact,
  type StateSyncItem,
} from '@/lib/whatsapp/coexistence/persist'

export const COEXISTENCE_WEBHOOK_FIELDS = [
  'smb_message_echoes',
  'smb_app_state_sync',
  'history',
  'account_update',
] as const

export type CoexistenceWebhookField = (typeof COEXISTENCE_WEBHOOK_FIELDS)[number]

export function isCoexistenceWebhookField(
  field: string,
): field is CoexistenceWebhookField {
  return (COEXISTENCE_WEBHOOK_FIELDS as readonly string[]).includes(field)
}

interface CoexistenceChangeValue {
  metadata?: { phone_number_id?: string; display_phone_number?: string }
  message_echoes?: CoexistenceMessage[]
  state_sync?: StateSyncItem[]
  event?: string
  waba_info?: { waba_id?: string }
  disconnection_info?: { reason?: string; initiated_by?: string }
}

/** account_update events that mean the number left Cloud API. */
const DISCONNECT_EVENTS = new Set(['PARTNER_REMOVED', 'ACCOUNT_OFFBOARDED'])

export async function handleCoexistenceWebhookChange(args: {
  db: SupabaseClient
  field: CoexistenceWebhookField
  value: unknown
  /** entry.id — the WABA id for WABA-level events. */
  entryId?: string
}): Promise<void> {
  const { db, field } = args
  const value = (args.value ?? {}) as CoexistenceChangeValue

  if (field === 'account_update') {
    await handleAccountUpdate(db, value, args.entryId)
    return
  }

  const phoneNumberId = value.metadata?.phone_number_id
  if (!phoneNumberId) return
  const config = await loadConfigByPhoneNumberId(db, phoneNumberId)
  if (!config) {
    console.warn('[coexistence] no config for phone_number_id', phoneNumberId)
    return
  }

  if (field === 'smb_message_echoes') {
    for (const echo of value.message_echoes ?? []) {
      try {
        await persistMessageEcho({ db, config, echo })
      } catch (err) {
        console.error(
          '[coexistence] echo failed:',
          echo.id,
          err instanceof Error ? err.message : err,
        )
      }
    }
    return
  }

  if (field === 'smb_app_state_sync') {
    await mapPool(value.state_sync ?? [], 8, async (item) => {
      try {
        await persistStateSyncContact({ db, config, item })
      } catch (err) {
        console.error(
          '[coexistence] contact sync failed:',
          err instanceof Error ? err.message : err,
        )
      }
    })
    return
  }

  // history
  const chunkId = await captureHistoryChunk({
    db,
    config,
    value: args.value as HistoryWebhookValue,
  })
  if (!chunkId) return
  const queued = await enqueueWhatsAppHistoryImport({
    accountId: config.account_id,
    chunkId,
  })
  if (!queued) {
    // No Redis worker on this deployment: import inline. Idempotent,
    // so a Meta retry of the same webhook only re-upserts.
    await processHistoryChunk({ db, chunkId }).catch((err) =>
      console.error(
        '[coexistence] inline history import failed:',
        chunkId,
        err instanceof Error ? err.message : err,
      ),
    )
  }
}

async function handleAccountUpdate(
  db: SupabaseClient,
  value: CoexistenceChangeValue,
  entryId: string | undefined,
): Promise<void> {
  const event = value.event ?? ''
  const wabaId = value.waba_info?.waba_id ?? entryId
  if (!wabaId) return
  const now = new Date().toISOString()

  if (DISCONNECT_EVENTS.has(event)) {
    const reason = value.disconnection_info?.reason ?? event
    const { error } = await db
      .from('whatsapp_config')
      .update({
        status: 'disconnected',
        partner_removed_at: now,
        disconnection_reason: reason,
        updated_at: now,
      })
      .eq('waba_id', wabaId)
    if (error) console.error('[coexistence] account_update save failed:', error)
    else console.warn('[coexistence] WABA disconnected:', wabaId, reason)
    return
  }

  if (event === 'ACCOUNT_RECONNECTED') {
    const { error } = await db
      .from('whatsapp_config')
      .update({
        status: 'connected',
        partner_removed_at: null,
        disconnection_reason: null,
        updated_at: now,
      })
      .eq('waba_id', wabaId)
    if (error) console.error('[coexistence] account_update save failed:', error)
  }
}
