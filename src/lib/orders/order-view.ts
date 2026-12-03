/**
 * Read model for the inbox order card. Server-side only: it combines
 * the order, its current address and eligibility so the client never
 * re-implements business rules (and never sees PostBus credentials).
 */

import type { SupabaseClient } from '@supabase/supabase-js'

import { ADDRESS_FIELDS, orderAddressFromRow, type AddressField, type OrderAddress } from './address'
import type { DraftLineItem } from './draft'
import {
  bookingBlockers,
  FULFILLMENT_ORDER_COLUMNS,
  syncBlockers,
  type FulfillmentOrderRow,
} from './fulfillment'
import { parseOrderAutomationSettings } from './settings'
import { canEditAddress, deriveOrderStage, snapshotFromRow, type OrderStage } from './state'

type Db = SupabaseClient

export interface OrderCardView {
  id: string
  reference: string
  source: string
  stage: OrderStage
  createdAt: string | null
  items: Array<{ title: string; quantity: number; unitPricePaise: number }>
  totalPaise: number
  currency: string
  paymentMode: string | null
  paymentStatus: string | null
  confirmationStatus: string | null
  addressStatus: string | null
  address: OrderAddress | null
  addressVersion: number | null
  addressVersionStatus: string | null
  syncStatus: string | null
  fulfillmentStatus: string | null
  holdReason: string | null
  postbusOrderNumber: string | null
  awb: string | null
  trackingUrl: string | null
  can: {
    requestAddress: boolean
    editAddress: boolean
    requestConfirmation: boolean
    resendConfirmation: boolean
    sync: boolean
    retrySync: boolean
    book: boolean
    viewTracking: boolean
  }
  syncBlockers: string[]
  bookBlockers: string[]
}

export async function loadOrderCards(
  db: Db,
  args: { accountId: string; conversationId: string; isAdmin: boolean },
): Promise<{ orders: OrderCardView[]; merchantApiConfigured: boolean }> {
  const [{ data: rows, error }, { data: integ }] = await Promise.all([
    db
      .from('whatsapp_commerce_orders')
      .select(`${FULFILLMENT_ORDER_COLUMNS}, created_at`)
      .eq('account_id', args.accountId)
      .eq('conversation_id', args.conversationId)
      .eq('status', 'automation')
      .order('created_at', { ascending: false })
      .limit(10),
    db
      .from('postbus_integrations')
      .select('order_automation, merchant_api_last_test_result')
      .eq('account_id', args.accountId)
      .maybeSingle(),
  ])
  if (error) throw error
  const settings = parseOrderAutomationSettings(integ?.order_automation)
  // The key itself is never selected here; a stored, tested key is enough.
  const merchantApiConfigured = integ?.merchant_api_last_test_result === 'connection_successful'

  const orders = (rows ?? []) as Array<FulfillmentOrderRow & { created_at: string | null }>
  const addressIds = orders.map((o) => o.current_address_id).filter((x): x is string => Boolean(x))
  const addresses = new Map<string, Record<string, unknown>>()
  if (addressIds.length) {
    const { data: addrRows, error: addrErr } = await db
      .from('commerce_order_addresses')
      .select(`id, version, status, ${ADDRESS_FIELDS.join(', ')}`)
      .eq('account_id', args.accountId)
      .in('id', addressIds)
    if (addrErr) throw addrErr
    for (const a of (addrRows ?? []) as unknown as Array<Record<string, unknown>>) addresses.set(a.id as string, a)
  }

  const views: OrderCardView[] = []
  for (const o of orders) {
    const snap = snapshotFromRow(o)
    if (!snap) continue
    const addr = o.current_address_id ? addresses.get(o.current_address_id) ?? null : null
    const needsPatch = Boolean(o.postbus_order_id) && o.postbus_synced_address_id !== o.current_address_id
    const syncList = syncBlockers(o, settings).filter((b) => !(needsPatch && b === 'already_synced'))
    // The weight is asked in the Book dialog, so don't block on it here.
    const book = bookingBlockers(o, settings, 'manual', { weight_grams: 1 })
    const editable = canEditAddress(snap.fulfillment) && snap.confirmation !== 'cancelled'
    const addrStatus = (addr?.status as string | undefined) ?? null
    views.push({
      id: o.id,
      reference: o.reference_id,
      source: o.source ?? 'manual',
      stage: deriveOrderStage(snap),
      createdAt: o.created_at,
      items: ((o.line_items ?? []) as DraftLineItem[]).map((l) => ({
        title: l.variant_title ? `${l.title} (${l.variant_title})` : l.title,
        quantity: l.quantity,
        unitPricePaise: l.unit_price_paise,
      })),
      totalPaise: Number(o.total_value) || 0,
      currency: o.currency ?? 'INR',
      paymentMode: o.payment_mode,
      paymentStatus: o.payment_status,
      confirmationStatus: o.confirmation_status,
      addressStatus: o.address_status,
      address: addr ? orderAddressFromRow(addr as Partial<Record<AddressField, unknown>>) : null,
      addressVersion: (addr?.version as number | undefined) ?? null,
      addressVersionStatus: addrStatus,
      syncStatus: o.postbus_sync_status,
      fulfillmentStatus: o.fulfillment_status,
      holdReason: o.hold_reason,
      postbusOrderNumber: o.postbus_order_number,
      awb: o.awb,
      trackingUrl: o.tracking_url,
      can: {
        requestAddress: editable && snap.address !== 'confirmed',
        editAddress: editable,
        requestConfirmation: editable && addrStatus === 'valid',
        resendConfirmation: editable && addrStatus === 'awaiting_confirmation',
        sync: merchantApiConfigured && syncList.length === 0 && o.postbus_sync_status !== 'failed',
        retrySync: merchantApiConfigured && o.postbus_sync_status === 'failed' && syncList.length === 0,
        book: args.isAdmin && merchantApiConfigured && book.length === 0,
        viewTracking: Boolean(o.postbus_order_id),
      },
      syncBlockers: syncList,
      bookBlockers: book,
    })
  }
  return { orders: views, merchantApiConfigured }
}
