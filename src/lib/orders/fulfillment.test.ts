import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'

vi.mock('@/lib/whatsapp/send-message', () => ({ sendMessageToConversation: vi.fn() }))
vi.mock('@/lib/whatsapp/encryption', () => ({ decrypt: (s: string) => s, encrypt: (s: string) => s }))

import { MerchantApiError, type MerchantOrder } from '@/lib/postbus/merchant-client'

import { FakeDb } from './__fixtures__/fake-db'
import {
  applyRemoteOrder,
  bookingBlockers,
  MAX_ATTEMPTS,
  nextFulfillmentFor,
  pollPostBusUpdates,
  requestBooking,
  requestSync,
  runOrderFulfillment,
  syncBlockers,
  type FulfillmentOrderRow,
  type MerchantClientLike,
} from './fulfillment'
import { defaultOrderAutomationSettings, type OrderAutomationSettings } from './settings'

const ACCOUNT = 'acct-1'
const T0 = new Date('2026-12-03T10:00:00Z')
const at = (min: number) => new Date(T0.getTime() + min * 60_000)

function settings(patch: (s: OrderAutomationSettings) => void = () => {}): OrderAutomationSettings {
  const s = defaultOrderAutomationSettings()
  s.toggles.auto_order_sync = true
  s.toggles.address_confirmation = true
  patch(s)
  return s
}

function completeBooking(s: OrderAutomationSettings) {
  s.toggles.automatic_fulfillment = true
  s.package = { weight_grams: 500, length_cm: 20, width_cm: 15, height_cm: 5 }
  s.india_post_service = 'SP_INLAND_PARCEL'
  s.pickup_configured = true
}

function fakeClient() {
  let n = 0
  const ok = <T,>(data: T) => ({ data, requestId: `req-${++n}`, httpStatus: 200 })
  return {
    createOrder: vi.fn<MerchantClientLike['createOrder']>(async (body) =>
      ok({ id: 'pb-1', order_number: 'PB1001', status: 'IMPORTED', external_order_id: body.external_order_id }),
    ),
    getOrder: vi.fn<MerchantClientLike['getOrder']>(async () => ok({ id: 'pb-1', status: 'READY' })),
    patchOrder: vi.fn<MerchantClientLike['patchOrder']>(async () => ok({ id: 'pb-1', status: 'READY' })),
    bookOrder: vi.fn<MerchantClientLike['bookOrder']>(async () => ({ data: { queued: true }, requestId: 'req-b', httpStatus: 202 })),
    listOrders: vi.fn<MerchantClientLike['listOrders']>(async () => ok({ items: [] as MerchantOrder[], next_cursor: null })),
  }
}

let db: FakeDb
let client: SupabaseClient
let pb: ReturnType<typeof fakeClient>
const clientFor = async (accountId: string) => (accountId === ACCOUNT ? pb : null)

function setup(s: OrderAutomationSettings, order: Partial<FulfillmentOrderRow> = {}) {
  db = new FakeDb()
  db.uniques.postbus_order_operations = ['account_id', 'idempotency_key']
  client = db as unknown as SupabaseClient
  pb = fakeClient()
  db.seed('postbus_integrations', [
    { account_id: ACCOUNT, order_automation: s, merchant_api_key_encrypted: 'pb_live_testkey123', order_sync_cursor: null, order_sync_polled_at: null },
  ])
  db.seed('commerce_order_addresses', [
    {
      id: 'addr-1',
      account_id: ACCOUNT,
      order_id: 'order-1',
      status: 'confirmed',
      receiver_name: 'Anu Joseph',
      mobile: '9847012345',
      house: 'Rose Villa, House 12',
      street: 'MG Road',
      city: 'Ernakulam',
      state: 'Kerala',
      pincode: '682011',
    },
  ])
  db.seed('whatsapp_commerce_orders', [
    {
      id: 'order-1',
      account_id: ACCOUNT,
      contact_id: 'contact-1',
      conversation_id: 'conv-1',
      reference_id: 'VC-1001',
      status: 'automation',
      source: 'ai_detected',
      confirmation_status: 'confirmed',
      address_status: 'confirmed',
      payment_mode: 'cod',
      payment_status: 'cod',
      postbus_sync_status: 'not_synced',
      fulfillment_status: 'not_ready',
      current_address_id: 'addr-1',
      hold_reason: null,
      line_items: [
        { product_id: 'p', variant_id: 'v', retailer_id: 'r', sku: 'MUG-1', title: 'Mug', variant_title: null, quantity: 2, unit_price_paise: 29900, currency: 'INR' },
      ],
      total_value: 59800,
      currency: 'INR',
      amount_paid_paise: 0,
      postbus_order_id: null,
      postbus_synced_address_id: null,
      awb: null,
      booked_at: null,
      ...order,
    },
  ])
}

const order = () => db.table('whatsapp_commerce_orders')[0] as unknown as FulfillmentOrderRow
const ops = () => db.table('postbus_order_operations')
const run = (now = T0) => runOrderFulfillment(client, { clientFor, now })

beforeEach(() => setup(settings()))

describe('eligibility', () => {
  it('needs a confirmed order, confirmed address and met payment', () => {
    setup(settings(), { address_status: 'awaiting_confirmation', payment_mode: 'prepaid', payment_status: 'pending' })
    expect(syncBlockers(order(), settings())).toEqual(['address_not_confirmed', 'payment_requirement_not_met'])
  })

  it('accepts a valid (unconfirmed) address when customer confirmation is off', () => {
    setup(settings(), { address_status: 'valid' })
    expect(syncBlockers(order(), settings((s) => (s.toggles.address_confirmation = false)))).toEqual([])
  })

  it('automatic booking lists every missing setup item', () => {
    setup(settings(), { postbus_order_id: 'pb-1', postbus_synced_address_id: 'addr-1', fulfillment_status: 'ready_to_ship' })
    expect(bookingBlockers(order(), settings(), 'automatic')).toEqual(['package_weight', 'package_dimensions', 'india_post_service', 'pickup'])
    expect(bookingBlockers(order(), settings(), 'manual', { weight_grams: 400 })).toEqual([])
  })
})

describe('sync', () => {
  it('creates the PostBus order once, with catalog amounts in rupees', async () => {
    await run()
    expect(pb.createOrder).toHaveBeenCalledTimes(1)
    const [body, key] = pb.createOrder.mock.calls[0]
    expect(key).toBe('vachat:create:order-1:1')
    expect(body).toMatchObject({
      external_order_id: 'vachat:order-1',
      payment_status: 'COD',
      amount_paid: 0,
      shipping_address: { line1: 'Rose Villa, House 12, MG Road', pincode: '682011', phone: '9847012345' },
      line_items: [{ title: 'Mug', sku: 'MUG-1', quantity: 2, unit_price: 299 }],
      metadata: { source: 'WhatsApp / Vachat', workspace_id: ACCOUNT, order_ref: 'VC-1001' },
    })
    expect(order()).toMatchObject({ postbus_order_id: 'pb-1', postbus_sync_status: 'synced', fulfillment_status: 'ready_to_ship', postbus_synced_address_id: 'addr-1' })
    await run(at(1))
    expect(pb.createOrder).toHaveBeenCalledTimes(1)
  })

  it('does nothing when Auto Order Sync is off', async () => {
    setup(settings((s) => (s.toggles.auto_order_sync = false)))
    await run()
    expect(ops()).toHaveLength(0)
    expect(pb.createOrder).not.toHaveBeenCalled()
  })

  it('retries an uncertain create with the SAME idempotency key', async () => {
    pb.createOrder.mockRejectedValueOnce(new MerchantApiError('uncertain', 'TIMEOUT', 't', null))
    await run()
    expect(ops()[0]).toMatchObject({ status: 'uncertain', attempts: 1 })
    expect(order().postbus_order_id).toBeNull()
    await run(at(2))
    expect(pb.createOrder).toHaveBeenCalledTimes(2)
    expect(pb.createOrder.mock.calls[1][1]).toBe(pb.createOrder.mock.calls[0][1])
    expect(order().postbus_order_id).toBe('pb-1')
  })

  it('a definite failure stops, and a manual retry uses a new key', async () => {
    pb.createOrder.mockRejectedValueOnce(
      new MerchantApiError('validation', 'VALIDATION_ERROR', 'bad', 422, null, null, [{ field: 'shipping_address.pincode', message: '682011 is wrong' }]),
    )
    await run()
    expect(ops()[0]).toMatchObject({ status: 'failed', last_error_code: 'VALIDATION_ERROR', last_error_message: 'fields: shipping_address.pincode' })
    expect(order()).toMatchObject({ postbus_sync_status: 'failed', hold_reason: 'postbus_sync_failed' })
    await run(at(10))
    expect(pb.createOrder).toHaveBeenCalledTimes(1)

    const r = await requestSync(client, { accountId: ACCOUNT, orderId: 'order-1', userId: 'user-1', clientFor, now: at(20) })
    expect(r).toEqual({ ok: true, status: 'succeeded' })
    expect(pb.createOrder.mock.calls[1][1]).toBe('vachat:create:order-1:2')
  })

  it('backs off on 429 using Retry-After', async () => {
    pb.createOrder.mockRejectedValueOnce(new MerchantApiError('rate_limited', 'RATE_LIMIT_EXCEEDED', 'slow', 429, null, 30_000))
    await run()
    expect(ops()[0]).toMatchObject({ status: 'pending', next_run_at: new Date(T0.getTime() + 30_000).toISOString() })
  })

  it('sends a PATCH when the confirmed address changes before booking', async () => {
    await run()
    db.seed('commerce_order_addresses', [{ ...db.table('commerce_order_addresses')[0], id: 'addr-2', house: 'Flat 4B' }])
    Object.assign(order(), { current_address_id: 'addr-2', fulfillment_status: 'on_hold', hold_reason: null })
    const s = settings(completeBooking)
    db.table('postbus_integrations')[0].order_automation = s
    expect(bookingBlockers(order(), s, 'automatic')).toContain('address_out_of_sync')
    await run(at(1))
    expect(pb.patchOrder).toHaveBeenCalledWith('pb-1', { shipping_address: expect.objectContaining({ line1: 'Flat 4B, MG Road' }) })
    expect(order()).toMatchObject({ postbus_synced_address_id: 'addr-2', fulfillment_status: 'ready_to_ship' })
    expect(pb.bookOrder).not.toHaveBeenCalled()
  })
})

describe('booking', () => {
  beforeEach(() => {
    setup(settings(completeBooking), { postbus_order_id: 'pb-1', postbus_synced_address_id: 'addr-1', postbus_sync_status: 'synced', fulfillment_status: 'ready_to_ship' })
  })

  it('books automatically; BOOKED only comes from PostBus', async () => {
    await run()
    expect(pb.bookOrder).toHaveBeenCalledWith(
      'pb-1',
      { weight_grams: 500, length_cm: 20, width_cm: 15, height_cm: 5, service_code: 'SP_INLAND_PARCEL' },
      'vachat:book:order-1:1',
    )
    expect(order()).toMatchObject({ fulfillment_status: 'booking', awb: null })

    pb.listOrders.mockResolvedValueOnce({
      data: { items: [{ id: 'pb-1', status: 'BOOKED', awb: 'EK123456789IN', tracking_url: 'https://t/x', updated_at: '2026-12-03T10:03:00Z' }], next_cursor: null },
      requestId: null,
      httpStatus: 200,
    })
    await run(at(5))
    expect(order()).toMatchObject({ fulfillment_status: 'booked', awb: 'EK123456789IN', booked_at: at(5).toISOString(), hold_reason: null })
    expect(pb.bookOrder).toHaveBeenCalledTimes(1)
    expect(db.table('postbus_integrations')[0].order_sync_cursor).toBe('2026-12-03T10:03:00Z')
  })

  it('verifies an uncertain booking before re-sending — never books twice', async () => {
    pb.bookOrder.mockRejectedValueOnce(new MerchantApiError('uncertain', 'TIMEOUT', 't', null))
    await run()
    expect(ops()[0].status).toBe('uncertain')
    pb.getOrder.mockResolvedValueOnce({ data: { id: 'pb-1', status: 'BOOKED', awb: 'EK1IN' }, requestId: null, httpStatus: 200 })
    await run(at(2))
    expect(pb.getOrder).toHaveBeenCalledTimes(1)
    expect(pb.bookOrder).toHaveBeenCalledTimes(1)
    expect(ops()[0].status).toBe('succeeded')
    expect(order()).toMatchObject({ fulfillment_status: 'booked', awb: 'EK1IN' })
  })

  it('re-sends with the same key only when PostBus shows nothing was booked', async () => {
    pb.bookOrder.mockRejectedValueOnce(new MerchantApiError('uncertain', 'HTTP_502', 'x', 502))
    await run()
    await run(at(2))
    expect(pb.getOrder).toHaveBeenCalledTimes(1)
    expect(pb.bookOrder).toHaveBeenCalledTimes(2)
    expect(pb.bookOrder.mock.calls[1][2]).toBe(pb.bookOrder.mock.calls[0][2])
  })

  it('waits while PostBus is still processing', async () => {
    pb.bookOrder.mockRejectedValueOnce(new MerchantApiError('uncertain', 'TIMEOUT', 't', null))
    await run()
    pb.getOrder.mockResolvedValue({ data: { id: 'pb-1', status: 'PROCESSING' }, requestId: null, httpStatus: 200 })
    await run(at(2))
    expect(pb.bookOrder).toHaveBeenCalledTimes(1)
    expect(ops()[0].status).toBe('uncertain')
  })

  it('gives up on an unknowable outcome and asks the merchant to check', async () => {
    pb.bookOrder.mockRejectedValue(new MerchantApiError('uncertain', 'TIMEOUT', 't', null))
    pb.getOrder.mockRejectedValue(new MerchantApiError('unavailable', 'HTTP_503', 'down', 503))
    for (let i = 0; i <= MAX_ATTEMPTS + 1; i++) await run(at(i * 400))
    expect(pb.bookOrder).toHaveBeenCalledTimes(1)
    expect(ops()[0]).toMatchObject({ status: 'failed', last_error_code: 'outcome_unknown' })
    expect(order()).toMatchObject({ fulfillment_status: 'booking_failed', hold_reason: 'booking_outcome_unknown' })
  })

  it('BOOKING_NOT_ALLOWED holds the order and is not retried automatically', async () => {
    pb.bookOrder.mockRejectedValueOnce(new MerchantApiError('conflict', 'BOOKING_NOT_ALLOWED', 'no', 409))
    await run()
    expect(order()).toMatchObject({ fulfillment_status: 'booking_failed', hold_reason: 'postbus_booking_not_allowed' })
    await run(at(10))
    expect(pb.bookOrder).toHaveBeenCalledTimes(1)
  })
})

describe('manual booking', () => {
  beforeEach(() => {
    setup(settings(), { postbus_order_id: 'pb-1', postbus_synced_address_id: 'addr-1', postbus_sync_status: 'synced', fulfillment_status: 'ready_to_ship' })
  })

  it('needs a weight, then books with the merchant as actor', async () => {
    const blocked = await requestBooking(client, { accountId: ACCOUNT, orderId: 'order-1', userId: 'u1', clientFor })
    expect(blocked).toEqual({ ok: false, reason: 'not_eligible', blockers: ['package_weight'] })
    const r = await requestBooking(client, { accountId: ACCOUNT, orderId: 'order-1', userId: 'u1', clientFor, package: { weight_grams: 750 } })
    expect(r).toEqual({ ok: true, status: 'succeeded' })
    expect(pb.bookOrder.mock.calls[0][1]).toEqual({ weight_grams: 750 })
    expect(db.table('commerce_order_events').find((e) => e.event_type === 'postbus_booking_requested')).toMatchObject({
      actor_type: 'merchant',
      actor_user_id: 'u1',
    })
    const again = await requestBooking(client, { accountId: ACCOUNT, orderId: 'order-1', userId: 'u1', clientFor, package: { weight_grams: 750 } })
    expect(again).toMatchObject({ ok: false, blockers: ['booking_in_progress'] })
  })

  it('refuses orders from another workspace', async () => {
    const r = await requestBooking(client, { accountId: 'acct-2', orderId: 'order-1', userId: 'u1', clientFor, package: { weight_grams: 1 } })
    expect(r).toEqual({ ok: false, reason: 'order_not_found' })
  })
})

describe('status tracking', () => {
  it('maps PostBus statuses along allowed transitions only', () => {
    expect(nextFulfillmentFor('booking', 'SHIPPED')).toEqual(['booked', 'shipped'])
    expect(nextFulfillmentFor('booked', 'FAILED')).toBeNull()
    expect(nextFulfillmentFor('delivered', 'IN_TRANSIT')).toBeNull()
    expect(nextFulfillmentFor('ready_to_ship', 'READY')).toBeNull()
  })

  it('ignores PostBus orders that belong to another workspace', async () => {
    setup(settings(), { postbus_order_id: 'pb-1', fulfillment_status: 'booking' })
    const r = await applyRemoteOrder(client, 'acct-2', { id: 'pb-1', status: 'DELIVERED' })
    expect(r).toBeNull()
    expect(order().fulfillment_status).toBe('booking')
  })

  it('marks delivered with a timestamp and never blanks the AWB', async () => {
    setup(settings(), { postbus_order_id: 'pb-1', fulfillment_status: 'in_transit', awb: 'EK1IN', booked_at: '2026-12-01T00:00:00Z' })
    await applyRemoteOrder(client, ACCOUNT, { id: 'pb-1', status: 'DELIVERED', awb: null }, at(1))
    expect(order()).toMatchObject({ fulfillment_status: 'delivered', awb: 'EK1IN', delivered_at: at(1).toISOString() })
  })

  it('polls at most every 5 minutes and keeps the cursor on failure', async () => {
    await pollPostBusUpdates(client, { clientFor, now: T0 })
    await pollPostBusUpdates(client, { clientFor, now: at(2) })
    expect(pb.listOrders).toHaveBeenCalledTimes(1)
    pb.listOrders.mockRejectedValueOnce(new MerchantApiError('unavailable', 'HTTP_503', 'x', 503))
    await pollPostBusUpdates(client, { clientFor, now: at(6) })
    expect(db.table('postbus_integrations')[0].order_sync_cursor).toBe(new Date(T0.getTime() - 86_400_000).toISOString())
  })

  it('recovers a stuck running operation as uncertain', async () => {
    setup(settings(completeBooking), { postbus_order_id: 'pb-1', postbus_synced_address_id: 'addr-1', fulfillment_status: 'booking' })
    db.seed('postbus_order_operations', [
      { id: 'op-1', account_id: ACCOUNT, order_id: 'order-1', operation: 'book', idempotency_key: 'k', status: 'running', attempts: 1, request: {}, created_by: null, updated_at: T0.toISOString() },
    ])
    pb.getOrder.mockResolvedValueOnce({ data: { id: 'pb-1', status: 'BOOKED', awb: 'EK9IN' }, requestId: null, httpStatus: 200 })
    await run(at(11))
    expect(pb.bookOrder).not.toHaveBeenCalled()
    expect(order()).toMatchObject({ fulfillment_status: 'booked', awb: 'EK9IN' })
  })
})
