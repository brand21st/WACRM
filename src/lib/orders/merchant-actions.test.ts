import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'

vi.mock('@/lib/whatsapp/send-message', () => ({ sendMessageToConversation: vi.fn() }))
vi.mock('@/lib/commerce/saved-addresses', () => ({ rememberSavedAddress: vi.fn(), loadSavedAddressRows: vi.fn(async () => []) }))
vi.mock('@/lib/catalog/search/lookup', () => ({
  lookupCatalogProduct: vi.fn(async (_db: unknown, accountId: string, id: string) =>
    accountId === 'acct-1' && id === 'mug'
      ? {
          id: 'p-mug',
          accountId: 'acct-1',
          handle: 'mug',
          title: 'Mug',
          status: 'active',
          currency: 'INR',
          variants: [{ id: 'v-mug', title: 'Default', sku: 'MUG-1', price: 299, currency: 'INR', available: true, inventoryQuantity: null, options: [], retailerId: 'r-mug' }],
        }
      : null,
  ),
}))

import { FakeDb } from './__fixtures__/fake-db'
import { emptyOrderAddress } from './address'
import type { OrderMessenger } from './confirm'
import {
  createManualOrder,
  editAddressAsMerchant,
  parseAddressInput,
  requestAddress,
  sendAddressConfirmation,
} from './merchant-actions'
import { loadOrderCards } from './order-view'
import { defaultOrderAutomationSettings } from './settings'

const ACCOUNT = 'acct-1'
let db: FakeDb
let client: SupabaseClient

function messenger() {
  let n = 0
  const sent = async () => ({ messageId: `m-${++n}`, whatsappMessageId: `w-${n}` })
  return {
    sendInteractive: vi.fn<OrderMessenger['sendInteractive']>(sent),
    sendText: vi.fn<OrderMessenger['sendText']>(sent),
    sendTemplate: vi.fn<OrderMessenger['sendTemplate']>(sent),
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-03T10:00:00Z'))
  db = new FakeDb()
  client = db as unknown as SupabaseClient
  const s = defaultOrderAutomationSettings()
  s.toggles.address_confirmation = true
  db.seed('postbus_integrations', [{ account_id: ACCOUNT, order_automation: s, merchant_api_last_test_result: 'connection_successful' }])
  db.seed('conversations', [
    { id: 'conv-1', account_id: ACCOUNT, contact_id: 'contact-1', customer_service_expires_at: '2026-12-03T20:00:00Z' },
    { id: 'conv-x', account_id: 'acct-2', contact_id: 'contact-x', customer_service_expires_at: '2026-12-03T20:00:00Z' },
  ])
  db.seed('contact_ai_memory', [{ account_id: ACCOUNT, contact_id: 'contact-1', facts: { language_code: 'hi' } }])
})

async function newOrder() {
  const r = await createManualOrder(client, {
    accountId: ACCOUNT,
    conversationId: 'conv-1',
    userId: 'agent-1',
    items: [{ product: 'mug', quantity: 2 }],
    paymentMode: 'cod',
  })
  if (!r.ok) throw new Error(r.reason)
  return r
}

const ADDRESS = {
  ...emptyOrderAddress(),
  receiver_name: 'Ravi Kumar',
  mobile: '9876543210',
  house: 'House 7',
  street: 'Gandhi Nagar',
  city: 'Jaipur',
  state: 'Rajasthan',
  pincode: '302001',
}

describe('create order', () => {
  it('uses catalog prices and is confirmed by the merchant', async () => {
    const r = await newOrder()
    expect(r.totalPaise).toBe(59800)
    expect(db.table('whatsapp_commerce_orders')[0]).toMatchObject({
      source: 'manual',
      status: 'automation',
      confirmation_status: 'confirmed',
      order_confirmed_by: 'merchant',
      payment_mode: 'cod',
    })
    const events = db.table('commerce_order_events')
    expect(events.map((e) => e.event_type)).toEqual(['draft_created', 'order_confirmed'])
    expect(events.every((e) => e.actor_type === 'merchant' && e.actor_user_id === 'agent-1')).toBe(true)
  })

  it("refuses another workspace's conversation", async () => {
    const r = await createManualOrder(client, {
      accountId: ACCOUNT,
      conversationId: 'conv-x',
      userId: 'agent-1',
      items: [{ product: 'mug', quantity: 1 }],
      paymentMode: 'cod',
    })
    expect(r).toEqual({ ok: false, reason: 'conversation_not_found' })
  })
})

describe('address actions', () => {
  it('requests the address in the customer language', async () => {
    const o = await newOrder()
    const m = messenger()
    expect(await requestAddress(client, m, { accountId: ACCOUNT, orderId: o.orderId, userId: 'agent-1' })).toEqual({ ok: true })
    expect(m.sendText.mock.calls[0][1]).toContain(o.orderRef)
    expect(m.sendText.mock.calls[0][1]).toContain('पिन कोड')
    expect(db.table('whatsapp_commerce_orders')[0].address_status).toBe('collecting')
  })

  it('will not send free text outside the 24-hour window', async () => {
    const o = await newOrder()
    db.table('conversations')[0].customer_service_expires_at = '2026-12-02T00:00:00Z'
    const m = messenger()
    expect(await requestAddress(client, m, { accountId: ACCOUNT, orderId: o.orderId, userId: 'a' })).toEqual({ ok: false, reason: 'window_closed' })
    expect(m.sendText).not.toHaveBeenCalled()
  })

  it('merchant edit makes a new version; then request + resend rotate the token', async () => {
    const o = await newOrder()
    const saved = await editAddressAsMerchant(client, { accountId: ACCOUNT, orderId: o.orderId, userId: 'a', address: ADDRESS })
    expect(saved).toMatchObject({ ok: true, outcome: 'valid', version: 1 })
    expect(db.table('commerce_order_addresses')[0]).toMatchObject({ source: 'merchant' })

    const m = messenger()
    expect(await sendAddressConfirmation(client, m, { accountId: ACCOUNT, orderId: o.orderId, userId: 'a' })).toMatchObject({ ok: true, channel: 'interactive' })
    const first = m.sendInteractive.mock.calls[0][1].buttons[0].id
    expect(await sendAddressConfirmation(client, m, { accountId: ACCOUNT, orderId: o.orderId, userId: 'a' })).toMatchObject({ ok: true })
    expect(m.sendInteractive.mock.calls[1][1].buttons[0].id).not.toBe(first)
  })

  it('address is locked once booked', async () => {
    const o = await newOrder()
    db.table('whatsapp_commerce_orders')[0].fulfillment_status = 'booked'
    expect(await requestAddress(client, messenger(), { accountId: ACCOUNT, orderId: o.orderId, userId: 'a' })).toEqual({ ok: false, reason: 'address_locked' })
    expect(await editAddressAsMerchant(client, { accountId: ACCOUNT, orderId: o.orderId, userId: 'a', address: ADDRESS })).toEqual({ ok: false, reason: 'address_locked' })
  })

  it('parses address forms strictly', () => {
    expect(parseAddressInput({ city: ' Jaipur ', unknown: 'x' })).toMatchObject({ city: 'Jaipur', house: null })
    expect(parseAddressInput({ city: 'x'.repeat(121) })).toBeNull()
    expect(parseAddressInput({ city: 5 })).toBeNull()
    expect(parseAddressInput(null)).toBeNull()
  })
})

describe('order cards', () => {
  it('only offers actions the order is eligible for, and booking only to admins', async () => {
    const o = await newOrder()
    let { orders } = await loadOrderCards(client, { accountId: ACCOUNT, conversationId: 'conv-1', isAdmin: true })
    expect(orders[0]).toMatchObject({ reference: o.orderRef, stage: 'awaiting_address', totalPaise: 59800 })
    expect(orders[0].can).toMatchObject({ requestAddress: true, editAddress: true, requestConfirmation: false, sync: false, book: false, viewTracking: false })
    expect(orders[0].syncBlockers).toEqual(['address_not_confirmed'])

    Object.assign(db.table('whatsapp_commerce_orders')[0], {
      address_status: 'confirmed',
      current_address_id: 'addr-1',
      postbus_order_id: 'pb-1',
      postbus_synced_address_id: 'addr-1',
      postbus_sync_status: 'synced',
      fulfillment_status: 'ready_to_ship',
    })
    db.seed('commerce_order_addresses', [{ id: 'addr-1', account_id: ACCOUNT, order_id: o.orderId, version: 1, status: 'confirmed', ...ADDRESS }])
    ;({ orders } = await loadOrderCards(client, { accountId: ACCOUNT, conversationId: 'conv-1', isAdmin: true }))
    expect(orders[0].can).toMatchObject({ book: true, viewTracking: true, requestAddress: false })
    ;({ orders } = await loadOrderCards(client, { accountId: ACCOUNT, conversationId: 'conv-1', isAdmin: false }))
    expect(orders[0].can.book).toBe(false)
  })

  it('hides PostBus actions until the Merchant API key passed its test', async () => {
    await newOrder()
    db.table('postbus_integrations')[0].merchant_api_last_test_result = 'authentication_failed'
    const { orders, merchantApiConfigured } = await loadOrderCards(client, { accountId: ACCOUNT, conversationId: 'conv-1', isAdmin: true })
    expect(merchantApiConfigured).toBe(false)
    expect(orders[0].can.sync).toBe(false)
  })

  it('never shows another workspace order', async () => {
    await newOrder()
    const { orders } = await loadOrderCards(client, { accountId: 'acct-2', conversationId: 'conv-1', isAdmin: true })
    expect(orders).toEqual([])
  })
})
