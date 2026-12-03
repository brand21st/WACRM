import { NextResponse } from 'next/server'

import { supabaseAdmin } from '@/lib/ai/admin-client'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { resolveWhatsAppSignupConfig } from '@/lib/meta/platform-settings'
import {
  EmbeddedSignupError,
  completeEmbeddedSignup,
  parseEmbeddedSignupBody,
} from '@/lib/whatsapp/coexistence/onboard'

/** Graph version passed to FB.init for the Embedded Signup popup. */
const EMBEDDED_SIGNUP_GRAPH_VERSION = 'v23.0'

/**
 * GET /api/whatsapp/embedded-signup
 *
 * Launch settings for the "Connect with Facebook" button. Never
 * returns the app secret.
 */
export async function GET() {
  try {
    await requireRole('viewer')
    const cfg = await resolveWhatsAppSignupConfig()
    return NextResponse.json({
      appId: cfg.appId,
      configId: cfg.configId,
      graphVersion: EMBEDDED_SIGNUP_GRAPH_VERSION,
      enabled: cfg.enabled,
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/**
 * POST /api/whatsapp/embedded-signup
 *
 * Body: { code, waba_id, phone_number_id, business_id?, coexistence }
 * `coexistence` is true when the popup's session event was
 * FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING.
 */
export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('admin')

    const { assertWhatsAppConnect } = await import('@/lib/billing/entitlements')
    await assertWhatsAppConnect(accountId)

    const cfg = await resolveWhatsAppSignupConfig()
    if (!cfg.enabled) {
      return NextResponse.json(
        { error: 'WhatsApp Embedded Signup is not configured on this instance.' },
        { status: 400 },
      )
    }

    const body = (await request.json().catch(() => null)) as Record<
      string,
      unknown
    > | null
    const input = parseEmbeddedSignupBody(body)

    const result = await completeEmbeddedSignup({
      db: supabase,
      admin: supabaseAdmin(),
      accountId,
      userId,
      input,
    })

    return NextResponse.json({
      success: true,
      onboarding_method: result.onboardingMethod,
      registered: result.registered,
      phone_info: result.phoneInfo,
      sync: result.sync
        ? {
            contacts_requested: result.sync.contactsRequested,
            history_requested: result.sync.historyRequested,
            errors: result.sync.errors,
          }
        : null,
    })
  } catch (err) {
    if (err instanceof EmbeddedSignupError) {
      return NextResponse.json({ error: err.message }, { status: err.status })
    }
    return toErrorResponse(err)
  }
}
