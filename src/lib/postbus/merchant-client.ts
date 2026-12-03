/**
 * PostBus Merchant API v1 client — server-side only.
 *
 * Contract: PostBus `docs/merchant-api/POSTBUS_API_REFERENCE.md`.
 * - Auth: `Authorization: Bearer pb_live_…` (one key = one PostBus org)
 * - `Idempotency-Key` on POST /orders, POST /orders/bulk, POST /orders/{id}/book
 * - Envelope: `{ success, data, meta.request_id }` / `{ success:false, error }`
 * - 429 carries `Retry-After`
 *
 * The decrypted key lives only inside this module's calls. It is never
 * logged, returned to a client, or handed to the AI model.
 */

import { parsePostBusApiBaseUrl } from './url'

export const DEFAULT_MERCHANT_API_BASE_URL = 'https://www.postbus.in/api/merchant/v1'

/** Scopes Vachat's order automation needs on the PostBus key. */
export const REQUIRED_MERCHANT_SCOPES = [
  'orders:read',
  'orders:write',
  'shipments:read',
  'shipments:book',
  'tracking:read',
] as const

const DEFAULT_TIMEOUT_MS = 15_000
const KEY_PATTERN = /^pb_live_[A-Za-z0-9_-]{8,}$/

export function looksLikeMerchantApiKey(raw: string): boolean {
  return KEY_PATTERN.test(raw.trim())
}

export type MerchantApiErrorKind =
  /** Bad / revoked / expired key or missing scope — fix config, don't retry. */
  | 'auth'
  /** Request rejected as invalid — fix data, don't retry. */
  | 'validation'
  /** Business rule (DUPLICATE_ORDER, BOOKING_NOT_ALLOWED, locked) — don't retry blindly. */
  | 'conflict'
  | 'not_found'
  /** 429 — retry after `retryAfterMs`. */
  | 'rate_limited'
  /** 5xx / upstream down — safe to retry reads; writes must verify first. */
  | 'unavailable'
  /** Network failure or timeout — the write may or may not have happened. */
  | 'uncertain'

export class MerchantApiError extends Error {
  constructor(
    readonly kind: MerchantApiErrorKind,
    readonly code: string,
    message: string,
    readonly httpStatus: number | null,
    readonly requestId: string | null = null,
    readonly retryAfterMs: number | null = null,
    readonly details: Array<{ field?: string; message?: string }> = [],
  ) {
    super(message)
    this.name = 'MerchantApiError'
  }

  /** Whether a background job may try again later. */
  get retryable(): boolean {
    return this.kind === 'rate_limited' || this.kind === 'unavailable' || this.kind === 'uncertain'
  }
}

function kindFor(status: number, code: string): MerchantApiErrorKind {
  if (status === 401 || status === 403) return 'auth'
  if (
    code === 'INVALID_API_KEY' ||
    code === 'API_KEY_REVOKED' ||
    code === 'API_KEY_EXPIRED' ||
    code === 'INSUFFICIENT_SCOPE'
  ) {
    return 'auth'
  }
  if (status === 429 || code === 'RATE_LIMIT_EXCEEDED') return 'rate_limited'
  if (status === 404 || code === 'RESOURCE_NOT_FOUND') return 'not_found'
  if (status === 409 || code === 'DUPLICATE_ORDER' || code === 'IDEMPOTENCY_CONFLICT' || code === 'BOOKING_NOT_ALLOWED') {
    return 'conflict'
  }
  if (status === 400 || status === 422 || code === 'VALIDATION_ERROR') return 'validation'
  return 'unavailable'
}

/** `Retry-After` is seconds or an HTTP date. Capped at 10 minutes. */
export function parseRetryAfter(value: string | null, now = Date.now()): number | null {
  if (!value) return null
  const seconds = Number(value)
  let ms: number | null = null
  if (Number.isFinite(seconds)) ms = seconds * 1000
  else {
    const at = Date.parse(value)
    if (Number.isFinite(at)) ms = at - now
  }
  if (ms == null) return null
  return Math.min(Math.max(0, Math.round(ms)), 10 * 60_000)
}

export interface MerchantIdentity {
  api_key: { id: string; prefix: string }
  organization: { name: string }
  scopes: string[]
  api_version: string
  capabilities: string[]
}

/** PostBus `Address` schema (openapi.yaml): no separate landmark/district. */
export interface MerchantAddress {
  name?: string
  phone?: string
  line1: string
  line2?: string
  city: string
  state: string
  pincode: string
  country?: string
}

export interface MerchantCreateOrder {
  external_order_id: string
  customer: { name: string; phone: string; email?: string }
  shipping_address: MerchantAddress
  billing_same_as_shipping?: boolean
  payment_status: 'PENDING' | 'PAID' | 'PARTIAL' | 'COD' | 'REFUNDED' | 'FAILED'
  amount_paid?: number
  extra_cod_charge?: number
  metadata?: Record<string, unknown>
  line_items: Array<{
    title?: string
    product_id?: string
    sku?: string
    quantity: number
    unit_price?: number
    weight_grams?: number
  }>
  india_post_service?: 'SP_INLAND_PARCEL' | 'BUSINESS_PARCEL'
}

export interface MerchantOrder {
  id: string
  order_number?: string | null
  external_order_id?: string | null
  status: string
  awb?: string | null
  tracking_url?: string | null
  shipment_id?: string | null
  updated_at?: string
  [key: string]: unknown
}

export interface MerchantBookRequest {
  weight_grams?: number
  length_cm?: number
  width_cm?: number
  height_cm?: number
  service_code?: string
}

export interface MerchantListPage<T> {
  items: T[]
  next_cursor: string | null
}

export interface MerchantResult<T> {
  data: T
  requestId: string | null
  httpStatus: number
}

export interface MerchantClientOptions {
  apiKey: string
  baseUrl?: string | null
  timeoutMs?: number
  fetchImpl?: typeof fetch
}

export function resolveMerchantBaseUrl(raw: string | null | undefined): string {
  const parsed = parsePostBusApiBaseUrl(raw ?? '')
  if (!parsed.ok) throw new MerchantApiError('validation', 'INVALID_BASE_URL', parsed.error, null)
  return parsed.url || DEFAULT_MERCHANT_API_BASE_URL
}

export class PostBusMerchantClient {
  private readonly apiKey: string
  private readonly baseUrl: string
  private readonly timeoutMs: number
  private readonly fetchImpl: typeof fetch

  constructor(opts: MerchantClientOptions) {
    const key = opts.apiKey.trim()
    if (!looksLikeMerchantApiKey(key)) {
      throw new MerchantApiError('auth', 'INVALID_API_KEY', 'PostBus Merchant API key is malformed', null)
    }
    this.apiKey = key
    this.baseUrl = resolveMerchantBaseUrl(opts.baseUrl)
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS
    this.fetchImpl = opts.fetchImpl ?? fetch
  }

  me() {
    return this.request<MerchantIdentity>('GET', '/me')
  }

  createOrder(body: MerchantCreateOrder, idempotencyKey: string) {
    return this.request<MerchantOrder>('POST', '/orders', { body, idempotencyKey })
  }

  getOrder(orderId: string) {
    return this.request<MerchantOrder>('GET', `/orders/${encodeURIComponent(orderId)}`)
  }

  patchOrder(orderId: string, body: Partial<Pick<MerchantCreateOrder, 'shipping_address' | 'line_items'>>) {
    return this.request<MerchantOrder>('PATCH', `/orders/${encodeURIComponent(orderId)}`, { body })
  }

  bookOrder(orderId: string, body: MerchantBookRequest, idempotencyKey: string) {
    return this.request<Record<string, unknown>>(
      'POST',
      `/orders/${encodeURIComponent(orderId)}/book`,
      { body, idempotencyKey },
    )
  }

  listOrders(query: { updated_since?: string; status?: string; limit?: number; cursor?: string }) {
    return this.request<MerchantListPage<MerchantOrder>>('GET', `/orders${toQuery(query)}`)
  }

  getShipment(shipmentId: string) {
    return this.request<Record<string, unknown>>('GET', `/shipments/${encodeURIComponent(shipmentId)}`)
  }

  getTracking(shipmentId: string) {
    return this.request<Record<string, unknown>>(
      'GET',
      `/shipments/${encodeURIComponent(shipmentId)}/tracking`,
    )
  }

  private async request<T>(
    method: 'GET' | 'POST' | 'PATCH',
    path: string,
    opts: { body?: unknown; idempotencyKey?: string } = {},
  ): Promise<MerchantResult<T>> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.apiKey}`,
      Accept: 'application/json',
    }
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json'
    if (opts.idempotencyKey) headers['Idempotency-Key'] = opts.idempotencyKey

    let res: Response
    try {
      res = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method,
        headers,
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
        redirect: 'error',
        cache: 'no-store',
        signal: AbortSignal.timeout(this.timeoutMs),
      })
    } catch (err) {
      const timedOut = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')
      // For GETs nothing changed; for writes we don't know.
      return Promise.reject(
        new MerchantApiError(
          method === 'GET' ? 'unavailable' : 'uncertain',
          timedOut ? 'TIMEOUT' : 'NETWORK_ERROR',
          timedOut ? 'PostBus did not respond in time' : 'Could not reach PostBus',
          null,
        ),
      )
    }

    const json = (await res.json().catch(() => null)) as {
      success?: boolean
      data?: T
      error?: { code?: string; message?: string; details?: Array<{ field?: string; message?: string }> }
      meta?: { request_id?: string }
    } | null
    const requestId = json?.meta?.request_id ?? res.headers.get('x-request-id')

    if (res.ok && json?.success !== false && json && 'data' in json) {
      return { data: json.data as T, requestId, httpStatus: res.status }
    }

    const code = json?.error?.code ?? `HTTP_${res.status}`
    const kind = res.ok
      ? 'unavailable' // 2xx without a valid envelope
      : kindFor(res.status, code)
    throw new MerchantApiError(
      // A 5xx on a write may still have been applied upstream.
      kind === 'unavailable' && method !== 'GET' ? 'uncertain' : kind,
      code,
      json?.error?.message ?? `PostBus returned HTTP ${res.status}`,
      res.status,
      requestId,
      parseRetryAfter(res.headers.get('retry-after')),
      Array.isArray(json?.error?.details) ? json.error.details : [],
    )
  }
}

function toQuery(query: Record<string, string | number | undefined>): string {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== '') params.set(key, String(value))
  }
  const s = params.toString()
  return s ? `?${s}` : ''
}

export function missingMerchantScopes(scopes: readonly string[]): string[] {
  return REQUIRED_MERCHANT_SCOPES.filter((scope) => !scopes.includes(scope))
}
