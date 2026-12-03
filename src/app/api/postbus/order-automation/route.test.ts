import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getCurrentAccount: vi.fn(),
  requireRole: vi.fn(),
}))

vi.mock('@/lib/auth/account', () => ({
  getCurrentAccount: mocks.getCurrentAccount,
  requireRole: mocks.requireRole,
  toErrorResponse: vi.fn((err: unknown) =>
    Response.json({ error: String(err) }, { status: 500 }),
  ),
}))

vi.mock('@/lib/whatsapp/encryption', () => ({
  encrypt: (s: string) => `enc(${s})`,
  decrypt: (s: string) => s.replace(/^enc\(|\)$/g, ''),
}))

import { GET, PUT } from './route'

type Row = Record<string, unknown>

/** Minimal postbus_integrations fake scoped to one account. */
function fakeDb(initial: Row | null) {
  const state: { row: Row | null; writes: Row[] } = { row: initial, writes: [] }
  const single = async () => ({ data: state.row, error: null })
  const db = {
    from: (table: string) => {
      expect(table).toBe('postbus_integrations')
      return {
        select: () => ({
          eq: (_col: string, accountId: string) => {
            expect(accountId).toBe('acct-1')
            return { maybeSingle: single }
          },
        }),
        update: (payload: Row) => {
          state.writes.push(payload)
          state.row = { ...(state.row ?? {}), ...payload }
          return { eq: () => ({ select: () => ({ single }) }) }
        },
        insert: (payload: Row) => {
          state.writes.push(payload)
          state.row = { id: 'row-new', ...payload }
          return { select: () => ({ single }) }
        },
      }
    },
  }
  return { db, state }
}

const SECRET = 'enc(pb_live_storedkey_secret123)'

function put(body: unknown) {
  return PUT(
    new Request('http://localhost/api/postbus/order-automation', {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  )
}

beforeEach(() => {
  mocks.getCurrentAccount.mockReset()
  mocks.requireRole.mockReset()
})

describe('GET /api/postbus/order-automation', () => {
  it('never returns the Merchant API key', async () => {
    const { db } = fakeDb({
      id: 'row-1',
      account_id: 'acct-1',
      order_automation: { toggles: { auto_order_detection: true } },
      merchant_api_key_encrypted: SECRET,
      merchant_api_scopes: [],
    })
    mocks.getCurrentAccount.mockResolvedValue({ supabase: db, accountId: 'acct-1' })
    const res = await GET()
    const body = await res.json()
    expect(body.has_merchant_api_key).toBe(true)
    expect(body.settings.toggles.auto_order_detection).toBe(true)
    expect(body.settings.toggles.automatic_fulfillment).toBe(false)
    expect(JSON.stringify(body)).not.toContain('pb_live_')
    expect(JSON.stringify(body)).not.toContain('storedkey')
  })

  it('returns all-off defaults when there is no row', async () => {
    const { db } = fakeDb(null)
    mocks.getCurrentAccount.mockResolvedValue({ supabase: db, accountId: 'acct-1' })
    const body = await (await GET()).json()
    expect(body.has_merchant_api_key).toBe(false)
    expect(Object.values(body.settings.toggles).every((v) => v === false)).toBe(true)
  })
})

describe('PUT /api/postbus/order-automation', () => {
  it('refuses to enable PostBus sync without a key', async () => {
    const { db, state } = fakeDb(null)
    mocks.requireRole.mockResolvedValue({ supabase: db, accountId: 'acct-1', userId: 'u-put-1' })
    const res = await put({ order_automation: { toggles: { auto_order_sync: true } } })
    expect(res.status).toBe(400)
    expect((await res.json()).field).toBe('toggles.auto_order_sync')
    expect(state.writes).toHaveLength(0)
  })

  it('encrypts a new key, resets the test result and enables sync', async () => {
    const { db, state } = fakeDb({
      id: 'row-1',
      account_id: 'acct-1',
      order_automation: {},
      merchant_api_key_encrypted: null,
      merchant_api_last_tested_at: '2026-01-01T00:00:00Z',
      merchant_api_last_test_result: 'connection_successful',
    })
    mocks.requireRole.mockResolvedValue({ supabase: db, accountId: 'acct-1', userId: 'u-put-2' })
    const res = await put({
      merchant_api_key: 'pb_live_newkey_abcdef123',
      order_automation: { toggles: { auto_order_sync: true } },
    })
    expect(res.status).toBe(200)
    const write = state.writes[0]
    expect(write.merchant_api_key_encrypted).toBe('enc(pb_live_newkey_abcdef123)')
    expect(write.merchant_api_last_test_result).toBeNull()
    const body = await res.json()
    expect(body.settings.toggles.auto_order_sync).toBe(true)
    expect(JSON.stringify(body)).not.toContain('pb_live_')
  })

  it('keeps the stored key when the masked value is sent back', async () => {
    const { db, state } = fakeDb({
      id: 'row-1',
      account_id: 'acct-1',
      order_automation: {},
      merchant_api_key_encrypted: SECRET,
      merchant_api_last_test_result: 'connection_successful',
    })
    mocks.requireRole.mockResolvedValue({ supabase: db, accountId: 'acct-1', userId: 'u-put-3' })
    const res = await put({
      merchant_api_key: '••••••••',
      order_automation: { toggles: { automatic_fulfillment: true } },
    })
    expect(res.status).toBe(200)
    expect(state.writes[0].merchant_api_key_encrypted).toBe(SECRET)
    expect('merchant_api_last_test_result' in state.writes[0]).toBe(false)
  })

  it('rejects keys that are not PostBus Merchant API keys', async () => {
    const { db } = fakeDb(null)
    mocks.requireRole.mockResolvedValue({ supabase: db, accountId: 'acct-1', userId: 'u-put-4' })
    const res = await put({ merchant_api_key: 'wacrm_live_xyz' })
    expect(res.status).toBe(400)
  })

  it('rejects a private base URL', async () => {
    const { db } = fakeDb(null)
    mocks.requireRole.mockResolvedValue({ supabase: db, accountId: 'acct-1', userId: 'u-put-5' })
    const res = await put({ merchant_api_base_url: 'https://10.0.0.5/api' })
    expect(res.status).toBe(400)
  })

  it('removing the key also requires turning sync off', async () => {
    const { db } = fakeDb({
      id: 'row-1',
      account_id: 'acct-1',
      order_automation: { toggles: { auto_order_sync: true } },
      merchant_api_key_encrypted: SECRET,
    })
    mocks.requireRole.mockResolvedValue({ supabase: db, accountId: 'acct-1', userId: 'u-put-6' })
    const res = await put({ merchant_api_key: '' })
    expect(res.status).toBe(400)
  })
})
