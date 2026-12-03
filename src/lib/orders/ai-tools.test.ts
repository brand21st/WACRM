import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'

import type { CatalogProduct, CatalogVariant } from '@/lib/catalog/core/types'

const catalog = new Map<string, CatalogProduct>()
vi.mock('@/lib/catalog/search/lookup', () => ({
  lookupCatalogProduct: vi.fn(async (_db: unknown, accountId: string, id: string) => {
    const p = catalog.get(id)
    return p && p.accountId === accountId ? p : null
  }),
}))
const savedAddresses = vi.fn<(...args: unknown[]) => Promise<unknown[]>>(async () => [])
vi.mock('@/lib/commerce/saved-addresses', () => ({
  loadSavedAddressRows: (...args: unknown[]) => savedAddresses(...args),
  rememberSavedAddress: vi.fn(async () => undefined),
}))
vi.mock('@/lib/whatsapp/send-message', () => ({ sendMessageToConversation: vi.fn() }))

import { FakeDb } from './__fixtures__/fake-db'
import { bindOrderTools, type OrderToolContext } from './ai-tools'
import type { OrderMessenger } from './confirm'
import { isOrderConfirmationYes, pickVariant } from './draft'
import { defaultOrderAutomationSettings, type OrderAutomationSettings } from './settings'

const ACCOUNT = 'acct-1'
const T0 = new Date('2026-12-03T10:00:00Z')

function variant(p: Partial<CatalogVariant> & { id: string }): CatalogVariant {
  return {
    accountId: ACCOUNT,
    productId: 'p-saree',
    title: 'Default',
    sku: null,
    price: 1499,
    compareAtPrice: null,
    currency: 'INR',
    available: true,
    inventoryQuantity: null,
    options: [],
    sortOrder: 0,
    retailerId: p.id,
    ...p,
  }
}

function product(p: Partial<CatalogProduct> & { id: string; handle: string; variants: CatalogVariant[] }): CatalogProduct {
  return {
    accountId: ACCOUNT,
    title: p.handle,
    description: '',
    status: 'active',
    brand: null,
    productUrl: null,
    currency: 'INR',
    priceMin: null,
    priceMax: null,
    origin: 'manual',
    locked: false,
    publishedAt: null,
    createdAt: '',
    updatedAt: '',
    media: [],
    externalIds: [],
    ...p,
  } as CatalogProduct
}

function settings(patch: Partial<OrderAutomationSettings['toggles']> = {}): OrderAutomationSettings {
  const s = defaultOrderAutomationSettings()
  s.toggles.auto_order_detection = true
  s.toggles.ai_address_collection = true
  s.toggles.address_confirmation = true
  Object.assign(s.toggles, patch)
  return s
}

function messenger(): OrderMessenger {
  let n = 0
  const sent = async () => ({ messageId: `m-${++n}`, whatsappMessageId: `wamid-${n}` })
  return {
    sendInteractive: vi.fn<OrderMessenger['sendInteractive']>(sent),
    sendText: vi.fn<OrderMessenger['sendText']>(sent),
    sendTemplate: vi.fn<OrderMessenger['sendTemplate']>(sent),
  }
}

let db: FakeDb
let client: SupabaseClient

function ctx(patch: Partial<OrderToolContext> = {}): OrderToolContext {
  return {
    accountId: ACCOUNT,
    conversationId: 'conv-1',
    contactId: 'contact-1',
    contactPhone: '+919847012345',
    customerText: 'I want 2 red sarees',
    turnStartedAt: T0,
    language: 'en',
    settings: settings(),
    messenger: messenger(),
    pinLookup: null,
    ...patch,
  }
}

async function call(c: OrderToolContext, name: string, args: Record<string, unknown> = {}) {
  const bound = bindOrderTools(client, c)
  return JSON.parse(await bound.executeTool(name, args)) as Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(T0)
  db = new FakeDb()
  client = db as unknown as SupabaseClient
  catalog.clear()
  savedAddresses.mockReset()
  savedAddresses.mockResolvedValue([])
  catalog.set(
    'saree',
    product({
      id: 'p-saree',
      handle: 'saree',
      title: 'Silk Saree',
      variants: [
        variant({ id: 'v-red', title: 'Red', options: [{ name: 'Colour', value: 'Red' }], price: 1499 }),
        variant({ id: 'v-blue', title: 'Blue', options: [{ name: 'Colour', value: 'Blue' }], price: 1599 }),
      ],
    }),
  )
  catalog.set('mug', product({ id: 'p-mug', handle: 'mug', title: 'Mug', variants: [variant({ id: 'v-mug', productId: 'p-mug', price: 299 })] }))
  catalog.set('noprice', product({ id: 'p-np', handle: 'noprice', variants: [variant({ id: 'v-np', price: null })] }))
  db.seed('conversations', [{ id: 'conv-1', account_id: ACCOUNT, customer_service_expires_at: '2026-12-04T00:00:00Z' }])
})

describe('binding', () => {
  it('binds nothing when both order toggles are off', () => {
    const s = defaultOrderAutomationSettings()
    const bound = bindOrderTools(client, ctx({ settings: s }))
    expect(bound.tools).toEqual([])
    expect(bound.promptRules).toBeNull()
  })

  it('binds only address tools when detection is off', () => {
    const bound = bindOrderTools(client, ctx({ settings: settings({ auto_order_detection: false }) }))
    const names = bound.tools.map((t) => t.name)
    expect(names).toContain('record_address_fields')
    expect(names).not.toContain('record_order_details')
    expect(names).not.toContain('confirm_order')
  })
})

describe('draft orders', () => {
  it('creates a draft with catalog prices, never confirmed', async () => {
    const r = await call(ctx(), 'record_order_details', {
      items: [{ product: 'saree', variant: 'red', quantity: 2, price: 1 }],
      payment_mode: 'cod',
    })
    expect(r).toMatchObject({ ok: true, status: 'draft', total: 2998 })
    const order = db.table('whatsapp_commerce_orders')[0]
    expect(order).toMatchObject({
      status: 'automation',
      source: 'ai_detected',
      confirmation_status: 'draft',
      total_value: 299800,
      payment_mode: 'cod',
    })
    expect(order.reference_id).toMatch(/^VC-[0-9A-F]{10}$/)
  })

  it('asks for a variant instead of guessing, and leaves unpriced items unresolved', async () => {
    const r = await call(ctx(), 'record_order_details', {
      items: [
        { product: 'saree', quantity: 1 },
        { product: 'noprice', quantity: 1 },
        { product: 'mug', quantity: 1 },
      ],
    })
    expect(r.ok).toBe(true)
    expect(r.total).toBe(299)
    expect(r.unresolved).toEqual([
      expect.objectContaining({ reason: 'variant_required', variant_options: ['Red', 'Blue'] }),
      expect.objectContaining({ reason: 'price_unavailable' }),
    ])
  })

  it('refuses products from another workspace', async () => {
    catalog.set('foreign', product({ id: 'p-f', handle: 'foreign', accountId: 'other', variants: [variant({ id: 'v-f' })] }))
    const r = await call(ctx(), 'record_order_details', { items: [{ product: 'foreign', quantity: 1 }] })
    expect(r).toMatchObject({ ok: false, error: 'nothing_resolved' })
    expect(db.table('whatsapp_commerce_orders')).toHaveLength(0)
  })

  it('keeps several active orders apart and lists them', async () => {
    await call(ctx(), 'record_order_details', { items: [{ product: 'mug', quantity: 1 }] })
    await call(ctx(), 'record_order_details', { items: [{ product: 'saree', variant: 'blue', quantity: 1 }] })
    const list = await call(ctx(), 'get_active_orders')
    expect(list.orders).toHaveLength(2)
    expect(list.orders.map((o: { total: number }) => o.total).sort()).toEqual([1599, 299])
  })
})

describe('confirmation guard', () => {
  async function draftAndSummary() {
    const d = await call(ctx(), 'record_order_details', { items: [{ product: 'mug', quantity: 2 }] })
    const s = await call(ctx(), 'request_order_confirmation', { order_ref: d.order_ref, payment_mode: 'cod' })
    expect(s.ok).toBe(true)
    expect(s.summary).toContain('Total: ₹598')
    return d.order_ref as string
  }

  it('never confirms in the same turn the summary was shown', async () => {
    const ref = await draftAndSummary()
    const r = await call(ctx({ customerText: 'yes' }), 'confirm_order', { order_ref: ref })
    expect(r).toMatchObject({ ok: false, error: 'summary_not_shown' })
  })

  it('needs an explicit yes from the customer in a later turn', async () => {
    const ref = await draftAndSummary()
    vi.setSystemTime(new Date(T0.getTime() + 60_000))
    const later = new Date(T0.getTime() + 60_000)
    const maybe = await call(ctx({ customerText: 'hmm maybe, is it cotton?', turnStartedAt: later }), 'confirm_order', { order_ref: ref })
    expect(maybe).toMatchObject({ ok: false, error: 'no_customer_yes' })
    const yes = await call(ctx({ customerText: 'ശരി', turnStartedAt: later }), 'confirm_order', { order_ref: ref })
    expect(yes).toMatchObject({ ok: true, status: 'confirmed' })
    expect(db.table('whatsapp_commerce_orders')[0]).toMatchObject({ confirmation_status: 'confirmed', order_confirmed_by: 'customer_chat' })
  })

  it('requires a payment preference before showing the summary', async () => {
    const d = await call(ctx(), 'record_order_details', { items: [{ product: 'mug', quantity: 1 }] })
    const s = await call(ctx(), 'request_order_confirmation', { order_ref: d.order_ref })
    expect(s).toMatchObject({ ok: false, error: 'payment_mode_required' })
  })

  it('editing items after the summary invalidates it', async () => {
    const ref = await draftAndSummary()
    await call(ctx(), 'record_order_details', { order_ref: ref, items: [{ product: 'mug', quantity: 3 }] })
    const later = new Date(T0.getTime() + 60_000)
    const r = await call(ctx({ customerText: 'yes', turnStartedAt: later }), 'confirm_order', { order_ref: ref })
    expect(r).toMatchObject({ ok: false, error: 'summary_not_shown' })
  })

  it('cannot touch another conversation order', async () => {
    const ref = await draftAndSummary()
    const r = await call(ctx({ conversationId: 'conv-2', customerText: 'yes', turnStartedAt: new Date(T0.getTime() + 60_000) }), 'confirm_order', { order_ref: ref })
    expect(r).toMatchObject({ ok: false, error: 'order_not_found' })
  })
})

describe('address collection', () => {
  async function confirmedOrder() {
    const d = await call(ctx(), 'record_order_details', { items: [{ product: 'mug', quantity: 1 }], payment_mode: 'cod' })
    await call(ctx(), 'request_order_confirmation', { order_ref: d.order_ref })
    const later = new Date(T0.getTime() + 60_000)
    vi.setSystemTime(later)
    await call(ctx({ customerText: 'yes', turnStartedAt: later }), 'confirm_order', { order_ref: d.order_ref })
    return d.order_ref as string
  }

  it('reports only missing fields and keeps what it already has', async () => {
    const ref = await confirmedOrder()
    const first = await call(ctx(), 'record_address_fields', {
      order_ref: ref,
      fields: { receiver_name: 'Anu Joseph', city: 'Ernakulam', pincode: '682011' },
    })
    expect(first).toMatchObject({ ok: true, complete: false })
    expect(first.missing_fields).toEqual(['mobile', 'house', 'street', 'state'])

    const c = ctx()
    const second = await call(c, 'record_address_fields', {
      order_ref: ref,
      use_whatsapp_number: true,
      fields: { house: 'Rose Villa, House 12', street: 'MG Road', state: 'Kerala' },
    })
    expect(second).toMatchObject({ ok: true, complete: true, confirmation_message_sent: true })
    expect(c.messenger.sendInteractive).toHaveBeenCalledTimes(1)
    const latest = db.table('commerce_order_addresses').at(-1)!
    expect(latest).toMatchObject({ receiver_name: 'Anu Joseph', mobile: '9847012345', pincode: '682011' })
  })

  it('uses a saved address for a returning customer', async () => {
    savedAddresses.mockResolvedValue([
      {
        id: 'sa-1',
        beneficiary: { name: 'Anu Joseph', address_line1: 'Rose Villa, House 12', address_line2: 'MG Road', city: 'Ernakulam', state: 'Kerala', postal_code: '682011', country: 'IN' },
        formValues: {},
      },
    ])
    const ref = await confirmedOrder()
    const list = await call(ctx(), 'get_active_orders')
    expect(list.saved_addresses).toEqual([{ index: 1, summary: 'Rose Villa, House 12, Ernakulam, 682011' }])
    const r = await call(ctx(), 'record_address_fields', { order_ref: ref, use_saved_address: 1 })
    expect(r.missing_fields).toEqual(['mobile'])
  })

  it('with PIN validation on and no trusted directory, never claims the address is confirmed', async () => {
    const ref = await confirmedOrder()
    const c = ctx({ settings: settings({ pin_code_validation: true }) })
    const r = await call(c, 'record_address_fields', {
      order_ref: ref,
      fields: { receiver_name: 'Anu', mobile: '9847012345', house: 'House 12', street: 'MG Road', city: 'Kochi', state: 'Kerala', pincode: '682011' },
    })
    expect(r).toMatchObject({ ok: true, validation: 'pending_review' })
    expect(c.messenger.sendInteractive).not.toHaveBeenCalled()
  })

  it('does not send the Confirm Address message for an unconfirmed draft', async () => {
    const d = await call(ctx(), 'record_order_details', { items: [{ product: 'mug', quantity: 1 }] })
    const c = ctx()
    const r = await call(c, 'record_address_fields', {
      order_ref: d.order_ref,
      fields: { receiver_name: 'Anu', mobile: '9847012345', house: 'House 12', street: 'MG Road', city: 'Kochi', state: 'Kerala', pincode: '682011' },
    })
    expect(r).toMatchObject({ ok: true, complete: true })
    expect(c.messenger.sendInteractive).not.toHaveBeenCalled()
  })
})

describe('helpers', () => {
  it.each([
    ['yes', true],
    ['Yes!', true],
    ['ok 👍', true],
    ['हाँ', true],
    ['சரி', true],
    ['yes but change colour', false],
    ['no', false],
    ['is it cotton?', false],
    ['', false],
  ])('isOrderConfirmationYes(%j) = %s', (text, want) => {
    expect(isOrderConfirmationYes(text)).toBe(want)
  })

  it('pickVariant matches option values loosely but not ambiguously', () => {
    const p = catalog.get('saree')!
    expect(pickVariant(p, 'RED')).toMatchObject({ variant: { id: 'v-red' } })
    expect(pickVariant(p, 'green')).toMatchObject({ error: 'variant_not_found' })
  })
})
