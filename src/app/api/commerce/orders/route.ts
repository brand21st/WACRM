import { NextResponse } from 'next/server'

import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { hasMinRole } from '@/lib/auth/roles'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { createManualOrder } from '@/lib/orders/merchant-actions'
import { loadOrderCards } from '@/lib/orders/order-view'
import { PAYMENT_MODES, type PaymentMode } from '@/lib/orders/state'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** GET /api/commerce/orders?conversationId=…  (agent+) — inbox order cards. */
export async function GET(request: Request) {
  try {
    const { supabase, accountId, role } = await requireRole('agent')
    const conversationId = new URL(request.url).searchParams.get('conversationId') ?? ''
    if (!UUID.test(conversationId)) {
      return NextResponse.json({ error: 'conversationId required' }, { status: 400 })
    }
    // RLS-scoped client: a conversation from another workspace returns nothing.
    const result = await loadOrderCards(supabase, {
      accountId,
      conversationId,
      isAdmin: hasMinRole(role, 'admin'),
    })
    return NextResponse.json(result)
  } catch (err) {
    return toErrorResponse(err)
  }
}

/**
 * POST /api/commerce/orders  (agent+) — "Create Order" from the inbox.
 * Body: { conversationId, paymentMode, items: [{ product, variant?, quantity }] }
 * Prices come from the catalog; the merchant creating it confirms it.
 */
export async function POST(request: Request) {
  try {
    const { accountId, userId } = await requireRole('agent')
    const limit = checkRateLimit(`order-create:${userId}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
    const conversationId = typeof body?.conversationId === 'string' ? body.conversationId : ''
    const paymentMode = body?.paymentMode
    const rawItems = Array.isArray(body?.items) ? (body.items as unknown[]) : []
    const items = rawItems
      .filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === 'object')
      .map((x) => ({
        product: typeof x.product === 'string' ? x.product.trim().slice(0, 200) : '',
        variant: typeof x.variant === 'string' && x.variant.trim() ? x.variant.trim().slice(0, 100) : null,
        quantity: Number(x.quantity),
      }))
      .filter((x) => x.product)
    if (!UUID.test(conversationId) || !items.length || items.length > 20) {
      return NextResponse.json({ error: 'conversationId and 1–20 items are required' }, { status: 400 })
    }
    if (typeof paymentMode !== 'string' || !(PAYMENT_MODES as readonly string[]).includes(paymentMode)) {
      return NextResponse.json({ error: 'paymentMode must be cod, prepaid or partial' }, { status: 400 })
    }
    const res = await createManualOrder(supabaseAdmin(), {
      accountId,
      conversationId,
      userId,
      items,
      paymentMode: paymentMode as PaymentMode,
    })
    if (!res.ok) {
      return NextResponse.json(res, { status: res.reason === 'conversation_not_found' ? 404 : 422 })
    }
    return NextResponse.json({ ok: true, orderRef: res.orderRef, orderId: res.orderId, unresolved: res.unresolved })
  } catch (err) {
    return toErrorResponse(err)
  }
}
