/**
 * PostBus sync, booking and status tracking for automation orders.
 *
 * Every PostBus write goes through a row in `postbus_order_operations`:
 *   - the idempotency key is stable across retries of the same intent
 *     and changes only after a DEFINITE failure (validation, conflict,
 *     auth) — never after an uncertain one (timeout, 5xx);
 *   - an uncertain booking is verified with `GET /orders/{id}` before
 *     anything is re-sent, so a shipment is never booked twice;
 *   - order state changes only from real PostBus responses — nothing
 *     here assumes a booking succeeded.
 */

import type { SupabaseClient } from '@supabase/supabase-js'

import {
  MerchantApiError,
  PostBusMerchantClient,
  type MerchantBookRequest,
  type MerchantCreateOrder,
  type MerchantOrder,
} from '@/lib/postbus/merchant-client'
import { decrypt } from '@/lib/whatsapp/encryption'

import { ADDRESS_FIELDS, orderAddressFromRow, toPostBusAddress, type AddressField } from './address'
import { ORDER_COLUMNS, recordOrderEvent, type AutomationOrderRow } from './confirm'
import type { DraftLineItem } from './draft'
import { postbusPaymentStatus, rupeesFromPaise } from './payment'
import { loadOrderAutomationSettings } from './reminders'
import { automaticFulfillmentGaps, parseOrderAutomationSettings, type OrderAutomationSettings } from './settings'
import {
  BOOKED_OR_LATER,
  canTransitionFulfillment,
  paymentRequirementMet,
  snapshotFromRow,
  type FulfillmentStatus,
} from './state'

type Db = SupabaseClient

export const FULFILLMENT_ORDER_COLUMNS = `${ORDER_COLUMNS}, line_items, total_value, currency, amount_paid_paise, postbus_order_id, postbus_order_number, postbus_shipment_id, postbus_status, postbus_synced_address_id, awb, tracking_url, booked_at, delivered_at`

export interface FulfillmentOrderRow extends AutomationOrderRow {
  line_items: DraftLineItem[] | null
  total_value: number | null
  currency: string | null
  amount_paid_paise: number | null
  postbus_order_id: string | null
  postbus_order_number: string | null
  postbus_shipment_id: string | null
  postbus_status: string | null
  postbus_synced_address_id: string | null
  awb: string | null
  tracking_url: string | null
  booked_at: string | null
  delivered_at: string | null
}

export type OperationKind = 'create_order' | 'patch_order' | 'book'

interface OperationRow {
  id: string
  account_id: string
  order_id: string
  operation: OperationKind | 'refresh'
  idempotency_key: string
  status: 'pending' | 'running' | 'succeeded' | 'failed' | 'uncertain' | 'cancelled'
  attempts: number
  request: Record<string, unknown> | null
  created_by: string | null
}

export const MAX_ATTEMPTS = 8
/** Backoff after attempt n (1-based): 1m, 5m, 15m, 1h, 3h, 6h… */
const BACKOFF_MS = [60_000, 300_000, 900_000, 3_600_000, 10_800_000, 21_600_000]
const STALE_RUNNING_MS = 10 * 60_000
export const POLL_INTERVAL_MS = 5 * 60_000

export function backoffMs(attempt: number): number {
  return BACKOFF_MS[Math.min(Math.max(attempt, 1), BACKOFF_MS.length) - 1]
}

// ---------------------------------------------------------------------------
// Eligibility (pure)
// ---------------------------------------------------------------------------

export type SyncBlocker =
  | 'cancelled'
  | 'order_not_confirmed'
  | 'address_not_confirmed'
  | 'payment_requirement_not_met'
  | 'no_line_items'
  | 'already_synced'

export function syncBlockers(order: FulfillmentOrderRow, settings: OrderAutomationSettings): SyncBlocker[] {
  const snap = snapshotFromRow(order)
  if (!snap) return ['order_not_confirmed']
  const out: SyncBlocker[] = []
  if (snap.confirmation === 'cancelled' || snap.fulfillment === 'cancelled') return ['cancelled']
  if (snap.confirmation !== 'confirmed') out.push('order_not_confirmed')
  const addressOk = settings.toggles.address_confirmation
    ? snap.address === 'confirmed'
    : snap.address === 'confirmed' || snap.address === 'valid'
  if (!addressOk || !order.current_address_id) out.push('address_not_confirmed')
  if (!paymentRequirementMet(snap.paymentMode, snap.payment)) out.push('payment_requirement_not_met')
  if (!order.line_items?.length) out.push('no_line_items')
  if (order.postbus_order_id) out.push('already_synced')
  return out
}

export type BookingBlocker =
  | SyncBlocker
  | 'not_synced'
  | 'address_out_of_sync'
  | 'not_ready_to_ship'
  | 'booking_in_progress'
  | 'already_booked'
  | 'package_weight'
  | 'package_dimensions'
  | 'india_post_service'
  | 'pickup'

export function bookingBlockers(
  order: FulfillmentOrderRow,
  settings: OrderAutomationSettings,
  mode: 'manual' | 'automatic',
  pkg: MerchantBookRequest = {},
): BookingBlocker[] {
  const snap = snapshotFromRow(order)
  if (!snap) return ['order_not_confirmed']
  if (BOOKED_OR_LATER.has(snap.fulfillment)) return ['already_booked']
  if (snap.fulfillment === 'booking' || snap.fulfillment === 'queued') return ['booking_in_progress']
  const out: BookingBlocker[] = syncBlockers(order, settings).filter((b) => b !== 'already_synced')
  if (!order.postbus_order_id) out.push('not_synced')
  else if (order.postbus_synced_address_id !== order.current_address_id) out.push('address_out_of_sync')
  if (snap.fulfillment !== 'ready_to_ship' && snap.fulfillment !== 'booking_failed') out.push('not_ready_to_ship')
  if (mode === 'automatic') {
    out.push(...(automaticFulfillmentGaps(settings) as BookingBlocker[]))
  } else {
    const p = bookRequestFor(settings, pkg)
    if (!p.weight_grams) out.push('package_weight')
  }
  return [...new Set(out)]
}

export function bookRequestFor(settings: OrderAutomationSettings, override: MerchantBookRequest = {}): MerchantBookRequest {
  const p = settings.package
  const pick = (v: unknown, d: number | null) =>
    typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : d ?? undefined
  const body: MerchantBookRequest = {
    weight_grams: pick(override.weight_grams, p.weight_grams),
    length_cm: pick(override.length_cm, p.length_cm),
    width_cm: pick(override.width_cm, p.width_cm),
    height_cm: pick(override.height_cm, p.height_cm),
    service_code: override.service_code ?? settings.india_post_service ?? undefined,
  }
  for (const k of Object.keys(body) as Array<keyof MerchantBookRequest>) if (body[k] === undefined) delete body[k]
  return body
}

// ---------------------------------------------------------------------------
// PostBus status → our fulfillment status
// ---------------------------------------------------------------------------

const REMOTE_STATUS: Record<string, FulfillmentStatus | undefined> = {
  PROCESSING: 'booking',
  BOOKED: 'booked',
  SHIPPED: 'shipped',
  IN_TRANSIT: 'in_transit',
  DELIVERED: 'delivered',
  CANCELLED: 'cancelled',
  FAILED: 'booking_failed',
}

/** Next fulfillment status for a remote status, or null when nothing changes. */
export function nextFulfillmentFor(current: FulfillmentStatus, remoteStatus: string): FulfillmentStatus[] | null {
  const target = REMOTE_STATUS[remoteStatus.toUpperCase()]
  if (!target || target === current) return null
  // FAILED only means "booking failed" while we were booking.
  if (target === 'booking_failed' && current !== 'booking' && current !== 'queued') return null
  if (canTransitionFulfillment(current, target)) return [target]
  // Polling can skip BOOKED (e.g. booking → shipped); step through it.
  if (canTransitionFulfillment(current, 'booked') && canTransitionFulfillment('booked', target)) {
    return ['booked', target]
  }
  return null
}

async function loadFulfillmentOrder(db: Db, accountId: string, orderId: string): Promise<FulfillmentOrderRow | null> {
  const { data, error } = await db
    .from('whatsapp_commerce_orders')
    .select(FULFILLMENT_ORDER_COLUMNS)
    .eq('account_id', accountId)
    .eq('id', orderId)
    .maybeSingle()
  if (error) throw error
  const row = data as FulfillmentOrderRow | null
  return row && snapshotFromRow(row) ? row : null
}

export async function applyRemoteOrder(
  db: Db,
  accountId: string,
  remote: MerchantOrder,
  now = new Date(),
): Promise<{ orderId: string; changed: boolean } | null> {
  if (!remote?.id) return null
  const { data, error } = await db
    .from('whatsapp_commerce_orders')
    .select(FULFILLMENT_ORDER_COLUMNS)
    .eq('account_id', accountId)
    .eq('postbus_order_id', remote.id)
    .maybeSingle()
  if (error) throw error
  const order = data as FulfillmentOrderRow | null
  const snap = order ? snapshotFromRow(order) : null
  if (!order || !snap) return null

  const patch: Record<string, unknown> = {}
  const status = typeof remote.status === 'string' ? remote.status.toUpperCase() : null
  if (status && status !== order.postbus_status) patch.postbus_status = status
  // Only real values from PostBus; never blank out what we have.
  if (remote.awb && remote.awb !== order.awb) patch.awb = remote.awb
  if (remote.tracking_url && remote.tracking_url !== order.tracking_url) patch.tracking_url = remote.tracking_url
  if (remote.shipment_id && remote.shipment_id !== order.postbus_shipment_id) patch.postbus_shipment_id = remote.shipment_id
  if (remote.order_number && remote.order_number !== order.postbus_order_number) patch.postbus_order_number = remote.order_number

  const steps = status ? nextFulfillmentFor(snap.fulfillment, status) : null
  const to = steps?.at(-1) ?? null
  if (to) {
    patch.fulfillment_status = to
    if (BOOKED_OR_LATER.has(to) && !order.booked_at) patch.booked_at = now.toISOString()
    if (to === 'delivered' && !order.delivered_at) patch.delivered_at = now.toISOString()
    if (to === 'booking_failed') patch.hold_reason = 'postbus_booking_failed'
    if (BOOKED_OR_LATER.has(to)) patch.hold_reason = null
  }
  if (!Object.keys(patch).length) return { orderId: order.id, changed: false }

  let q = db.from('whatsapp_commerce_orders').update(patch).eq('account_id', accountId).eq('id', order.id)
  // Don't race another writer moving fulfillment.
  if (to) q = q.eq('fulfillment_status', snap.fulfillment)
  const { error: upErr } = await q
  if (upErr) throw upErr
  if (to) {
    await recordOrderEvent(db, {
      accountId,
      orderId: order.id,
      eventType: 'fulfillment_status_changed',
      actorType: 'postbus',
      payload: { from: snap.fulfillment, to, postbus_status: status, has_awb: Boolean(remote.awb ?? order.awb) },
    })
  }
  return { orderId: order.id, changed: true }
}

// ---------------------------------------------------------------------------
// Operations queue
// ---------------------------------------------------------------------------

async function generationFor(db: Db, accountId: string, orderId: string, operation: OperationKind): Promise<number> {
  const { data, error } = await db
    .from('postbus_order_operations')
    .select('id, status')
    .eq('account_id', accountId)
    .eq('order_id', orderId)
    .eq('operation', operation)
  if (error) throw error
  const rows = (data ?? []) as Array<{ status: string }>
  return rows.filter((r) => r.status === 'failed' || r.status === 'cancelled').length + 1
}

async function activeOperation(db: Db, accountId: string, orderId: string, operation: OperationKind) {
  const { data, error } = await db
    .from('postbus_order_operations')
    .select('id, status, idempotency_key')
    .eq('account_id', accountId)
    .eq('order_id', orderId)
    .eq('operation', operation)
    .in('status', ['pending', 'running', 'uncertain'])
    .limit(1)
  if (error) throw error
  return ((data ?? []) as Array<{ id: string; status: string; idempotency_key: string }>)[0] ?? null
}

export async function enqueueOperation(
  db: Db,
  args: {
    accountId: string
    orderId: string
    operation: OperationKind
    /** For patch_order: the address version being sent. */
    addressId?: string | null
    request?: Record<string, unknown>
    createdBy?: string | null
    now?: Date
  },
): Promise<{ id: string; idempotencyKey: string; existing: boolean }> {
  const active = await activeOperation(db, args.accountId, args.orderId, args.operation)
  if (active) return { id: active.id, idempotencyKey: active.idempotency_key, existing: true }
  const gen = await generationFor(db, args.accountId, args.orderId, args.operation)
  const key =
    args.operation === 'patch_order'
      ? `vachat:patch:${args.orderId}:${args.addressId ?? 'none'}:${gen}`
      : `vachat:${args.operation === 'book' ? 'book' : 'create'}:${args.orderId}:${gen}`
  const { data, error } = await db
    .from('postbus_order_operations')
    .upsert(
      {
        account_id: args.accountId,
        order_id: args.orderId,
        operation: args.operation,
        idempotency_key: key,
        status: 'pending',
        attempts: 0,
        next_run_at: (args.now ?? new Date()).toISOString(),
        request: args.request ?? {},
        created_by: args.createdBy ?? null,
      },
      { onConflict: 'account_id,idempotency_key', ignoreDuplicates: true },
    )
    .select('id')
  if (error) throw error
  const id = ((data ?? []) as Array<{ id: string }>)[0]?.id
  if (!id) {
    const again = await activeOperation(db, args.accountId, args.orderId, args.operation)
    return { id: again?.id ?? '', idempotencyKey: key, existing: true }
  }
  return { id, idempotencyKey: key, existing: false }
}

type OpOutcome =
  | { status: 'succeeded' }
  | { status: 'cancelled'; code: string }
  | { status: 'failed'; code: string; message?: string }
  | { status: 'retry'; uncertain: boolean; code: string; delayMs?: number | null }

async function finishOperation(
  db: Db,
  op: OperationRow,
  outcome: OpOutcome,
  attempts: number,
  now: Date,
  requestId: string | null,
): Promise<OperationRow['status']> {
  let status: OperationRow['status']
  const patch: Record<string, unknown> = { updated_at: now.toISOString(), request_id: requestId }
  if (outcome.status === 'retry') {
    if (attempts >= MAX_ATTEMPTS) {
      status = 'failed'
      patch.last_error_code = outcome.uncertain ? 'outcome_unknown' : 'retries_exhausted'
    } else {
      status = outcome.uncertain ? 'uncertain' : 'pending'
      patch.next_run_at = new Date(now.getTime() + (outcome.delayMs ?? backoffMs(attempts))).toISOString()
      patch.last_error_code = outcome.code
    }
  } else {
    status = outcome.status
    if (outcome.status !== 'succeeded') patch.last_error_code = outcome.code
    if (outcome.status === 'failed' && outcome.message) patch.last_error_message = outcome.message.slice(0, 300)
    patch.next_run_at = null
  }
  patch.status = status
  const { error } = await db.from('postbus_order_operations').update(patch).eq('id', op.id).eq('account_id', op.account_id)
  if (error) throw error
  return status
}

function outcomeFromError(err: unknown): { outcome: OpOutcome; requestId: string | null } {
  if (err instanceof MerchantApiError) {
    if (err.kind === 'rate_limited') {
      return { outcome: { status: 'retry', uncertain: false, code: err.code, delayMs: err.retryAfterMs }, requestId: err.requestId }
    }
    if (err.kind === 'unavailable') return { outcome: { status: 'retry', uncertain: false, code: err.code }, requestId: err.requestId }
    if (err.kind === 'uncertain') return { outcome: { status: 'retry', uncertain: true, code: err.code }, requestId: err.requestId }
    // Field names only — PostBus messages can echo customer data.
    const fields = err.details.map((d) => d.field).filter(Boolean).join(',')
    return {
      outcome: { status: 'failed', code: err.code, message: fields ? `fields: ${fields}` : undefined },
      requestId: err.requestId,
    }
  }
  return { outcome: { status: 'failed', code: 'internal' }, requestId: null }
}

export interface MerchantClientLike {
  createOrder: PostBusMerchantClient['createOrder']
  getOrder: PostBusMerchantClient['getOrder']
  patchOrder: PostBusMerchantClient['patchOrder']
  bookOrder: PostBusMerchantClient['bookOrder']
  listOrders: PostBusMerchantClient['listOrders']
}

export type ClientFor = (accountId: string) => Promise<MerchantClientLike | null>

/** Builds a Merchant API client from the workspace's encrypted key. Server-only. */
export function merchantClientLoader(db: Db): ClientFor {
  const cache = new Map<string, Promise<MerchantClientLike | null>>()
  return (accountId) => {
    if (!cache.has(accountId)) {
      cache.set(
        accountId,
        (async () => {
          const { data, error } = await db
            .from('postbus_integrations')
            .select('merchant_api_key_encrypted, merchant_api_base_url')
            .eq('account_id', accountId)
            .maybeSingle()
          if (error || !data?.merchant_api_key_encrypted) return null
          try {
            return new PostBusMerchantClient({
              apiKey: decrypt(data.merchant_api_key_encrypted as string),
              baseUrl: data.merchant_api_base_url as string | null,
            })
          } catch {
            console.warn('[orders] merchant client unavailable for workspace')
            return null
          }
        })(),
      )
    }
    return cache.get(accountId)!
  }
}

async function loadAddress(db: Db, accountId: string, addressId: string) {
  const { data, error } = await db
    .from('commerce_order_addresses')
    .select(`id, status, ${ADDRESS_FIELDS.join(', ')}`)
    .eq('account_id', accountId)
    .eq('id', addressId)
    .maybeSingle()
  if (error) throw error
  return data as (Partial<Record<AddressField, string | null>> & { id: string; status: string }) | null
}

export function buildCreateOrderBody(
  order: FulfillmentOrderRow,
  address: ReturnType<typeof orderAddressFromRow>,
  settings: OrderAutomationSettings,
): MerchantCreateOrder {
  const shipping = toPostBusAddress(address)
  const total = Number(order.total_value) || 0
  const captured = Number(order.amount_paid_paise) || 0
  const mode = (order.payment_mode ?? 'cod') as 'cod' | 'prepaid' | 'partial'
  const body: MerchantCreateOrder = {
    external_order_id: `vachat:${order.id}`,
    customer: { name: shipping.name ?? '', phone: shipping.phone ?? '' },
    shipping_address: shipping,
    billing_same_as_shipping: true,
    payment_status: postbusPaymentStatus({ mode, totalPaise: total, capturedPaise: captured }),
    amount_paid: rupeesFromPaise(captured),
    metadata: { source: 'WhatsApp / Vachat', workspace_id: order.account_id, order_ref: order.reference_id },
    line_items: (order.line_items ?? []).map((l) => ({
      title: l.variant_title ? `${l.title} (${l.variant_title})` : l.title,
      ...(l.sku ? { sku: l.sku } : {}),
      quantity: l.quantity,
      unit_price: rupeesFromPaise(l.unit_price_paise),
    })),
  }
  if (settings.india_post_service) body.india_post_service = settings.india_post_service
  return body
}

async function setOrder(db: Db, order: FulfillmentOrderRow, patch: Record<string, unknown>) {
  const { error } = await db
    .from('whatsapp_commerce_orders')
    .update(patch)
    .eq('account_id', order.account_id)
    .eq('id', order.id)
  if (error) throw error
}

function readyPatch(order: FulfillmentOrderRow): Record<string, unknown> {
  const cur = (order.fulfillment_status ?? 'not_ready') as FulfillmentStatus
  return canTransitionFulfillment(cur, 'ready_to_ship') && cur !== 'ready_to_ship'
    ? { fulfillment_status: 'ready_to_ship', hold_reason: null }
    : {}
}

async function runCreate(
  db: Db,
  client: MerchantClientLike,
  op: OperationRow,
  order: FulfillmentOrderRow,
  settings: OrderAutomationSettings,
  now: Date,
): Promise<{ outcome: OpOutcome; requestId: string | null }> {
  if (order.postbus_order_id) return { outcome: { status: 'succeeded' }, requestId: null }
  const blockers = syncBlockers(order, settings)
  if (blockers.length) return { outcome: { status: 'cancelled', code: blockers[0] }, requestId: null }
  const addr = await loadAddress(db, op.account_id, order.current_address_id!)
  if (!addr) return { outcome: { status: 'cancelled', code: 'address_not_confirmed' }, requestId: null }
  await setOrder(db, order, { postbus_sync_status: 'syncing' })
  try {
    const res = await client.createOrder(buildCreateOrderBody(order, orderAddressFromRow(addr), settings), op.idempotency_key)
    await setOrder(db, order, {
      postbus_order_id: res.data.id,
      postbus_order_number: res.data.order_number ?? null,
      postbus_status: res.data.status ?? null,
      postbus_sync_status: 'synced',
      postbus_synced_at: now.toISOString(),
      postbus_synced_address_id: addr.id,
      ...readyPatch(order),
    })
    await recordOrderEvent(db, {
      accountId: op.account_id,
      orderId: order.id,
      eventType: 'postbus_order_created',
      actorType: 'system',
      payload: { request_id: res.requestId },
    })
    return { outcome: { status: 'succeeded' }, requestId: res.requestId }
  } catch (err) {
    const r = outcomeFromError(err)
    if (r.outcome.status === 'failed') {
      const hold = err instanceof MerchantApiError && err.code === 'DUPLICATE_ORDER' ? 'postbus_duplicate_order' : 'postbus_sync_failed'
      await setOrder(db, order, { postbus_sync_status: 'failed', hold_reason: hold })
    }
    return r
  }
}

async function runPatch(
  db: Db,
  client: MerchantClientLike,
  op: OperationRow,
  order: FulfillmentOrderRow,
  settings: OrderAutomationSettings,
): Promise<{ outcome: OpOutcome; requestId: string | null }> {
  const snap = snapshotFromRow(order)!
  if (!order.postbus_order_id) return { outcome: { status: 'cancelled', code: 'not_synced' }, requestId: null }
  if (BOOKED_OR_LATER.has(snap.fulfillment)) return { outcome: { status: 'cancelled', code: 'already_booked' }, requestId: null }
  const blockers = syncBlockers(order, settings).filter((b) => b !== 'already_synced')
  if (blockers.length) return { outcome: { status: 'cancelled', code: blockers[0] }, requestId: null }
  if (order.postbus_synced_address_id === order.current_address_id) return { outcome: { status: 'succeeded' }, requestId: null }
  const addr = await loadAddress(db, op.account_id, order.current_address_id!)
  if (!addr) return { outcome: { status: 'cancelled', code: 'address_not_confirmed' }, requestId: null }
  try {
    // PATCH is naturally idempotent (same body); safe to retry after a timeout.
    const res = await client.patchOrder(order.postbus_order_id, { shipping_address: toPostBusAddress(orderAddressFromRow(addr)) })
    await setOrder(db, order, {
      postbus_sync_status: 'synced',
      postbus_synced_address_id: addr.id,
      postbus_status: res.data?.status ?? order.postbus_status,
      ...readyPatch(order),
    })
    await recordOrderEvent(db, {
      accountId: op.account_id,
      orderId: order.id,
      eventType: 'postbus_address_updated',
      actorType: 'system',
      payload: { request_id: res.requestId },
    })
    return { outcome: { status: 'succeeded' }, requestId: res.requestId }
  } catch (err) {
    const r = outcomeFromError(err)
    if (r.outcome.status === 'failed') await setOrder(db, order, { postbus_sync_status: 'failed', hold_reason: 'postbus_address_update_failed' })
    // A timeout on PATCH is just retried — not a booking risk.
    if (r.outcome.status === 'retry') r.outcome = { ...r.outcome, uncertain: false }
    return r
  }
}

async function runBook(
  db: Db,
  client: MerchantClientLike,
  op: OperationRow,
  order: FulfillmentOrderRow,
  settings: OrderAutomationSettings,
  verifyFirst: boolean,
  now: Date,
): Promise<{ outcome: OpOutcome; requestId: string | null }> {
  const snap = snapshotFromRow(order)!
  if (BOOKED_OR_LATER.has(snap.fulfillment)) return { outcome: { status: 'succeeded' }, requestId: null }
  if (!order.postbus_order_id) return { outcome: { status: 'cancelled', code: 'not_synced' }, requestId: null }

  if (verifyFirst) {
    // We may already have booked. Ask PostBus before sending anything.
    try {
      const remote = await client.getOrder(order.postbus_order_id)
      await applyRemoteOrder(db, op.account_id, remote.data, now)
      const st = String(remote.data.status ?? '').toUpperCase()
      if (['BOOKED', 'SHIPPED', 'IN_TRANSIT', 'DELIVERED'].includes(st)) {
        return { outcome: { status: 'succeeded' }, requestId: remote.requestId }
      }
      if (st === 'PROCESSING') {
        // Booking accepted and still running at India Post — wait.
        return { outcome: { status: 'retry', uncertain: true, code: 'booking_processing' }, requestId: remote.requestId }
      }
      if (st === 'CANCELLED') return { outcome: { status: 'cancelled', code: 'postbus_cancelled' }, requestId: remote.requestId }
      if (st === 'FAILED') {
        await setOrder(db, order, { fulfillment_status: 'booking_failed', hold_reason: 'postbus_booking_failed' })
        return { outcome: { status: 'failed', code: 'BOOKING_FAILED' }, requestId: remote.requestId }
      }
      // IMPORTED / READY: nothing was booked — re-send with the SAME key below.
    } catch (err) {
      const r = outcomeFromError(err)
      // Can't verify → stay uncertain; never re-book blind.
      if (r.outcome.status === 'retry') r.outcome = { ...r.outcome, uncertain: true }
      return r
    }
  } else {
    const mode = op.created_by ? 'manual' : 'automatic'
    const fresh = await loadFulfillmentOrder(db, op.account_id, order.id)
    if (!fresh) return { outcome: { status: 'cancelled', code: 'order_not_found' }, requestId: null }
    // `queued` is ours (set at enqueue), so evaluate as ready.
    const asReady = { ...fresh, fulfillment_status: fresh.fulfillment_status === 'queued' ? 'ready_to_ship' : fresh.fulfillment_status }
    const blockers = bookingBlockers(asReady, settings, mode, (op.request ?? {}) as MerchantBookRequest)
    if (blockers.length) {
      if (fresh.fulfillment_status === 'queued') await setOrder(db, fresh, { fulfillment_status: 'ready_to_ship' })
      return { outcome: { status: 'cancelled', code: blockers[0] }, requestId: null }
    }
  }

  await setOrder(db, order, { fulfillment_status: 'booking' })
  try {
    const res = await client.bookOrder(
      order.postbus_order_id,
      bookRequestFor(settings, (op.request ?? {}) as MerchantBookRequest),
      op.idempotency_key,
    )
    await recordOrderEvent(db, {
      accountId: op.account_id,
      orderId: order.id,
      eventType: 'postbus_booking_requested',
      actorType: op.created_by ? 'merchant' : 'system',
      actorUserId: op.created_by,
      payload: { request_id: res.requestId, http_status: res.httpStatus },
    })
    // 202 = accepted, not booked. The poller moves it to BOOKED/FAILED.
    return { outcome: { status: 'succeeded' }, requestId: res.requestId }
  } catch (err) {
    const r = outcomeFromError(err)
    if (r.outcome.status === 'failed') {
      await setOrder(db, order, {
        fulfillment_status: 'booking_failed',
        hold_reason: err instanceof MerchantApiError && err.code === 'BOOKING_NOT_ALLOWED' ? 'postbus_booking_not_allowed' : 'postbus_booking_failed',
      })
    }
    return r
  }
}

/** Run one operation. Claims it first so two workers never send it twice. */
export async function runOperation(
  db: Db,
  op: OperationRow,
  clientFor: ClientFor,
  settingsFor: (accountId: string) => Promise<OrderAutomationSettings>,
  now = new Date(),
): Promise<OperationRow['status'] | 'skipped'> {
  const wasUncertain = op.status === 'uncertain'
  const attempts = op.attempts + 1
  const { data: claimed, error: claimErr } = await db
    .from('postbus_order_operations')
    .update({ status: 'running', attempts, updated_at: now.toISOString() })
    .eq('id', op.id)
    .eq('account_id', op.account_id)
    .eq('status', op.status)
    .select('id')
  if (claimErr) throw claimErr
  if (!claimed?.length) return 'skipped'

  const client = await clientFor(op.account_id)
  if (!client) {
    return finishOperation(db, op, { status: 'failed', code: 'merchant_api_not_configured' }, attempts, now, null)
  }
  const order = await loadFulfillmentOrder(db, op.account_id, op.order_id)
  if (!order) return finishOperation(db, op, { status: 'cancelled', code: 'order_not_found' }, attempts, now, null)
  const settings = await settingsFor(op.account_id)

  let r: { outcome: OpOutcome; requestId: string | null }
  if (op.operation === 'create_order') r = await runCreate(db, client, op, order, settings, now)
  else if (op.operation === 'patch_order') r = await runPatch(db, client, op, order, settings)
  else if (op.operation === 'book') r = await runBook(db, client, op, order, settings, wasUncertain || attempts > 1, now)
  else r = { outcome: { status: 'cancelled', code: 'unsupported' }, requestId: null }

  const final = await finishOperation(db, op, r.outcome, attempts, now, r.requestId)
  if (final === 'failed' && r.outcome.status === 'retry') {
    // Exhausted. For an uncertain booking the merchant must check PostBus.
    if (op.operation === 'book') {
      await setOrder(db, order, {
        fulfillment_status: 'booking_failed',
        hold_reason: r.outcome.uncertain ? 'booking_outcome_unknown' : 'postbus_unavailable',
      })
    } else {
      await setOrder(db, order, { postbus_sync_status: 'failed', hold_reason: 'postbus_unavailable' })
    }
  }
  if (final === 'failed' || final === 'cancelled') {
    await recordOrderEvent(db, {
      accountId: op.account_id,
      orderId: op.order_id,
      eventType: `postbus_${op.operation}_${final}`,
      actorType: 'system',
      payload: { code: r.outcome.status === 'succeeded' ? null : r.outcome.code },
    })
  }
  return final
}

// ---------------------------------------------------------------------------
// Merchant actions
// ---------------------------------------------------------------------------

export type ActionResult =
  | { ok: true; status: string }
  | { ok: false; reason: string; blockers?: string[] }

export async function requestSync(
  db: Db,
  args: { accountId: string; orderId: string; userId: string | null; clientFor: ClientFor; now?: Date },
): Promise<ActionResult> {
  const order = await loadFulfillmentOrder(db, args.accountId, args.orderId)
  if (!order) return { ok: false, reason: 'order_not_found' }
  if (!(await args.clientFor(args.accountId))) return { ok: false, reason: 'merchant_api_not_configured' }
  const settings = await loadOrderAutomationSettings(db, args.accountId)
  const needsPatch = Boolean(order.postbus_order_id) && order.postbus_synced_address_id !== order.current_address_id
  const blockers = syncBlockers(order, settings).filter((b) => !(needsPatch && b === 'already_synced'))
  if (blockers.length) return { ok: false, reason: 'not_eligible', blockers }
  const op = await enqueueOperation(db, {
    accountId: args.accountId,
    orderId: order.id,
    operation: needsPatch ? 'patch_order' : 'create_order',
    addressId: order.current_address_id,
    createdBy: args.userId,
    now: args.now,
  })
  return runNow(db, args, op.id)
}

export async function requestBooking(
  db: Db,
  args: {
    accountId: string
    orderId: string
    userId: string | null
    clientFor: ClientFor
    package?: MerchantBookRequest
    now?: Date
  },
): Promise<ActionResult> {
  const order = await loadFulfillmentOrder(db, args.accountId, args.orderId)
  if (!order) return { ok: false, reason: 'order_not_found' }
  if (!(await args.clientFor(args.accountId))) return { ok: false, reason: 'merchant_api_not_configured' }
  const settings = await loadOrderAutomationSettings(db, args.accountId)
  const blockers = bookingBlockers(order, settings, 'manual', args.package)
  if (blockers.length) return { ok: false, reason: 'not_eligible', blockers }
  const op = await enqueueOperation(db, {
    accountId: args.accountId,
    orderId: order.id,
    operation: 'book',
    request: { ...(args.package ?? {}) },
    createdBy: args.userId,
    now: args.now,
  })
  if (op.existing) return { ok: false, reason: 'booking_in_progress' }
  await setOrder(db, order, { fulfillment_status: 'queued' })
  return runNow(db, args, op.id)
}

export async function refreshFromPostBus(
  db: Db,
  args: { accountId: string; orderId: string; clientFor: ClientFor; now?: Date },
): Promise<ActionResult> {
  const order = await loadFulfillmentOrder(db, args.accountId, args.orderId)
  if (!order) return { ok: false, reason: 'order_not_found' }
  if (!order.postbus_order_id) return { ok: false, reason: 'not_synced' }
  const client = await args.clientFor(args.accountId)
  if (!client) return { ok: false, reason: 'merchant_api_not_configured' }
  try {
    const remote = await client.getOrder(order.postbus_order_id)
    await applyRemoteOrder(db, args.accountId, remote.data, args.now)
    return { ok: true, status: String(remote.data.status ?? '') }
  } catch (err) {
    return { ok: false, reason: err instanceof MerchantApiError ? err.kind : 'internal' }
  }
}

async function runNow(
  db: Db,
  args: { accountId: string; clientFor: ClientFor; now?: Date },
  opId: string,
): Promise<ActionResult> {
  const { data } = await db
    .from('postbus_order_operations')
    .select(OP_COLUMNS)
    .eq('account_id', args.accountId)
    .eq('id', opId)
    .maybeSingle()
  const op = data as OperationRow | null
  if (!op || !['pending', 'uncertain'].includes(op.status)) return { ok: true, status: op?.status ?? 'queued' }
  const status = await runOperation(db, op, args.clientFor, (id) => loadOrderAutomationSettings(db, id), args.now)
  return status === 'failed' || status === 'cancelled'
    ? { ok: false, reason: status }
    : { ok: true, status }
}

const OP_COLUMNS = 'id, account_id, order_id, operation, idempotency_key, status, attempts, request, created_by'

// ---------------------------------------------------------------------------
// Background driver (cron)
// ---------------------------------------------------------------------------

export interface FulfillmentRunResult {
  enqueued: number
  ran: number
  polled: number
}

export async function runOrderFulfillment(
  db: Db,
  opts: { clientFor?: ClientFor; now?: Date; limit?: number } = {},
): Promise<FulfillmentRunResult> {
  const now = opts.now ?? new Date()
  const clientFor = opts.clientFor ?? merchantClientLoader(db)
  const settingsCache = new Map<string, Promise<OrderAutomationSettings>>()
  const settingsFor = (id: string) => {
    if (!settingsCache.has(id)) settingsCache.set(id, loadOrderAutomationSettings(db, id))
    return settingsCache.get(id)!
  }
  const result: FulfillmentRunResult = { enqueued: 0, ran: 0, polled: 0 }

  // 1. A worker died mid-call: the write may have happened.
  await db
    .from('postbus_order_operations')
    .update({ status: 'uncertain', next_run_at: now.toISOString(), updated_at: now.toISOString() })
    .eq('status', 'running')
    .lt('updated_at', new Date(now.getTime() - STALE_RUNNING_MS).toISOString())

  // 2. Auto-enqueue sync / address patch / booking.
  const { data: candidates, error: candErr } = await db
    .from('whatsapp_commerce_orders')
    .select(FULFILLMENT_ORDER_COLUMNS)
    .eq('status', 'automation')
    .eq('confirmation_status', 'confirmed')
    .in('fulfillment_status', ['not_ready', 'on_hold', 'ready_to_ship'])
    .limit(opts.limit ?? 100)
  if (candErr) throw candErr
  for (const order of (candidates ?? []) as FulfillmentOrderRow[]) {
    try {
      const settings = await settingsFor(order.account_id)
      if (!settings.toggles.auto_order_sync) continue
      if (!(await clientFor(order.account_id))) continue
      // A definite failure waits for the merchant (manual Sync) — never loop.
      if (order.postbus_sync_status === 'failed' || order.postbus_sync_status === 'syncing') continue
      if (!order.postbus_order_id) {
        if (syncBlockers(order, settings).length) continue
        const op = await enqueueOperation(db, { accountId: order.account_id, orderId: order.id, operation: 'create_order', now })
        if (!op.existing) result.enqueued++
        continue
      }
      if (order.postbus_synced_address_id !== order.current_address_id) {
        if (syncBlockers(order, settings).some((b) => b !== 'already_synced')) continue
        const op = await enqueueOperation(db, {
          accountId: order.account_id,
          orderId: order.id,
          operation: 'patch_order',
          addressId: order.current_address_id,
          now,
        })
        if (!op.existing) result.enqueued++
        continue
      }
      if (settings.toggles.automatic_fulfillment && !bookingBlockers(order, settings, 'automatic').length) {
        const op = await enqueueOperation(db, { accountId: order.account_id, orderId: order.id, operation: 'book', now })
        if (!op.existing) {
          await setOrder(db, order, { fulfillment_status: 'queued' })
          result.enqueued++
        }
      }
    } catch (err) {
      console.error('[orders] auto-enqueue failed:', err instanceof Error ? err.message : 'error')
    }
  }

  // 3. Drain due operations.
  const { data: due, error: dueErr } = await db
    .from('postbus_order_operations')
    .select(OP_COLUMNS)
    .in('status', ['pending', 'uncertain'])
    .lte('next_run_at', now.toISOString())
    .order('next_run_at', { ascending: true })
    .limit(25)
  if (dueErr) throw dueErr
  for (const op of (due ?? []) as OperationRow[]) {
    try {
      const status = await runOperation(db, op, clientFor, settingsFor, now)
      if (status !== 'skipped') result.ran++
    } catch (err) {
      console.error('[orders] operation failed:', op.operation, err instanceof Error ? err.message : 'error')
    }
  }

  // 4. Poll PostBus for status changes.
  result.polled = await pollPostBusUpdates(db, { clientFor, now })
  return result
}

/**
 * `GET /orders?updated_since=cursor` per workspace, at most every 5 min.
 * Tracking messages stay with the PostBus push (Decision B); this only
 * updates order state.
 */
export async function pollPostBusUpdates(
  db: Db,
  opts: { clientFor: ClientFor; now?: Date; maxAccounts?: number },
): Promise<number> {
  const now = opts.now ?? new Date()
  const { data, error } = await db
    .from('postbus_integrations')
    .select('account_id, order_automation, order_sync_cursor, order_sync_polled_at, merchant_api_key_encrypted')
    .not('merchant_api_key_encrypted', 'is', null)
    .limit(opts.maxAccounts ?? 20)
  if (error) throw error
  let applied = 0
  for (const row of (data ?? []) as Array<{
    account_id: string
    order_automation: unknown
    order_sync_cursor: string | null
    order_sync_polled_at: string | null
  }>) {
    const settings = parseOrderAutomationSettings(row.order_automation)
    const t = settings.toggles
    if (!t.auto_order_sync && !t.automatic_fulfillment && !t.tracking_notifications) continue
    if (row.order_sync_polled_at && now.getTime() - Date.parse(row.order_sync_polled_at) < POLL_INTERVAL_MS) continue
    const client = await opts.clientFor(row.account_id)
    if (!client) continue
    const since = row.order_sync_cursor ?? new Date(now.getTime() - 24 * 3_600_000).toISOString()
    let cursor: string | undefined
    let newest = since
    try {
      for (let page = 0; page < 5; page++) {
        const res = await client.listOrders({ updated_since: since, limit: 100, cursor })
        for (const remote of res.data.items ?? []) {
          const r = await applyRemoteOrder(db, row.account_id, remote, now)
          if (r?.changed) applied++
          if (remote.updated_at && remote.updated_at > newest) newest = remote.updated_at
        }
        cursor = res.data.next_cursor ?? undefined
        if (!cursor) break
      }
      await db
        .from('postbus_integrations')
        .update({ order_sync_cursor: newest, order_sync_polled_at: now.toISOString() })
        .eq('account_id', row.account_id)
    } catch (err) {
      // Keep the old cursor; try again next interval.
      await db.from('postbus_integrations').update({ order_sync_polled_at: now.toISOString() }).eq('account_id', row.account_id)
      console.warn('[orders] PostBus poll failed:', err instanceof MerchantApiError ? err.code : 'error')
    }
  }
  return applied
}
