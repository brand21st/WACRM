import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { decrypt } from '@/lib/whatsapp/encryption'
import {
  getPhoneWebhookConfiguration,
  getSubscribedApps,
  getTokenPermissions,
  MetaApiError,
  verifyPhoneNumber,
  type WebhookConfiguration,
} from '@/lib/whatsapp/meta-api'
import {
  summarizeDiagnostics,
  type MessagingAccountProbe,
} from '@/lib/whatsapp/diagnostics'
import { resolveFacebookLoginConfig } from '@/lib/meta/platform-settings'
import { redactSecrets } from '@/lib/whatsapp/registration-flow'

/**
 * GET /api/whatsapp/config/verify-registration
 *
 * Read-only diagnostic for the tenant's WhatsApp number. Changes nothing
 * on Meta's side (no /register, no subscription changes).
 *
 * Separates two things the UI used to blur:
 *   connected_in_meta — token valid + Meta returns the number
 *   vachat verified   — Vachat actually processed an inbound message
 *                       webhook (inbound) / a delivered-or-read receipt
 *                       (outbound) for this number
 *
 * Checks: token, permissions, app subscription on each linked Messaging
 * account (it must be OUR app, not just any app), webhook overrides that
 * divert this number elsewhere, Messaging-account ambiguity,
 * registration state and rate limit, and webhook receipt history.
 *
 * Returns 200 in every case so the UI can render the detail.
 */
export async function GET(request: Request) {
  const supabase = await createClient()
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser()
  if (authError || !user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const { data: profile } = await supabase
    .from('profiles')
    .select('account_id')
    .eq('user_id', user.id)
    .maybeSingle()
  const accountId = profile?.account_id as string | undefined
  if (!accountId) {
    return NextResponse.json({
      live: false,
      checks: { config_exists: false },
      message: 'Your profile is not linked to an account.',
    })
  }

  const { data: config } = await supabase
    .from('whatsapp_config')
    .select('*')
    .eq('account_id', accountId)
    .maybeSingle()

  if (!config) {
    return NextResponse.json({
      live: false,
      checks: { config_exists: false },
      message: 'No WhatsApp configuration saved yet.',
    })
  }

  let accessToken: string | null = null
  try {
    accessToken = decrypt(config.access_token)
  } catch {
    accessToken = null
  }

  let phoneMetadataOk = false
  let phoneMetadataErrorCode: number | null = null
  let permissions: string[] | null = null
  let webhookOverride: WebhookConfiguration | null = null
  const probes: MessagingAccountProbe[] = []

  // Linked Messaging accounts (migration 118), falling back to waba_id.
  let links: { messaging_account_id: string; is_default: boolean }[] = []
  {
    const { data, error } = await supabase
      .from('whatsapp_messaging_accounts')
      .select('messaging_account_id, is_default')
      .eq('whatsapp_config_id', config.id)
    if (!error && data) links = data
  }
  if (links.length === 0 && config.waba_id) {
    links = [{ messaging_account_id: String(config.waba_id), is_default: true }]
  }

  if (accessToken) {
    try {
      await verifyPhoneNumber({ phoneNumberId: config.phone_number_id, accessToken })
      phoneMetadataOk = true
    } catch (err) {
      phoneMetadataErrorCode = err instanceof MetaApiError ? (err.code ?? null) : null
    }

    try {
      const perms = await getTokenPermissions({ accessToken })
      permissions = perms
        ? perms.filter((p) => p.status === 'granted').map((p) => p.permission)
        : null
    } catch {
      permissions = null
    }

    try {
      webhookOverride = await getPhoneWebhookConfiguration({
        phoneNumberId: config.phone_number_id,
        accessToken,
      })
    } catch {
      webhookOverride = null
    }

    // Our app = the tenant's own Meta app, else the platform app.
    let ourAppId: string | null = config.meta_app_id ?? null
    if (!ourAppId) {
      try {
        ourAppId = (await resolveFacebookLoginConfig()).appId || null
      } catch {
        ourAppId = null
      }
    }

    for (const link of links) {
      try {
        const subs = await getSubscribedApps({
          wabaId: link.messaging_account_id,
          accessToken,
        })
        const ids = subs
          .map((s) => s.whatsapp_business_api_data?.id)
          .filter((x): x is string => Boolean(x))
        probes.push({
          messagingAccountId: link.messaging_account_id,
          isDefault: link.is_default,
          appSubscribed: ourAppId ? ids.includes(ourAppId) : subs.length > 0,
        })
      } catch (err) {
        probes.push({
          messagingAccountId: link.messaging_account_id,
          isDefault: link.is_default,
          appSubscribed: null,
          error: redactSecrets(err instanceof Error ? err.message : String(err)),
        })
      }
    }
  }

  const origin = (() => {
    const env = process.env.NEXT_PUBLIC_APP_URL?.trim()
    if (env) return env.replace(/\/+$/, '')
    try {
      return new URL(request.url).origin
    } catch {
      return null
    }
  })()

  const summary = summarizeDiagnostics({
    tokenDecryptable: accessToken != null,
    phoneMetadataOk,
    phoneMetadataErrorCode,
    permissions,
    messagingAccounts: accessToken
      ? probes
      : links.map((l) => ({
          messagingAccountId: l.messaging_account_id,
          isDefault: l.is_default,
          appSubscribed: null,
        })),
    messagingAccountAmbiguous: config.messaging_account_ambiguous === true,
    expectedWebhookUrl: origin ? `${origin}/api/whatsapp/webhook` : null,
    webhookOverride,
    registeredAt: config.registered_at ?? null,
    lastRegistrationError: config.last_registration_error ?? null,
    registrationBlockedUntil: config.registration_blocked_until ?? null,
    pinMode: config.cloud_api_pin_mode ?? null,
    lastWebhookAt: config.last_webhook_at ?? null,
    inboundVerifiedAt: config.inbound_verified_at ?? null,
    outboundVerifiedAt: config.outbound_verified_at ?? null,
  })

  const checks = {
    config_exists: true,
    token_decryptable: accessToken != null,
    connected_in_meta: summary.connectedInMeta,
    registered_with_cloud_api: summary.registered,
    app_subscribed_to_messaging_account: summary.webhookWired,
    messaging_account_unambiguous: config.messaging_account_ambiguous !== true,
    vachat_inbound_verified: summary.inboundVerified,
    vachat_outbound_verified: summary.outboundVerified,
  }

  const live =
    summary.connectedInMeta &&
    summary.registered &&
    summary.webhookWired &&
    config.messaging_account_ambiguous !== true

  return NextResponse.json({
    live,
    checks,
    errors: summary.diagnostics
      .filter((x) => x.severity !== 'info')
      .map((x) => x.message),
    diagnostics: summary.diagnostics,
    last_registration_error: config.last_registration_error ?? null,
    registered_at: config.registered_at ?? null,
    subscribed_apps_at: config.subscribed_apps_at ?? null,
    inbound_verified_at: config.inbound_verified_at ?? null,
    outbound_verified_at: config.outbound_verified_at ?? null,
    last_webhook_at: config.last_webhook_at ?? null,
  })
}
