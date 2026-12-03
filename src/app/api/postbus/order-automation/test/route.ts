import { NextResponse } from 'next/server'

import { requireRole, toErrorResponse } from '@/lib/auth/account'
import {
  MerchantApiError,
  PostBusMerchantClient,
  missingMerchantScopes,
} from '@/lib/postbus/merchant-client'
import {
  ORDER_AUTOMATION_COLUMNS,
  type MerchantTestResultCode,
  type OrderAutomationRow,
} from '@/lib/postbus/order-automation-config'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { decrypt } from '@/lib/whatsapp/encryption'

/**
 * POST /api/postbus/order-automation/test  (admin+)
 *
 * Calls PostBus Merchant API `GET /me` with the stored key (read-only,
 * creates nothing) and records the result plus the key's scopes.
 */
export async function POST() {
  try {
    const { supabase, accountId, userId } = await requireRole('admin')
    const limit = checkRateLimit(`postbus-merchant-test:${userId}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)

    const { data, error } = await supabase
      .from('postbus_integrations')
      .select(ORDER_AUTOMATION_COLUMNS)
      .eq('account_id', accountId)
      .maybeSingle()
    if (error) {
      console.error('[postbus/order-automation/test] fetch error:', error.code)
      return NextResponse.json({ ok: false, code: 'api_error' }, { status: 500 })
    }
    const row = data as unknown as OrderAutomationRow | null
    if (!row?.merchant_api_key_encrypted) {
      return NextResponse.json(
        { ok: false, code: 'configuration_missing', message: 'Save a PostBus Merchant API key first.' },
        { status: 400 },
      )
    }

    let code: MerchantTestResultCode
    let message: string | undefined
    let organizationName: string | null = null
    let scopes: string[] = []
    let missing: string[] = []

    try {
      const client = new PostBusMerchantClient({
        apiKey: decrypt(row.merchant_api_key_encrypted),
        baseUrl: row.merchant_api_base_url,
      })
      const me = await client.me()
      scopes = Array.isArray(me.data?.scopes) ? me.data.scopes.filter((s) => typeof s === 'string') : []
      organizationName = me.data?.organization?.name ?? null
      missing = missingMerchantScopes(scopes)
      code = missing.length ? 'missing_scopes' : 'connection_successful'
    } catch (err) {
      if (err instanceof MerchantApiError) {
        code =
          err.kind === 'auth'
            ? 'authentication_failed'
            : err.kind === 'rate_limited'
              ? 'rate_limited'
              : err.kind === 'unavailable' || err.kind === 'uncertain'
                ? 'connection_error'
                : 'api_error'
        message = err.message
        console.warn('[postbus/order-automation/test] merchant API:', err.code, err.requestId)
      } else {
        // decrypt() failure etc. — don't echo internals.
        code = 'api_error'
        console.error('[postbus/order-automation/test] unexpected:', err instanceof Error ? err.name : 'error')
      }
    }

    const { error: stampErr } = await supabase
      .from('postbus_integrations')
      .update({
        merchant_api_last_tested_at: new Date().toISOString(),
        merchant_api_last_test_result: code,
        merchant_api_scopes: scopes,
      })
      .eq('account_id', accountId)
    if (stampErr) console.error('[postbus/order-automation/test] stamp error:', stampErr.code)

    const ok = code === 'connection_successful'
    return NextResponse.json(
      { ok, code, message, organization_name: organizationName, scopes, missing_scopes: missing },
      { status: ok || code === 'missing_scopes' ? 200 : 502 },
    )
  } catch (err) {
    return toErrorResponse(err)
  }
}
