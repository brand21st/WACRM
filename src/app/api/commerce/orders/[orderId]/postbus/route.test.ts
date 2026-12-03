import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  requireRole: vi.fn(),
  requestSync: vi.fn(),
  requestBooking: vi.fn(),
  refreshFromPostBus: vi.fn(),
}))

vi.mock('@/lib/auth/account', () => ({
  requireRole: mocks.requireRole,
  toErrorResponse: vi.fn((err: unknown) => Response.json({ error: String(err) }, { status: 403 })),
}))
vi.mock('@/lib/automations/admin-client', () => ({ supabaseAdmin: () => ({}) }))
vi.mock('@/lib/orders/fulfillment', () => ({
  merchantClientLoader: () => async () => null,
  requestSync: mocks.requestSync,
  requestBooking: mocks.requestBooking,
  refreshFromPostBus: mocks.refreshFromPostBus,
}))

import { POST } from './route'

const ORDER = '11111111-2222-4333-8444-555555555555'
let seq = 0
const call = (body: unknown, orderId = ORDER) =>
  POST(new Request('http://x', { method: 'POST', body: JSON.stringify(body) }), { params: Promise.resolve({ orderId }) })

beforeEach(() => {
  vi.clearAllMocks()
  mocks.requireRole.mockResolvedValue({ accountId: 'acct-1', userId: `u-${++seq}` })
})

describe('POST /api/commerce/orders/[orderId]/postbus', () => {
  it('rejects unknown actions', async () => {
    const res = await call({ action: 'delete' })
    expect(res.status).toBe(400)
  })

  it('booking needs admin; sync needs agent', async () => {
    mocks.requestBooking.mockResolvedValue({ ok: true, status: 'succeeded' })
    mocks.requestSync.mockResolvedValue({ ok: true, status: 'succeeded' })
    await call({ action: 'book', package: { weight_grams: 500 } })
    expect(mocks.requireRole).toHaveBeenLastCalledWith('admin')
    await call({ action: 'sync' })
    expect(mocks.requireRole).toHaveBeenLastCalledWith('agent')
  })

  it('scopes to the caller workspace and passes a validated package', async () => {
    mocks.requestBooking.mockResolvedValue({ ok: true, status: 'succeeded' })
    const res = await call({ action: 'book', package: { weight_grams: 499.6 } })
    expect(res.status).toBe(200)
    expect(mocks.requestBooking).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ accountId: 'acct-1', orderId: ORDER, package: { weight_grams: 500 } }),
    )
  })

  it('rejects silly package sizes', async () => {
    const res = await call({ action: 'book', package: { weight_grams: 999_999 } })
    expect(res.status).toBe(400)
    expect(mocks.requestBooking).not.toHaveBeenCalled()
  })

  it('returns blockers as 409', async () => {
    mocks.requestSync.mockResolvedValue({ ok: false, reason: 'not_eligible', blockers: ['address_not_confirmed'] })
    const res = await call({ action: 'sync' })
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ ok: false, reason: 'not_eligible', blockers: ['address_not_confirmed'] })
  })

  it('404s malformed ids without touching the service', async () => {
    const res = await call({ action: 'refresh' }, 'not-a-uuid')
    expect(res.status).toBe(404)
    expect(mocks.refreshFromPostBus).not.toHaveBeenCalled()
  })

  it('auth failures stop before any work', async () => {
    mocks.requireRole.mockRejectedValueOnce(new Error('forbidden'))
    const res = await call({ action: 'book' })
    expect(res.status).toBe(403)
    expect(mocks.requestBooking).not.toHaveBeenCalled()
  })
})
