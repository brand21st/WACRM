/**
 * Which Messaging account an outbound WhatsApp message is billed to.
 *
 * Meta's account-model evolution lets one business phone number be
 * reachable through several Messaging accounts (formerly WABAs, one per
 * partner). When the sending token can reach more than one of them on
 * the number, POST /{phone_number_id}/messages must carry
 * `messaging_account_id`; otherwise Meta may bill the wrong account or
 * reject the send. With exactly one, Meta selects it and the parameter
 * is unnecessary — so single-account numbers (every number before this
 * change) send exactly the same payload as before.
 *
 * The selection lives on whatsapp_config (migration 118):
 *   send_messaging_account_id   — put on every send when set
 *   messaging_account_ambiguous — several linked, none chosen → refuse
 *
 * Every send helper in meta-api.ts resolves through here, so new send
 * paths are covered without each caller threading the value through.
 * Callers that already hold the config row may pass it explicitly.
 */

import { createClient, type SupabaseClient } from '@supabase/supabase-js'

export interface SendRouting {
  /** Value for `messaging_account_id`, or null to let Meta select. */
  messagingAccountId: string | null
  /** True when the number has several Messaging accounts and none is chosen. */
  ambiguous: boolean
}

export class MessagingAccountAmbiguousError extends Error {
  readonly code = 'messaging_account_ambiguous'
  constructor(readonly phoneNumberId: string) {
    super(
      'This WhatsApp number is linked to more than one Messaging account and none is selected for sending. ' +
        'An admin must choose the Messaging account to bill in Settings → WhatsApp before messages can be sent.',
    )
    this.name = 'MessagingAccountAmbiguousError'
  }
}

/** Shape of the whatsapp_config columns this module reads. */
export interface SendRoutingConfigRow {
  send_messaging_account_id?: string | null
  messaging_account_ambiguous?: boolean | null
}

export function routingFromConfig(row: SendRoutingConfigRow | null | undefined): SendRouting {
  const id = row?.send_messaging_account_id?.trim() || null
  return { messagingAccountId: id, ambiguous: row?.messaging_account_ambiguous === true && !id }
}

const CACHE_TTL_MS = 60_000
const cache = new Map<string, { at: number; routing: SendRouting }>()

/** Drop cached routing (all numbers, or one) after the link set changes. */
export function invalidateSendRoutingCache(phoneNumberId?: string): void {
  if (phoneNumberId) cache.delete(phoneNumberId)
  else cache.clear()
}

let _admin: SupabaseClient | null = null
function adminClient(): SupabaseClient | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) return null
  if (!_admin) _admin = createClient(url, key)
  return _admin
}

/** Test seam: replace the lookup used when no explicit routing is given. */
let lookupOverride: ((phoneNumberId: string) => Promise<SendRouting | null>) | null = null
export function __setSendRoutingLookup(
  fn: ((phoneNumberId: string) => Promise<SendRouting | null>) | null,
): void {
  lookupOverride = fn
  cache.clear()
}

async function lookup(phoneNumberId: string): Promise<SendRouting | null> {
  if (lookupOverride) return lookupOverride(phoneNumberId)
  const db = adminClient()
  if (!db) return null
  const { data, error } = await db
    .from('whatsapp_config')
    .select('send_messaging_account_id, messaging_account_ambiguous')
    .eq('phone_number_id', phoneNumberId)
    .limit(1)
    .maybeSingle()
  if (error) {
    // Column missing (migration 118 not applied yet) or a transient DB
    // error. Fall through to the cached value, else "let Meta select",
    // which is exactly the pre-118 behaviour.
    console.warn('[send-routing] lookup failed:', error.message)
    return null
  }
  return routingFromConfig(data as SendRoutingConfigRow | null)
}

/**
 * Resolve routing for a send from `phoneNumberId`.
 *
 * `explicit`:
 *   string     — use this Messaging account
 *   null       — caller decided Meta should select (single account)
 *   undefined  — look it up (cached for 60 s)
 */
export async function resolveSendRouting(
  phoneNumberId: string,
  explicit?: string | null,
): Promise<SendRouting> {
  if (typeof explicit === 'string' && explicit.trim()) {
    return { messagingAccountId: explicit.trim(), ambiguous: false }
  }
  if (explicit === null) return { messagingAccountId: null, ambiguous: false }

  const hit = cache.get(phoneNumberId)
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.routing
  try {
    const routing = await lookup(phoneNumberId)
    if (routing) {
      cache.set(phoneNumberId, { at: Date.now(), routing })
      return routing
    }
  } catch (err) {
    console.warn(
      '[send-routing] lookup threw:',
      err instanceof Error ? err.message : String(err),
    )
  }
  // Stale knowledge beats none: never downgrade a known-ambiguous or
  // known-explicit number to "Meta picks" because of a DB blip.
  if (hit) return hit.routing
  return { messagingAccountId: null, ambiguous: false }
}

/**
 * Add `messaging_account_id` to a /messages body, or refuse the send
 * when the account to bill is ambiguous. Replaces the deprecated
 * `paid_messaging_account_id` alias if a caller still set it.
 */
export async function applySendRouting(
  phoneNumberId: string,
  body: Record<string, unknown>,
  explicit?: string | null,
): Promise<Record<string, unknown>> {
  const routing = await resolveSendRouting(phoneNumberId, explicit)
  const next: Record<string, unknown> = { ...body }
  const legacy = next.paid_messaging_account_id
  delete next.paid_messaging_account_id
  if (routing.messagingAccountId) {
    next.messaging_account_id = routing.messagingAccountId
    return next
  }
  if (typeof legacy === 'string' && legacy.trim()) {
    next.messaging_account_id = legacy.trim()
    return next
  }
  if (routing.ambiguous) throw new MessagingAccountAmbiguousError(phoneNumberId)
  return next
}
