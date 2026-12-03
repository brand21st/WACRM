/**
 * Draft orders detected in WhatsApp conversations.
 *
 * The AI proposes; this module decides. Prices, totals and product
 * identity always come from the catalog — never from the model. An
 * order becomes `confirmed` only after the backend has shown the
 * customer a summary in an earlier turn AND the customer's own latest
 * message is an explicit yes (checked here, not by the model).
 */

import { randomBytes } from 'node:crypto'

import type { SupabaseClient } from '@supabase/supabase-js'

import { lookupCatalogProduct } from '@/lib/catalog/search/lookup'
import type { CatalogProduct, CatalogVariant } from '@/lib/catalog/core/types'
import { isUniqueViolation } from '@/lib/contacts/dedupe'

import { ORDER_COLUMNS, recordOrderEvent, type AutomationOrderRow } from './confirm'
import { orderTotalPaise } from './payment'
import { canTransitionConfirmation, deriveOrderStage, snapshotFromRow, type PaymentMode } from './state'

type Db = SupabaseClient

export const MAX_ACTIVE_DRAFTS = 5
export const MAX_LINES = 20
export const MAX_QUANTITY = 99

export interface DraftLineItem {
  product_id: string
  variant_id: string
  retailer_id: string
  sku: string | null
  title: string
  variant_title: string | null
  quantity: number
  unit_price_paise: number
  currency: string
}

export interface RequestedItem {
  /** Product handle, retailer id, SKU or product id from search results. */
  product: string
  /** Variant title / option value / SKU, when the product has several. */
  variant?: string | null
  quantity: number
}

export type UnresolvedReason =
  | 'product_not_found'
  | 'variant_required'
  | 'variant_not_found'
  | 'out_of_stock'
  | 'price_unavailable'
  | 'invalid_quantity'

export interface UnresolvedItem {
  product: string
  reason: UnresolvedReason
  variant_options?: string[]
}

function norm(s: string | null | undefined): string {
  return (s ?? '').toLowerCase().replace(/\s+/g, ' ').trim()
}

function variantLabel(v: CatalogVariant): string {
  if (v.options?.length) return v.options.map((o) => o.value).join(' / ')
  return v.title
}

export function pickVariant(
  product: CatalogProduct,
  requested: string | null | undefined,
): { variant: CatalogVariant } | { error: 'variant_required' | 'variant_not_found'; options: string[] } {
  const variants = product.variants ?? []
  const options = variants.map(variantLabel)
  if (variants.length === 1 && !requested) return { variant: variants[0] }
  if (!requested) return { error: 'variant_required', options }
  const want = norm(requested)
  const exact = variants.filter(
    (v) =>
      norm(v.retailerId) === want ||
      norm(v.sku) === want ||
      norm(v.title) === want ||
      norm(variantLabel(v)) === want ||
      norm(v.id) === want,
  )
  if (exact.length === 1) return { variant: exact[0] }
  // Every requested token must appear in the variant's option values.
  const tokens = want.split(/[\s/,]+/).filter(Boolean)
  const loose = variants.filter((v) => {
    const hay = norm(`${v.title} ${variantLabel(v)}`)
    return tokens.every((t) => hay.includes(t))
  })
  if (loose.length === 1) return { variant: loose[0] }
  return { error: 'variant_not_found', options }
}

/** Resolve requested items against the catalog. Pure apart from lookups. */
export async function resolveItems(
  db: Db,
  accountId: string,
  items: RequestedItem[],
): Promise<{ lines: DraftLineItem[]; unresolved: UnresolvedItem[] }> {
  const lines: DraftLineItem[] = []
  const unresolved: UnresolvedItem[] = []
  for (const item of items.slice(0, MAX_LINES)) {
    const quantity = Math.round(Number(item.quantity))
    if (!Number.isFinite(quantity) || quantity < 1 || quantity > MAX_QUANTITY) {
      unresolved.push({ product: item.product, reason: 'invalid_quantity' })
      continue
    }
    const product = await lookupCatalogProduct(db, accountId, String(item.product ?? ''))
    if (!product || product.status === 'archived' || product.status === 'draft') {
      unresolved.push({ product: item.product, reason: 'product_not_found' })
      continue
    }
    const picked = pickVariant(product, item.variant)
    if ('error' in picked) {
      unresolved.push({ product: product.title, reason: picked.error, variant_options: picked.options.slice(0, 10) })
      continue
    }
    const v = picked.variant
    if (!v.available || (v.inventoryQuantity != null && v.inventoryQuantity <= 0)) {
      unresolved.push({ product: product.title, reason: 'out_of_stock' })
      continue
    }
    if (v.price == null || !Number.isFinite(Number(v.price)) || Number(v.price) <= 0) {
      unresolved.push({ product: product.title, reason: 'price_unavailable' })
      continue
    }
    lines.push({
      product_id: product.id,
      variant_id: v.id,
      retailer_id: v.retailerId,
      sku: v.sku,
      title: product.title,
      variant_title: product.variants.length > 1 ? variantLabel(v) : null,
      quantity,
      unit_price_paise: Math.round(Number(v.price) * 100),
      currency: (v.currency ?? product.currency ?? 'INR').toUpperCase(),
    })
  }
  return { lines, unresolved }
}

export function subtotalPaise(lines: DraftLineItem[]): number {
  return lines.reduce((sum, l) => sum + l.unit_price_paise * l.quantity, 0)
}

export function newOrderReference(): string {
  return `VC-${randomBytes(5).toString('hex').toUpperCase()}`
}

const ACTIVE_CONFIRMATION = ['draft', 'awaiting_confirmation', 'confirmed']

export async function listActiveOrders(
  db: Db,
  accountId: string,
  conversationId: string,
): Promise<Array<AutomationOrderRow & { line_items: DraftLineItem[]; total_value: number; currency: string }>> {
  const { data, error } = await db
    .from('whatsapp_commerce_orders')
    .select(`${ORDER_COLUMNS}, line_items, total_value, currency, created_at`)
    .eq('account_id', accountId)
    .eq('conversation_id', conversationId)
    .in('confirmation_status', ACTIVE_CONFIRMATION)
    .order('created_at', { ascending: false })
    .limit(10)
  if (error) throw error
  return ((data ?? []) as Array<AutomationOrderRow & { line_items: DraftLineItem[]; total_value: number; currency: string }>)
    .filter((o) => {
      const snap = snapshotFromRow(o)
      if (!snap) return false
      const stage = deriveOrderStage(snap)
      return !['delivered', 'rto', 'cancelled'].includes(stage)
    })
}

export async function loadOrderByRef(
  db: Db,
  accountId: string,
  conversationId: string,
  ref: string,
) {
  const { data, error } = await db
    .from('whatsapp_commerce_orders')
    .select(`${ORDER_COLUMNS}, line_items, total_value, currency`)
    .eq('account_id', accountId)
    .eq('conversation_id', conversationId)
    .eq('reference_id', ref.trim().toUpperCase())
    .maybeSingle()
  if (error) throw error
  const row = data as (AutomationOrderRow & { line_items: DraftLineItem[]; total_value: number; currency: string }) | null
  return row && snapshotFromRow(row) ? row : null
}

export type UpsertDraftResult =
  | { ok: true; orderRef: string; orderId: string; created: boolean; lines: DraftLineItem[]; totalPaise: number; unresolved: UnresolvedItem[] }
  | { ok: false; reason: 'nothing_resolved' | 'too_many_drafts' | 'order_not_found' | 'order_locked'; unresolved?: UnresolvedItem[] }

/**
 * Create a draft from resolved items, or replace the items of an
 * existing draft (`orderRef`). Editing items of an order the customer
 * already confirmed is refused — the merchant handles that.
 */
export async function upsertDraftOrder(
  db: Db,
  args: {
    accountId: string
    conversationId: string
    contactId: string
    orderRef?: string | null
    items: RequestedItem[]
    paymentMode?: PaymentMode | null
    language?: string | null
    /** Defaults to an AI-detected draft. */
    source?: 'ai_detected' | 'manual'
    actorUserId?: string | null
  },
): Promise<UpsertDraftResult> {
  const actor = args.source === 'manual'
    ? { actorType: 'merchant' as const, actorUserId: args.actorUserId ?? null }
    : { actorType: 'ai' as const }
  const { lines, unresolved } = await resolveItems(db, args.accountId, args.items)
  if (!lines.length) return { ok: false, reason: 'nothing_resolved', unresolved }
  const total = orderTotalPaise({ subtotalPaise: subtotalPaise(lines) })
  const currency = lines[0].currency

  if (args.orderRef) {
    const existing = await loadOrderByRef(db, args.accountId, args.conversationId, args.orderRef)
    if (!existing) return { ok: false, reason: 'order_not_found' }
    if (!['draft', 'awaiting_confirmation'].includes(existing.confirmation_status ?? '')) {
      return { ok: false, reason: 'order_locked' }
    }
    const patch: Record<string, unknown> = {
      line_items: lines,
      total_value: total,
      currency,
      // Items changed → the earlier summary no longer applies.
      confirmation_status: 'draft',
      confirmation_requested_at: null,
    }
    if (args.paymentMode) Object.assign(patch, paymentPatch(args.paymentMode))
    const { error } = await db
      .from('whatsapp_commerce_orders')
      .update(patch)
      .eq('account_id', args.accountId)
      .eq('id', existing.id)
      .in('confirmation_status', ['draft', 'awaiting_confirmation'])
    if (error) throw error
    await recordOrderEvent(db, {
      accountId: args.accountId,
      orderId: existing.id,
      eventType: 'draft_items_updated',
      ...actor,
      payload: { line_count: lines.length, total_paise: total, unresolved: unresolved.map((u) => u.reason) },
    })
    return { ok: true, orderRef: existing.reference_id, orderId: existing.id, created: false, lines, totalPaise: total, unresolved }
  }

  const active = await listActiveOrders(db, args.accountId, args.conversationId)
  if (active.filter((o) => o.confirmation_status !== 'confirmed').length >= MAX_ACTIVE_DRAFTS) {
    return { ok: false, reason: 'too_many_drafts' }
  }

  for (let attempt = 0; attempt < 3; attempt++) {
    const ref = newOrderReference()
    const { data, error } = await db
      .from('whatsapp_commerce_orders')
      .insert({
        account_id: args.accountId,
        contact_id: args.contactId,
        conversation_id: args.conversationId,
        reference_id: ref,
        status: 'automation',
        source: args.source ?? 'ai_detected',
        currency,
        total_value: total,
        line_items: lines,
        confirmation_status: 'draft',
        address_status: 'missing',
        payment_status: 'pending',
        postbus_sync_status: 'not_synced',
        fulfillment_status: 'not_ready',
        customer_language: args.language ?? null,
        ...(args.paymentMode ? paymentPatch(args.paymentMode) : {}),
      })
      .select('id, reference_id')
      .single()
    if (error) {
      if (isUniqueViolation(error)) continue
      throw error
    }
    const row = data as { id: string; reference_id: string }
    await recordOrderEvent(db, {
      accountId: args.accountId,
      orderId: row.id,
      eventType: 'draft_created',
      ...actor,
      payload: { line_count: lines.length, total_paise: total, unresolved: unresolved.map((u) => u.reason) },
    })
    return { ok: true, orderRef: row.reference_id, orderId: row.id, created: true, lines, totalPaise: total, unresolved }
  }
  throw new Error('Could not allocate an order reference')
}

/** Preferred payment method only — never marks anything as paid. */
function paymentPatch(mode: PaymentMode): Record<string, unknown> {
  return { payment_mode: mode, payment_status: mode === 'cod' ? 'cod' : 'pending' }
}

export async function setPaymentMode(
  db: Db,
  args: { accountId: string; orderId: string; mode: PaymentMode },
): Promise<void> {
  const { error } = await db
    .from('whatsapp_commerce_orders')
    .update(paymentPatch(args.mode))
    .eq('account_id', args.accountId)
    .eq('id', args.orderId)
    .in('payment_status', ['pending', 'cod'])
  if (error) throw error
}

/** Mark that the backend has shown the customer the order summary. */
export async function markConfirmationRequested(
  db: Db,
  args: { accountId: string; orderId: string; now?: Date },
): Promise<boolean> {
  const { data, error } = await db
    .from('whatsapp_commerce_orders')
    .update({
      confirmation_status: 'awaiting_confirmation',
      confirmation_requested_at: (args.now ?? new Date()).toISOString(),
    })
    .eq('account_id', args.accountId)
    .eq('id', args.orderId)
    .in('confirmation_status', ['draft', 'awaiting_confirmation'])
    .select('id')
  if (error) throw error
  if (data?.length) {
    await recordOrderEvent(db, {
      accountId: args.accountId,
      orderId: args.orderId,
      eventType: 'order_confirmation_requested',
      actorType: 'ai',
    })
  }
  return Boolean(data?.length)
}

/**
 * Explicit customer yes in the CURRENT inbound message. Deliberately
 * narrow: "yes but in red" is not a yes.
 */
const ORDER_YES = new RegExp(
  [
    String.raw`^(yes|yeah|yep|yup|ok|okay|sure|confirm|confirmed|go ahead|place (the )?order|book it|done)`,
    String.raw`|^(ശരി|അതെ|ഓക്കെ|ഓക്കേ|ഉറപ്പിക്കൂ|ഉറപ്പ്|കൺഫേം|confirm ചെയ്യൂ)`,
    String.raw`|^(ஆம்|சரி|உறுதி|ஓகே|confirm பண்ணுங்க)`,
    String.raw`|^(हाँ|हां|जी हाँ|ठीक है|कन्फर्म|ऑर्डर करो|ओके)`,
  ].join(''),
  'iu',
)

export function isOrderConfirmationYes(text: string | null | undefined): boolean {
  const t = (text ?? '').trim().replace(/[.!🙏👍✅\s]+$/u, '')
  if (!t || t.length > 40) return false
  if (/\b(but|change|instead|cancel|no|not|wait)\b/i.test(t)) return false
  return ORDER_YES.test(t) && /^[\p{L}\p{M}\s'!.,🙏👍✅]+$/u.test(t)
}

export type ConfirmOrderResult =
  | { ok: true }
  | { ok: false; reason: 'order_not_found' | 'summary_not_shown' | 'no_customer_yes' | 'not_confirmable' | 'payment_method_missing' }

/**
 * Confirm only if: the summary was recorded BEFORE this turn began, the
 * customer's current message is an explicit yes, and the order has a
 * payment method. All checked here; the model's opinion is not input.
 */
export async function confirmOrderFromCustomer(
  db: Db,
  args: {
    accountId: string
    conversationId: string
    orderRef: string
    customerText: string | null
    turnStartedAt: Date
    inboundMessageId?: string | null
    now?: Date
  },
): Promise<ConfirmOrderResult> {
  const order = await loadOrderByRef(db, args.accountId, args.conversationId, args.orderRef)
  if (!order) return { ok: false, reason: 'order_not_found' }
  if (order.confirmation_status !== 'awaiting_confirmation' || !order.confirmation_requested_at) {
    return { ok: false, reason: 'summary_not_shown' }
  }
  if (Date.parse(order.confirmation_requested_at) >= args.turnStartedAt.getTime()) {
    return { ok: false, reason: 'summary_not_shown' }
  }
  if (!isOrderConfirmationYes(args.customerText)) return { ok: false, reason: 'no_customer_yes' }
  if (!order.payment_mode) return { ok: false, reason: 'payment_method_missing' }
  if (!canTransitionConfirmation('awaiting_confirmation', 'confirmed')) {
    return { ok: false, reason: 'not_confirmable' }
  }
  const { data, error } = await db
    .from('whatsapp_commerce_orders')
    .update({
      confirmation_status: 'confirmed',
      order_confirmed_at: (args.now ?? new Date()).toISOString(),
      order_confirmed_by: 'customer_chat',
    })
    .eq('account_id', args.accountId)
    .eq('id', order.id)
    .eq('confirmation_status', 'awaiting_confirmation')
    .select('id')
  if (error) throw error
  if (!data?.length) return { ok: false, reason: 'not_confirmable' }
  await recordOrderEvent(db, {
    accountId: args.accountId,
    orderId: order.id,
    eventType: 'order_confirmed',
    actorType: 'customer',
    payload: { via: 'chat', inbound_message_id: args.inboundMessageId ?? null },
  })
  return { ok: true }
}
