import { NextResponse } from 'next/server'

import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { whatsappOrderMessenger } from '@/lib/orders/confirm'
import {
  editAddressAsMerchant,
  parseAddressInput,
  requestAddress,
  sendAddressConfirmation,
} from '@/lib/orders/merchant-actions'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'

type Params = { params: Promise<{ orderId: string }> }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const ACTIONS = ['request_address', 'edit_address', 'request_confirmation', 'resend_confirmation'] as const

/**
 * POST /api/commerce/orders/[orderId]/actions  (agent+)
 * Body: { action: request_address | edit_address | request_confirmation | resend_confirmation, address? }
 */
export async function POST(request: Request, { params }: Params) {
  try {
    const { accountId, userId } = await requireRole('agent')
    const limit = checkRateLimit(`order-action:${userId}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)
    const { orderId } = await params
    if (!UUID.test(orderId)) return NextResponse.json({ error: 'Order not found' }, { status: 404 })
    const body = (await request.json().catch(() => null)) as { action?: unknown; address?: unknown } | null
    const action = body?.action
    if (typeof action !== 'string' || !(ACTIONS as readonly string[]).includes(action)) {
      return NextResponse.json({ error: 'Unknown action' }, { status: 400 })
    }

    const db = supabaseAdmin()
    let result: { ok: boolean; reason?: string }
    if (action === 'edit_address') {
      const address = parseAddressInput(body?.address)
      if (!address) return NextResponse.json({ error: 'Invalid address' }, { status: 400 })
      result = await editAddressAsMerchant(db, { accountId, orderId, userId, address })
    } else if (action === 'request_address') {
      result = await requestAddress(db, whatsappOrderMessenger(db, accountId), { accountId, orderId, userId })
    } else {
      result = await sendAddressConfirmation(db, whatsappOrderMessenger(db, accountId), {
        accountId,
        orderId,
        userId,
      })
    }
    if (!result.ok) {
      return NextResponse.json(result, { status: result.reason === 'order_not_found' ? 404 : 409 })
    }
    return NextResponse.json(result)
  } catch (err) {
    return toErrorResponse(err)
  }
}
