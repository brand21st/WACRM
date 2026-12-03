import type { SupabaseClient } from '@supabase/supabase-js'

import { requestSmbAppData } from '@/lib/whatsapp/meta-api'

/** Meta's window to request contact + history sync after onboarding. */
export const COEXISTENCE_SYNC_WINDOW_MS = 24 * 60 * 60 * 1000

export interface CoexistenceSyncRow {
  coexistence_onboarded_at: string | null
  contacts_sync_requested_at: string | null
  history_sync_requested_at: string | null
}

export interface CoexistenceSyncOutcome {
  contactsRequested: boolean
  historyRequested: boolean
  errors: string[]
  windowExpired: boolean
}

export function coexistenceSyncWindowOpen(
  onboardedAt: string | null,
  now: number = Date.now(),
): boolean {
  if (!onboardedAt) return false
  const at = Date.parse(onboardedAt)
  if (Number.isNaN(at)) return false
  return now - at < COEXISTENCE_SYNC_WINDOW_MS
}

/**
 * Request the one-shot contacts and history sync for a coexistence
 * number. Each sync type is requested at most once — Meta rejects a
 * second request and only a full re-onboarding resets it — so we skip
 * whatever already has a `*_requested_at` timestamp.
 *
 * Contacts go first: the history import resolves contacts by phone,
 * and having the address-book names land first gives better names.
 */
export async function startCoexistenceSync(args: {
  db: SupabaseClient
  accountId: string
  phoneNumberId: string
  accessToken: string
  row: CoexistenceSyncRow
  now?: number
}): Promise<CoexistenceSyncOutcome> {
  const { db, accountId, phoneNumberId, accessToken, row } = args
  const now = args.now ?? Date.now()
  const outcome: CoexistenceSyncOutcome = {
    contactsRequested: Boolean(row.contacts_sync_requested_at),
    historyRequested: Boolean(row.history_sync_requested_at),
    errors: [],
    windowExpired: false,
  }

  if (!coexistenceSyncWindowOpen(row.coexistence_onboarded_at, now)) {
    outcome.windowExpired = true
    return outcome
  }

  const patch: Record<string, unknown> = {}

  if (!row.contacts_sync_requested_at) {
    try {
      const { requestId } = await requestSmbAppData({
        phoneNumberId,
        accessToken,
        syncType: 'smb_app_state_sync',
      })
      patch.contacts_sync_requested_at = new Date(now).toISOString()
      patch.contacts_sync_request_id = requestId
      outcome.contactsRequested = true
    } catch (err) {
      outcome.errors.push(
        `Contacts sync: ${err instanceof Error ? err.message : String(err)}`,
      )
    }
  }

  if (!row.history_sync_requested_at) {
    try {
      const { requestId } = await requestSmbAppData({
        phoneNumberId,
        accessToken,
        syncType: 'history',
      })
      patch.history_sync_requested_at = new Date(now).toISOString()
      patch.history_sync_request_id = requestId
      patch.history_sync_status = 'requested'
      patch.history_sync_error = null
      outcome.historyRequested = true
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      outcome.errors.push(`History sync: ${message}`)
      patch.history_sync_status = 'failed'
      patch.history_sync_error = message
    }
  }

  if (Object.keys(patch).length > 0) {
    patch.updated_at = new Date(now).toISOString()
    const { error } = await db
      .from('whatsapp_config')
      .update(patch)
      .eq('account_id', accountId)
    if (error) {
      console.error('[coexistence] failed to save sync state:', error)
      outcome.errors.push('Failed to save sync state')
    }
  }

  return outcome
}
