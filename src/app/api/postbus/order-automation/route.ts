import { NextResponse } from 'next/server'

import {
  getCurrentAccount,
  requireRole,
  toErrorResponse,
} from '@/lib/auth/account'
import { validateOrderAutomationInput } from '@/lib/orders/settings'
import { isMaskedApiKey } from '@/lib/postbus/config'
import { looksLikeMerchantApiKey } from '@/lib/postbus/merchant-client'
import {
  ORDER_AUTOMATION_COLUMNS,
  toOrderAutomationPublic,
  type OrderAutomationRow,
} from '@/lib/postbus/order-automation-config'
import { parsePostBusApiBaseUrl } from '@/lib/postbus/url'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { encrypt } from '@/lib/whatsapp/encryption'

function bad(message: string, field?: string, status = 400) {
  return NextResponse.json({ error: message, field }, { status })
}

/**
 * GET /api/postbus/order-automation
 *
 * Settings → Integrations → PostBus → Order & Shipping Automation.
 * Any member can read (RLS); the Merchant API key is never returned.
 */
export async function GET() {
  try {
    const { supabase, accountId } = await getCurrentAccount()
    const { data, error } = await supabase
      .from('postbus_integrations')
      .select(ORDER_AUTOMATION_COLUMNS)
      .eq('account_id', accountId)
      .maybeSingle()
    if (error) {
      console.error('[postbus/order-automation GET] fetch error:', error.code)
      return NextResponse.json({ error: 'Failed to load order automation settings' }, { status: 500 })
    }
    return NextResponse.json(
      toOrderAutomationPublic((data as unknown as OrderAutomationRow | null) ?? null),
    )
  } catch (err) {
    return toErrorResponse(err)
  }
}

/**
 * PUT /api/postbus/order-automation  (admin+)
 *
 * Body: { order_automation, merchant_api_key?, merchant_api_base_url? }
 * `merchant_api_key`: masked/absent = keep, "" = remove, else replace.
 */
export async function PUT(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('admin')
    const limit = checkRateLimit(`postbus-order-automation:${userId}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)

    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return bad('Request body must be a JSON object')
    }

    const { data: existing, error: existingErr } = await supabase
      .from('postbus_integrations')
      .select(ORDER_AUTOMATION_COLUMNS)
      .eq('account_id', accountId)
      .maybeSingle()
    if (existingErr) {
      console.error('[postbus/order-automation PUT] fetch error:', existingErr.code)
      return NextResponse.json({ error: 'Failed to load order automation settings' }, { status: 500 })
    }
    const row = existing as unknown as OrderAutomationRow | null

    // ---- Merchant API key
    let keyEncrypted = row?.merchant_api_key_encrypted ?? null
    let keyChanged = false
    if ('merchant_api_key' in body) {
      const raw = body.merchant_api_key
      if (raw != null && typeof raw !== 'string') {
        return bad('merchant_api_key must be a string', 'merchant_api_key')
      }
      const key = (raw ?? '').trim()
      if (!key) {
        keyChanged = keyEncrypted !== null
        keyEncrypted = null
      } else if (!isMaskedApiKey(key)) {
        if (!looksLikeMerchantApiKey(key)) {
          return bad('PostBus Merchant API keys start with pb_live_', 'merchant_api_key')
        }
        keyEncrypted = encrypt(key)
        keyChanged = true
      }
    }

    // ---- Base URL (empty = PostBus production default)
    let baseUrl = row?.merchant_api_base_url ?? null
    if ('merchant_api_base_url' in body) {
      const parsed = parsePostBusApiBaseUrl(body.merchant_api_base_url)
      if (!parsed.ok) return bad(parsed.error, 'merchant_api_base_url')
      const next = parsed.url || null
      if (next !== baseUrl) keyChanged = true
      baseUrl = next
    }

    // ---- Settings
    const validation = validateOrderAutomationInput(
      body.order_automation ?? row?.order_automation ?? {},
      { hasMerchantApiKey: Boolean(keyEncrypted) },
    )
    if (!validation.ok) return bad(validation.error, validation.field)

    const payload: Record<string, unknown> = {
      order_automation: validation.settings,
      merchant_api_base_url: baseUrl,
      merchant_api_key_encrypted: keyEncrypted,
    }
    // A new key or endpoint invalidates the previous test result.
    if (keyChanged) {
      payload.merchant_api_last_tested_at = null
      payload.merchant_api_last_test_result = null
      payload.merchant_api_scopes = []
    }

    const query = row
      ? supabase
          .from('postbus_integrations')
          .update(payload)
          .eq('account_id', accountId)
          .select(ORDER_AUTOMATION_COLUMNS)
          .single()
      : supabase
          .from('postbus_integrations')
          .insert({ account_id: accountId, created_by: userId, ...payload })
          .select(ORDER_AUTOMATION_COLUMNS)
          .single()

    const { data: saved, error: saveErr } = await query
    if (saveErr || !saved) {
      console.error('[postbus/order-automation PUT] save error:', saveErr?.code)
      return NextResponse.json({ error: 'Failed to save order automation settings' }, { status: 500 })
    }

    return NextResponse.json(toOrderAutomationPublic(saved as unknown as OrderAutomationRow))
  } catch (err) {
    return toErrorResponse(err)
  }
}
