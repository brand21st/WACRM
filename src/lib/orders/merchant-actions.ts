/**
 * Inbox actions a merchant / agent takes on an automation order.
 * Every action is scoped to the caller's workspace and audited with the
 * acting user. PostBus actions (sync / book / refresh) live in
 * `fulfillment.ts`.
 */

import type { SupabaseClient } from '@supabase/supabase-js'

import { ADDRESS_FIELDS, emptyOrderAddress, normalizeOrderAddress, type OrderAddress } from './address'
import {
  loadAutomationOrder,
  recordAddressVersion,
  recordOrderEvent,
  requestAddressConfirmation,
  resolveLanguage,
  type OrderMessenger,
  type RecordAddressResult,
  type RequestConfirmationResult,
} from './confirm'
import { confirmationCopy } from './confirm-message'
import { upsertDraftOrder, type RequestedItem, type UpsertDraftResult } from './draft'
import { loadOrderAutomationSettings } from './reminders'
import { canEditAddress, snapshotFromRow, type PaymentMode } from './state'

type Db = SupabaseClient

export async function createManualOrder(
  db: Db,
  args: {
    accountId: string
    conversationId: string
    userId: string
    items: RequestedItem[]
    paymentMode: PaymentMode
    now?: Date
  },
): Promise<UpsertDraftResult | { ok: false; reason: 'conversation_not_found' }> {
  const { data: conv, error } = await db
    .from('conversations')
    .select('id, contact_id')
    .eq('account_id', args.accountId)
    .eq('id', args.conversationId)
    .maybeSingle()
  if (error) throw error
  if (!conv?.contact_id) return { ok: false, reason: 'conversation_not_found' }

  const res = await upsertDraftOrder(db, {
    accountId: args.accountId,
    conversationId: args.conversationId,
    contactId: conv.contact_id as string,
    items: args.items,
    paymentMode: args.paymentMode,
    source: 'manual',
    actorUserId: args.userId,
  })
  if (!res.ok) return res
  // The merchant creating the order is the authorization.
  const { error: upErr } = await db
    .from('whatsapp_commerce_orders')
    .update({
      confirmation_status: 'confirmed',
      order_confirmed_at: (args.now ?? new Date()).toISOString(),
      order_confirmed_by: 'merchant',
    })
    .eq('account_id', args.accountId)
    .eq('id', res.orderId)
    .eq('confirmation_status', 'draft')
  if (upErr) throw upErr
  await recordOrderEvent(db, {
    accountId: args.accountId,
    orderId: res.orderId,
    eventType: 'order_confirmed',
    actorType: 'merchant',
    actorUserId: args.userId,
    payload: { via: 'inbox' },
  })
  return res
}

export type RequestAddressResult =
  | { ok: true }
  | { ok: false; reason: 'order_not_found' | 'address_locked' | 'no_conversation' | 'window_closed' | 'send_failed' }

/** Free-text ask for the address, in the customer's language. */
export async function requestAddress(
  db: Db,
  messenger: OrderMessenger,
  args: { accountId: string; orderId: string; userId: string; now?: Date },
): Promise<RequestAddressResult> {
  const order = await loadAutomationOrder(db, args.accountId, args.orderId)
  if (!order) return { ok: false, reason: 'order_not_found' }
  const snap = snapshotFromRow(order)!
  if (!canEditAddress(snap.fulfillment) || snap.confirmation === 'cancelled') return { ok: false, reason: 'address_locked' }
  if (!order.conversation_id) return { ok: false, reason: 'no_conversation' }
  const { data: conv } = await db
    .from('conversations')
    .select('customer_service_expires_at')
    .eq('account_id', args.accountId)
    .eq('id', order.conversation_id)
    .maybeSingle()
  const expires = conv?.customer_service_expires_at ? Date.parse(conv.customer_service_expires_at as string) : 0
  // Free text is only allowed inside WhatsApp's 24-hour window.
  if (!(expires > (args.now ?? new Date()).getTime())) return { ok: false, reason: 'window_closed' }

  const lang = await resolveLanguage(db, order)
  try {
    await messenger.sendText(order.conversation_id, confirmationCopy(lang).askAddress.replace('{ref}', order.reference_id))
  } catch {
    return { ok: false, reason: 'send_failed' }
  }
  if (snap.address === 'missing') {
    await db
      .from('whatsapp_commerce_orders')
      .update({ address_status: 'collecting' })
      .eq('account_id', args.accountId)
      .eq('id', order.id)
      .eq('address_status', 'missing')
  }
  await recordOrderEvent(db, {
    accountId: args.accountId,
    orderId: order.id,
    eventType: 'address_requested',
    actorType: 'merchant',
    actorUserId: args.userId,
  })
  return { ok: true }
}

/** Merchant-entered address → a new version, validated like any other. */
export async function editAddressAsMerchant(
  db: Db,
  args: { accountId: string; orderId: string; userId: string; address: OrderAddress },
): Promise<RecordAddressResult> {
  const settings = await loadOrderAutomationSettings(db, args.accountId)
  return recordAddressVersion(db, {
    accountId: args.accountId,
    orderId: args.orderId,
    address: normalizeOrderAddress(args.address),
    source: 'merchant',
    actorType: 'merchant',
    actorUserId: args.userId,
    settings,
    // No trusted PIN directory yet (see plan, blocker 1).
    pinLookup: null,
  })
}

/** Request or resend: each send rotates the token, so older buttons go stale. */
export async function sendAddressConfirmation(
  db: Db,
  messenger: OrderMessenger,
  args: { accountId: string; orderId: string; userId: string },
): Promise<RequestConfirmationResult> {
  const settings = await loadOrderAutomationSettings(db, args.accountId)
  return requestAddressConfirmation(db, messenger, {
    accountId: args.accountId,
    orderId: args.orderId,
    settings,
    actorType: 'merchant',
    actorUserId: args.userId,
  })
}

/** Strict parse of an address form body (strings ≤ 120 chars, known fields only). */
export function parseAddressInput(raw: unknown): OrderAddress | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const out = emptyOrderAddress()
  for (const f of ADDRESS_FIELDS) {
    const v = r[f]
    if (v == null || v === '') continue
    if (typeof v !== 'string' || v.length > 120) return null
    out[f] = v.trim() || null
  }
  return out
}
