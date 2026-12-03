import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  requireRole: vi.fn(),
  createManualOrder: vi.fn(),
  loadOrderCards: vi.fn(),
  editAddressAsMerchant: vi.fn(),
  requestAddress: vi.fn(),
  sendAddressConfirmation: vi.fn(),
}))

vi.mock('@/lib/auth/account', () => ({
  requireRole: mocks.requireRole,
  toErrorResponse: vi.fn((err: unknown) => Response.json({ error: String(err) }, { status: 403 })),
}))
vi.mock('@/lib/automations/admin-client', () => ({ supabaseAdmin: () => ({ admin: true }) }))
vi.mock('@/lib/orders/order-view', () => ({ loadOrderCards: mocks.loadOrderCards }))
vi.mock('@/lib/orders/confirm', () => ({ whatsappOrderMessenger: () => ({}) }))
vi.mock('@/lib/orders/merchant-actions', async (orig) => ({
  ...(await orig<typeof import('@/lib/orders/merchant-actions')>()),
  createManualOrder: mocks.createManualOrder,
  editAddressAsMerchant: mocks.editAddressAsMerchant,
  requestAddress: mocks.requestAddress,
  sendAddressConfirmation: mocks.sendAddressConfirmation,
}))

import { GET, POST } from './route'
import { POST as ACTION } from './[orderId]/actions/route'

const CONV = '11111111-2222-4333-8444-555555555555'
let seq = 0
const post = (body: unknown) => POST(new Request('http://x', { method: 'POST', body: JSON.stringify(body) }))
const act = (body: unknown, orderId = CONV) =>
  ACTION(new Request('http://x', { method: 'POST', body: JSON.stringify(body) }), { params: Promise.resolve({ orderId }) })

beforeEach(() => {
  vi.clearAllMocks()
  mocks.requireRole.mockResolvedValue({ supabase: { rls: true }, accountId: 'acct-1', userId: `u-${++seq}`, role: 'agent' })
})

describe('orders API', () => {
  it('GET reads cards with the RLS client and the caller role', async () => {
    mocks.loadOrderCards.mockResolvedValue({ orders: [], merchantApiConfigured: false })
    const res = await GET(new Request(`http://x/api/commerce/orders?conversationId=${CONV}`))
    expect(res.status).toBe(200)
    expect(mocks.loadOrderCards).toHaveBeenCalledWith({ rls: true }, { accountId: 'acct-1', conversationId: CONV, isAdmin: false })
  })

  it('GET rejects a missing conversation id', async () => {
    const res = await GET(new Request('http://x/api/commerce/orders'))
    expect(res.status).toBe(400)
  })

  it('POST validates items and payment mode', async () => {
    expect((await post({ conversationId: CONV, paymentMode: 'cod', items: [] })).status).toBe(400)
    expect((await post({ conversationId: CONV, paymentMode: 'free', items: [{ product: 'mug', quantity: 1 }] })).status).toBe(400)
    expect(mocks.createManualOrder).not.toHaveBeenCalled()
  })

  it('POST never accepts a price from the client', async () => {
    mocks.createManualOrder.mockResolvedValue({ ok: true, orderRef: 'VC-1', orderId: 'o1', unresolved: [] })
    const res = await post({ conversationId: CONV, paymentMode: 'cod', items: [{ product: 'mug', quantity: 2, price: 1 }] })
    expect(res.status).toBe(200)
    expect(mocks.createManualOrder.mock.calls[0][1].items).toEqual([{ product: 'mug', variant: null, quantity: 2 }])
  })

  it('actions: unknown action and bad address are rejected', async () => {
    expect((await act({ action: 'cancel_everything' })).status).toBe(400)
    expect((await act({ action: 'edit_address', address: { city: 7 } })).status).toBe(400)
    expect(mocks.editAddressAsMerchant).not.toHaveBeenCalled()
  })

  it('actions: maps a refusal to 409', async () => {
    mocks.requestAddress.mockResolvedValue({ ok: false, reason: 'window_closed' })
    const res = await act({ action: 'request_address' })
    expect(res.status).toBe(409)
    expect(mocks.requestAddress).toHaveBeenCalledWith({ admin: true }, {}, expect.objectContaining({ accountId: 'acct-1', orderId: CONV }))
  })
})
