/**
 * Route a WhatsApp `messages` webhook change to the right Vachat
 * connection (tenant + number).
 *
 * Inputs Meta gives us:
 *   entry[].id                  — the Messaging account (existing WABA ID)
 *                                 the app is subscribed through
 *   value.metadata.phone_number_id — the business number that received
 *                                 the message / sent the message whose
 *                                 status this is
 *
 * Rules:
 *   * The connection is chosen by phone_number_id — never "the first
 *     number under the account". Two numbers under one Messaging
 *     account resolve to their own rows and their own inboxes.
 *   * phone_number_id is UNIQUE on whatsapp_config, so at most one
 *     tenant owns a number. Duplicate rows (pre-013 data) are dropped
 *     loudly rather than guessed.
 *   * Tenant isolation across Messaging accounts: if the event arrived
 *     through a Messaging account that is linked to the number's tenant,
 *     route it. If it arrived through a Messaging account that belongs
 *     to a DIFFERENT tenant on this instance, drop it — that tenant's
 *     authorization must not deliver into another tenant's inbox. If
 *     the Messaging account is unknown to every tenant (legacy row with
 *     a missing or mistyped WABA ID), route by number as before and
 *     record a diagnostic, so existing working integrations keep
 *     working.
 */

import type { SupabaseClient } from '@supabase/supabase-js'
import { isMissingSchemaError } from '@/lib/whatsapp/messaging-accounts'

export interface WebhookConfigRow {
  id: string
  account_id: string
  user_id: string
  phone_number_id: string
  waba_id?: string | null
  access_token: string
  mirror_inbound_media?: boolean | null
  [key: string]: unknown
}

export type WebhookConnectionResolution =
  | { ok: true; config: WebhookConfigRow; messagingAccountKnown: boolean }
  | {
      ok: false
      reason: 'no_config' | 'duplicate_config' | 'foreign_messaging_account' | 'db_error'
      detail?: string
      config?: WebhookConfigRow
    }

async function linkedMessagingAccounts(
  db: SupabaseClient,
  config: WebhookConfigRow,
): Promise<Set<string>> {
  const ids = new Set<string>()
  if (config.waba_id && String(config.waba_id).trim()) ids.add(String(config.waba_id).trim())
  const { data, error } = await db
    .from('whatsapp_messaging_accounts')
    .select('messaging_account_id')
    .eq('whatsapp_config_id', config.id)
  if (error) {
    if (!isMissingSchemaError(error)) {
      console.warn('[webhook-routing] messaging account lookup failed:', error.message)
    }
    return ids
  }
  for (const r of (data ?? []) as { messaging_account_id: string }[]) {
    if (r.messaging_account_id) ids.add(r.messaging_account_id)
  }
  return ids
}

/** Does another tenant on this instance claim this Messaging account? */
async function claimedByOtherTenant(
  db: SupabaseClient,
  messagingAccountId: string,
  accountId: string,
): Promise<boolean> {
  const { data: cfgs, error: cfgErr } = await db
    .from('whatsapp_config')
    .select('account_id')
    .eq('waba_id', messagingAccountId)
    .neq('account_id', accountId)
    .limit(1)
  if (!cfgErr && cfgs && cfgs.length > 0) return true
  const { data: links, error: linkErr } = await db
    .from('whatsapp_messaging_accounts')
    .select('account_id')
    .eq('messaging_account_id', messagingAccountId)
    .neq('account_id', accountId)
    .limit(1)
  if (!linkErr && links && links.length > 0) return true
  return false
}

export async function resolveWebhookConnection(
  db: SupabaseClient,
  args: { phoneNumberId: string | undefined | null; entryId: string | undefined | null },
): Promise<WebhookConnectionResolution> {
  const phoneNumberId = args.phoneNumberId?.trim()
  if (!phoneNumberId) return { ok: false, reason: 'no_config', detail: 'missing metadata.phone_number_id' }

  const { data: rows, error } = await db
    .from('whatsapp_config')
    .select('*')
    .eq('phone_number_id', phoneNumberId)
  if (error) return { ok: false, reason: 'db_error', detail: error.message }
  const list = (rows ?? []) as WebhookConfigRow[]
  if (list.length === 0) return { ok: false, reason: 'no_config' }
  if (list.length > 1) {
    return {
      ok: false,
      reason: 'duplicate_config',
      detail: `${list.length} configs claim phone_number_id ${phoneNumberId}`,
    }
  }
  const config = list[0]
  const entryId = args.entryId?.trim()
  if (!entryId) return { ok: true, config, messagingAccountKnown: false }

  let linked: Set<string>
  let foreign: boolean
  try {
    linked = await linkedMessagingAccounts(db, config)
    if (linked.has(entryId)) return { ok: true, config, messagingAccountKnown: true }
    foreign = await claimedByOtherTenant(db, entryId, config.account_id)
  } catch (err) {
    // Isolation check unavailable: fall back to number-only routing
    // (pre-118 behaviour) rather than dropping customer messages.
    console.warn(
      '[webhook-routing] Messaging account check failed:',
      err instanceof Error ? err.message : err,
    )
    return { ok: true, config, messagingAccountKnown: false }
  }

  if (foreign) {
    return {
      ok: false,
      reason: 'foreign_messaging_account',
      detail: `event for ${phoneNumberId} arrived via a Messaging account linked to another tenant`,
      config,
    }
  }
  return { ok: true, config, messagingAccountKnown: false }
}

// ------------------------------------------------------------------
// Customer identity
// ------------------------------------------------------------------

export interface WebhookContact {
  profile?: { name?: string }
  wa_id?: string
  /** Business-scoped user ID (BSUID). */
  user_id?: string
}

export interface WebhookInboundIdentity {
  from?: string
  from_user_id?: string
}

/**
 * Pair each message with its sender's `contacts[]` entry by identity
 * (wa_id ↔ from, user_id ↔ from_user_id) instead of array position.
 * Falls back to the only contact when there is exactly one.
 */
export function contactForMessage(
  message: WebhookInboundIdentity,
  contacts: readonly WebhookContact[] | undefined,
): WebhookContact | null {
  const list = contacts ?? []
  const byPhone = message.from ? list.find((c) => c.wa_id && c.wa_id === message.from) : undefined
  if (byPhone) return byPhone
  const byUser = message.from_user_id
    ? list.find((c) => c.user_id && c.user_id === message.from_user_id)
    : undefined
  if (byUser) return byUser
  return list.length === 1 ? list[0] : null
}

export interface CustomerIdentity {
  /** Phone number (wa_id / from). Absent for username-only customers. */
  phone: string | null
  /** BSUID, when Meta sent one. */
  userId: string | null
  name: string
}

export function customerIdentity(
  message: WebhookInboundIdentity,
  contact: WebhookContact | null,
): CustomerIdentity {
  const phone = (message.from || contact?.wa_id || '').trim() || null
  const userId = (message.from_user_id || contact?.user_id || '').trim() || null
  return { phone, userId, name: contact?.profile?.name?.trim() || '' }
}

/**
 * Record that Vachat processed a webhook for this number. `inbound`
 * also stamps inbound_verified_at the first time. Best-effort.
 */
export async function recordWebhookSeen(
  db: SupabaseClient,
  config: Pick<WebhookConfigRow, 'id'> & { inbound_verified_at?: unknown },
  opts: { inbound: boolean },
): Promise<void> {
  const now = new Date().toISOString()
  const patch: Record<string, unknown> = { last_webhook_at: now }
  if (opts.inbound && !config.inbound_verified_at) patch.inbound_verified_at = now
  try {
    const { error } = await db.from('whatsapp_config').update(patch).eq('id', config.id)
    if (error && !isMissingSchemaError(error)) {
      console.warn('[webhook-routing] could not record webhook receipt:', error.message)
    }
    if (!error && patch.inbound_verified_at) config.inbound_verified_at = now
  } catch (err) {
    console.warn(
      '[webhook-routing] could not record webhook receipt:',
      err instanceof Error ? err.message : err,
    )
  }
}
