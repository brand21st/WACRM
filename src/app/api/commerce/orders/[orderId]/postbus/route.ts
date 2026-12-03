import { NextResponse } from 'next/server'

import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import {
  merchantClientLoader,
  refreshFromPostBus,
  requestBooking,
  requestSync,
} from '@/lib/orders/fulfillment'
import type { MerchantBookRequest } from '@/lib/postbus/merchant-client'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'

type Params = { params: Promise<{ orderId: string }> }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function packageOverride(raw: unknown): MerchantBookRequest | null {
  if (raw == null) return {}
  if (typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const out: MerchantBookRequest = {}
  const num = (v: unknown, max: number) =>
    v == null ? undefined : typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= max ? v : NaN
  const fields: Array<[keyof MerchantBookRequest, number]> = [
    ['weight_grams', 35_000],
    ['length_cm', 200],
    ['width_cm', 200],
    ['height_cm', 200],
  ]
  for (const [k, max] of fields) {
    const v = num(r[k], max)
    if (Number.isNaN(v)) return null
    if (v !== undefined) (out as Record<string, number>)[k] = Math.round(v)
  }
  return out
}

/**
 * POST /api/commerce/orders/[orderId]/postbus
 *
 * Body: { action: 'sync' | 'book' | 'refresh', package?: {...} }
 *   - sync / refresh: agent+ ; book: admin+ (it spends postage).
 *
 * The Merchant API key is decrypted server-side only; responses carry
 * status codes and blocker names, never credentials or PostBus bodies.
 */
export async function POST(request: Request, { params }: Params) {
  try {
    const body = (await request.json().catch(() => null)) as { action?: unknown; package?: unknown } | null
    const action = body?.action
    if (action !== 'sync' && action !== 'book' && action !== 'refresh') {
      return NextResponse.json({ error: 'action must be sync, book or refresh' }, { status: 400 })
    }
    const { accountId, userId } = await requireRole(action === 'book' ? 'admin' : 'agent')
    const limit = checkRateLimit(`postbus-order-action:${userId}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)

    const { orderId } = await params
    if (!UUID.test(orderId)) return NextResponse.json({ error: 'Order not found' }, { status: 404 })

    const db = supabaseAdmin()
    const clientFor = merchantClientLoader(db)
    let result
    if (action === 'sync') {
      result = await requestSync(db, { accountId, orderId, userId, clientFor })
    } else if (action === 'refresh') {
      result = await refreshFromPostBus(db, { accountId, orderId, clientFor })
    } else {
      const pkg = packageOverride(body?.package)
      if (!pkg) return NextResponse.json({ error: 'Invalid package dimensions' }, { status: 400 })
      result = await requestBooking(db, { accountId, orderId, userId, clientFor, package: pkg })
    }

    if (!result.ok) {
      const status =
        result.reason === 'order_not_found' ? 404 : result.reason === 'not_eligible' || result.reason === 'booking_in_progress' ? 409 : 422
      return NextResponse.json(result, { status })
    }
    return NextResponse.json(result)
  } catch (err) {
    return toErrorResponse(err)
  }
}
