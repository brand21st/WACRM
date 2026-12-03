import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ requireRole: vi.fn() }))

vi.mock('@/lib/auth/account', () => ({
  requireRole: mocks.requireRole,
  toErrorResponse: vi.fn((err: unknown) =>
    Response.json({ error: String(err) }, { status: 500 }),
  ),
}))

vi.mock('@/lib/whatsapp/encryption', () => ({
  decrypt: (s: string) => s.replace(/^enc\(|\)$/g, ''),
}))

import { POST } from './route'

function db(row: Record<string, unknown> | null) {
  const updates: Record<string, unknown>[] = []
  return {
    updates,
    client: {
      from: () => ({
        select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: row, error: null }) }) }),
        update: (payload: Record<string, unknown>) => {
          updates.push(payload)
          return { eq: async () => ({ error: null }) }
        },
      }),
    },
  }
}

const ROW = {
  id: 'row-1',
  account_id: 'acct-1',
  merchant_api_key_encrypted: 'enc(pb_live_testkey_abcdef12)',
  merchant_api_base_url: null,
}

let userSeq = 0
function as(client: unknown) {
  userSeq += 1
  mocks.requireRole.mockResolvedValue({ supabase: client, accountId: 'acct-1', userId: `u-test-${userSeq}` })
}

beforeEach(() => mocks.requireRole.mockReset())
afterEach(() => vi.unstubAllGlobals())

describe('POST /api/postbus/order-automation/test', () => {
  it('needs a saved key', async () => {
    const d = db({ ...ROW, merchant_api_key_encrypted: null })
    as(d.client)
    const res = await POST()
    expect(res.status).toBe(400)
    expect((await res.json()).code).toBe('configuration_missing')
  })

  it('records success and scopes from GET /me', async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({
        success: true,
        data: {
          organization: { name: 'Acme' },
          scopes: ['orders:read', 'orders:write', 'shipments:read', 'shipments:book', 'tracking:read'],
        },
      }),
    )
    vi.stubGlobal('fetch', fetchMock)
    const d = db(ROW)
    as(d.client)
    const res = await POST()
    const body = await res.json()
    expect(body).toMatchObject({ ok: true, code: 'connection_successful', organization_name: 'Acme' })
    expect(d.updates[0].merchant_api_last_test_result).toBe('connection_successful')
    expect(String((fetchMock.mock.calls[0] as unknown as [string])[0])).toBe(
      'https://www.postbus.in/api/merchant/v1/me',
    )
  })

  it('flags missing scopes', async () => {
    vi.stubGlobal('fetch', vi.fn(async () =>
      Response.json({ success: true, data: { organization: { name: 'Acme' }, scopes: ['orders:read'] } }),
    ))
    const d = db(ROW)
    as(d.client)
    const body = await (await POST()).json()
    expect(body.code).toBe('missing_scopes')
    expect(body.missing_scopes).toContain('shipments:book')
  })

  it('maps an invalid key to authentication_failed', async () => {
    vi.stubGlobal('fetch', vi.fn(async () =>
      Response.json({ success: false, error: { code: 'INVALID_API_KEY' } }, { status: 401 }),
    ))
    const d = db(ROW)
    as(d.client)
    const res = await POST()
    expect(res.status).toBe(502)
    expect((await res.json()).code).toBe('authentication_failed')
    expect(d.updates[0].merchant_api_scopes).toEqual([])
  })
})
