import { describe, expect, it, vi } from 'vitest'

import {
  DEFAULT_MERCHANT_API_BASE_URL,
  MerchantApiError,
  PostBusMerchantClient,
  looksLikeMerchantApiKey,
  missingMerchantScopes,
  parseRetryAfter,
} from './merchant-client'

const KEY = 'pb_live_abcd1234_secretsecret'

function client(fetchImpl: typeof fetch, baseUrl?: string) {
  return new PostBusMerchantClient({ apiKey: KEY, baseUrl, fetchImpl })
}

function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  })
}

async function caught(p: Promise<unknown>): Promise<MerchantApiError> {
  try {
    await p
  } catch (err) {
    if (err instanceof MerchantApiError) return err
    throw err
  }
  throw new Error('expected MerchantApiError')
}

describe('PostBusMerchantClient', () => {
  it('rejects malformed keys before any network call', () => {
    expect(() => new PostBusMerchantClient({ apiKey: 'sk_live_x' })).toThrow(MerchantApiError)
    expect(looksLikeMerchantApiKey(KEY)).toBe(true)
  })

  it('calls GET /me on the default base URL with a bearer token', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse(200, {
        success: true,
        data: { organization: { name: 'Acme' }, scopes: ['orders:read'] },
        meta: { request_id: 'req-1' },
      }),
    )
    const res = await client(fetchImpl as unknown as typeof fetch).me()
    expect(res.data.organization.name).toBe('Acme')
    expect(res.requestId).toBe('req-1')
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe(`${DEFAULT_MERCHANT_API_BASE_URL}/me`)
    expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${KEY}`)
    expect(init.redirect).toBe('error')
  })

  it('sends Idempotency-Key on order create and book', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(201, { success: true, data: { id: 'o1', status: 'READY' } }))
    const c = client(fetchImpl as unknown as typeof fetch)
    await c.createOrder(
      {
        external_order_id: 'vachat:1',
        customer: { name: 'A', phone: '9876543210' },
        shipping_address: { line1: 'x', city: 'Kochi', state: 'Kerala', pincode: '682001' },
        payment_status: 'COD',
        line_items: [{ title: 'Shirt', quantity: 1 }],
      },
      'vachat:create_order:1:1',
    )
    await c.bookOrder('o1', { weight_grams: 500 }, 'vachat:book:1:1')
    const headers = fetchImpl.mock.calls.map(
      (call) => ((call as unknown as [string, RequestInit])[1].headers as Record<string, string>)['Idempotency-Key'],
    )
    expect(headers).toEqual(['vachat:create_order:1:1', 'vachat:book:1:1'])
  })

  it('rejects a non-HTTPS / private base URL', () => {
    expect(() => client(vi.fn() as unknown as typeof fetch, 'http://postbus.in')).toThrow(MerchantApiError)
    expect(() => client(vi.fn() as unknown as typeof fetch, 'https://localhost/api')).toThrow(MerchantApiError)
  })

  it('maps auth errors as non-retryable', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse(401, { success: false, error: { code: 'INVALID_API_KEY', message: 'bad' } }),
    )
    const err = await caught(client(fetchImpl as unknown as typeof fetch).me())
    expect(err.kind).toBe('auth')
    expect(err.retryable).toBe(false)
  })

  it('maps 429 with Retry-After', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse(429, { success: false, error: { code: 'RATE_LIMIT_EXCEEDED' } }, { 'retry-after': '12' }),
    )
    const err = await caught(client(fetchImpl as unknown as typeof fetch).me())
    expect(err.kind).toBe('rate_limited')
    expect(err.retryAfterMs).toBe(12_000)
    expect(err.retryable).toBe(true)
  })

  it('treats a 5xx on a write as uncertain, on a read as unavailable', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(503, { success: false, error: { code: 'UPSTREAM_SERVICE_UNAVAILABLE' } }))
    const c = client(fetchImpl as unknown as typeof fetch)
    expect((await caught(c.getOrder('o1'))).kind).toBe('unavailable')
    expect((await caught(c.bookOrder('o1', {}, 'k'))).kind).toBe('uncertain')
  })

  it('treats a timeout on a write as uncertain', async () => {
    const fetchImpl = vi.fn(async () => {
      const e = new Error('timed out')
      e.name = 'TimeoutError'
      throw e
    })
    const err = await caught(client(fetchImpl as unknown as typeof fetch).bookOrder('o1', {}, 'k'))
    expect(err.kind).toBe('uncertain')
    expect(err.code).toBe('TIMEOUT')
  })

  it('maps validation and conflict errors with details', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse(422, {
          success: false,
          error: { code: 'VALIDATION_ERROR', details: [{ field: 'shipping_address.pincode', message: 'Invalid' }] },
        }),
      )
      .mockResolvedValueOnce(jsonResponse(409, { success: false, error: { code: 'BOOKING_NOT_ALLOWED' } }))
    const c = client(fetchImpl as unknown as typeof fetch)
    const v = await caught(c.patchOrder('o1', {}))
    expect(v.kind).toBe('validation')
    expect(v.details[0].field).toBe('shipping_address.pincode')
    expect((await caught(c.bookOrder('o1', {}, 'k'))).kind).toBe('conflict')
  })

  it('builds list queries without empty params', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(200, { success: true, data: { items: [], next_cursor: null } }))
    await client(fetchImpl as unknown as typeof fetch).listOrders({ updated_since: '2026-01-01T00:00:00Z', cursor: '' })
    const [url] = fetchImpl.mock.calls[0] as unknown as [string]
    expect(url).toBe(`${DEFAULT_MERCHANT_API_BASE_URL}/orders?updated_since=2026-01-01T00%3A00%3A00Z`)
  })
})

describe('helpers', () => {
  it('parseRetryAfter handles seconds, dates and caps', () => {
    expect(parseRetryAfter('5')).toBe(5000)
    expect(parseRetryAfter(null)).toBeNull()
    expect(parseRetryAfter('99999')).toBe(600_000)
    expect(parseRetryAfter(new Date(1_000_000 + 3000).toUTCString(), 1_000_000)).toBeLessThanOrEqual(3000)
  })

  it('missingMerchantScopes lists what the key lacks', () => {
    expect(missingMerchantScopes(['orders:read', 'orders:write'])).toEqual([
      'shipments:read',
      'shipments:book',
      'tracking:read',
    ])
  })
})
