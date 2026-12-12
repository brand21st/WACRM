import { after, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createClient as createAdminClient } from '@supabase/supabase-js'
import {
  registerPhoneNumber,
  subscribeWabaToApp,
  verifyPhoneNumber,
} from '@/lib/whatsapp/meta-api'
import { encrypt, decrypt } from '@/lib/whatsapp/encryption'
import { invalidateWebhookAppSecretsCache } from '@/lib/whatsapp/webhook-app-secrets'
import { isUniqueViolation } from '@/lib/contacts/dedupe'
import {
  classifyRegistrationError,
  isPinMode,
  planRegistration,
  recentAttempts,
  REGISTRATION_WINDOW_MS,
  type CloudApiPinMode,
} from '@/lib/whatsapp/registration-flow'
import {
  isMissingSchemaError,
  syncMessagingAccountSelection,
  upsertMessagingAccountLink,
} from '@/lib/whatsapp/messaging-accounts'

/**
 * Resolve the caller's account_id from their profile. Inlined here
 * (rather than going through `@/lib/auth/account.getCurrentAccount`)
 * because the GET handler wants to return shaped 200s for every
 * non-auth failure mode, not throw — keeping the helper minimal lets
 * the existing response branches stay as-is.
 *
 * Returns null if the user has no profile or no account; callers
 * should treat that the same as "not connected".
 */
async function resolveAccountId(
  supabase: Awaited<ReturnType<typeof createClient>>,
  userId: string,
): Promise<string | null> {
  const { data, error } = await supabase
    .from('profiles')
    .select('account_id')
    .eq('user_id', userId)
    .maybeSingle()
  if (error || !data?.account_id) return null
  return data.account_id as string
}

// Lazy-initialised service-role client. We need it to detect a
// phone_number_id already claimed by a *different* user — under RLS,
// the user's own session can't see other users' rows, so the conflict
// would be invisible without the service role.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let _adminClient: any = null
function supabaseAdmin() {
  if (!_adminClient) {
    _adminClient = createAdminClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!
    )
  }
  return _adminClient
}

/**
 * GET /api/whatsapp/config
 *
 * Used by the "Test API Connection" button and by the page to check
 * whether the saved config is healthy. Returns 200 in all non-auth cases
 * so the UI can render an appropriate message rather than show a 500.
 *
 * Response shape:
 *   { connected: true,  phone_info: {...} }
 *   { connected: false, reason: 'no_config',        message: '...' }
 *   { connected: false, reason: 'token_corrupted',  message: '...', needs_reset: true }
 *   { connected: false, reason: 'meta_api_error',   message: '...' }
 */
export async function GET() {
  try {
    const supabase = await createClient()

    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser()

    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const accountId = await resolveAccountId(supabase, user.id)
    if (!accountId) {
      return NextResponse.json(
        {
          connected: false,
          reason: 'no_account',
          message: 'Your profile is not linked to an account.',
        },
        { status: 200 },
      )
    }

    const { data: config, error: configError } = await supabase
      .from('whatsapp_config')
      .select('phone_number_id, access_token, status')
      .eq('account_id', accountId)
      .maybeSingle()

    if (configError) {
      console.error('Error fetching whatsapp_config:', configError)
      return NextResponse.json(
        { connected: false, reason: 'db_error', message: 'Failed to fetch configuration' },
        { status: 200 }
      )
    }

    if (!config) {
      return NextResponse.json(
        {
          connected: false,
          reason: 'no_config',
          message: 'No WhatsApp configuration saved yet. Fill in the form and click Save Configuration.',
        },
        { status: 200 }
      )
    }

    // Try to decrypt the stored token with the current ENCRYPTION_KEY.
    // If this fails, the key changed (or was never consistent across envs).
    let accessToken: string
    try {
      accessToken = decrypt(config.access_token)
    } catch (err) {
      console.error('[whatsapp/config GET] Token decryption failed:', err)
      return NextResponse.json(
        {
          connected: false,
          reason: 'token_corrupted',
          needs_reset: true,
          message:
            'The stored access token cannot be decrypted with the current ENCRYPTION_KEY. This usually means the key changed, or it differs between environments (local vs Hostinger vs Vercel). Click "Reset Configuration" below, then re-save.',
        },
        { status: 200 }
      )
    }

    // Validate credentials against Meta
    try {
      const phoneInfo = await verifyPhoneNumber({
        phoneNumberId: config.phone_number_id,
        accessToken,
      })
      return NextResponse.json({ connected: true, phone_info: phoneInfo })
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unknown Meta API error'
      console.error('[whatsapp/config GET] Meta API verification failed:', message)
      return NextResponse.json(
        {
          connected: false,
          reason: 'meta_api_error',
          message: `Meta API rejected the credentials: ${message}`,
        },
        { status: 200 }
      )
    }
  } catch (error) {
    console.error('Error in WhatsApp config GET:', error)
    return NextResponse.json(
      { connected: false, reason: 'unknown', message: 'Internal server error' },
      { status: 500 }
    )
  }
}

/**
 * POST /api/whatsapp/config
 *
 * Saves or updates the WhatsApp config for the authenticated user.
 * Verifies credentials with Meta first, then encrypts and stores.
 */
export async function POST(request: Request) {
  try {
    const supabase = await createClient()

    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser()

    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const accountId = await resolveAccountId(supabase, user.id)
    if (!accountId) {
      return NextResponse.json(
        { error: 'Your profile is not linked to an account.' },
        { status: 403 },
      )
    }

    const { assertWhatsAppConnect } = await import('@/lib/billing/entitlements')
    await assertWhatsAppConnect(accountId)

    const body = await request.json()
    const {
      phone_number_id,
      waba_id,
      access_token,
      verify_token,
      pin,
      // 'legacy_pin' | 'pin_deprecated' — what the admin sees in
      // WhatsApp Manager (Two-step verification tab shown or not).
      // Meta offers no API field for this, so we never infer it.
      pin_mode,
      // Re-register a number that is already registered.
      force_register,
      // Save credentials without calling /register (Meta test numbers).
      skip_registration,
      meta_app_id,
      meta_app_secret,
    } = body

    if (!access_token || !phone_number_id) {
      return NextResponse.json(
        { error: 'access_token and phone_number_id are required' },
        { status: 400 }
      )
    }

    if (pin !== undefined && pin !== null && pin !== '') {
      if (typeof pin !== 'string' || !/^\d{6}$/.test(pin)) {
        return NextResponse.json(
          { error: 'PIN must be exactly 6 digits.' },
          { status: 400 }
        )
      }
    }
    if (pin_mode != null && pin_mode !== '' && !isPinMode(pin_mode)) {
      return NextResponse.json(
        { error: 'pin_mode must be legacy_pin or pin_deprecated.' },
        { status: 400 },
      )
    }

    const trimmedMetaAppId =
      typeof meta_app_id === 'string' ? meta_app_id.trim() : ''
    const trimmedMetaAppSecret =
      typeof meta_app_secret === 'string' ? meta_app_secret.trim() : ''

    if (trimmedMetaAppId && !/^\d+$/.test(trimmedMetaAppId)) {
      return NextResponse.json(
        { error: 'Meta App ID must be a numeric string.' },
        { status: 400 },
      )
    }

    // Reject if another account has already claimed this phone_number_id.
    // wacrm is single-tenant-per-WhatsApp-number — letting two accounts
    // bind the same number causes the webhook's `.single()` lookup to
    // throw PGRST116 ("multiple rows"), silently dropping every
    // inbound message. See issue #136. Post-multi-user we key on
    // account_id (not user_id) since teammates inside the same account
    // all share one config; the conflict is between accounts.
    const { data: claimed, error: claimedError } = await supabaseAdmin()
      .from('whatsapp_config')
      .select('account_id')
      .eq('phone_number_id', phone_number_id)
      .neq('account_id', accountId)
      .maybeSingle()

    if (claimedError) {
      // A missing / placeholder SUPABASE_SERVICE_ROLE_KEY makes this
      // admin lookup fail with "Invalid API key". Don't block Save on
      // that — the UNIQUE(phone_number_id) constraint still rejects a
      // real conflict. Inbound webhooks still need a real service-role
      // key, but the settings form must be able to persist credentials.
      const isInvalidKey = /invalid api key/i.test(
        String((claimedError as { message?: string }).message ?? ''),
      )
      if (!isInvalidKey) {
        console.error('Error checking phone_number_id ownership:', claimedError)
        return NextResponse.json(
          { error: 'Failed to validate configuration' },
          { status: 500 }
        )
      }
      console.warn(
        '[whatsapp/config] skipping cross-account phone_number_id check:',
        (claimedError as { message?: string }).message,
      )
    } else if (claimed) {
      return NextResponse.json(
        {
          error:
            'This WhatsApp phone number is already linked to another account on this instance. Each phone number can only be connected to one Vachat.in user.',
        },
        { status: 409 }
      )
    }

    // Verify credentials with Meta BEFORE saving
    let phoneInfo
    try {
      phoneInfo = await verifyPhoneNumber({
        phoneNumberId: phone_number_id,
        accessToken: access_token,
      })
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unknown Meta API error'
      console.error('Meta API verification failed during save:', message)
      return NextResponse.json(
        { error: `Meta API error: ${message}` },
        { status: 400 }
      )
    }

    // Encrypt sensitive tokens before storing
    let encryptedAccessToken: string
    let encryptedVerifyToken: string | null
    try {
      encryptedAccessToken = encrypt(access_token)
      encryptedVerifyToken = verify_token ? encrypt(verify_token) : null
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unknown encryption error'
      console.error('Encryption failed:', message)
      return NextResponse.json(
        {
          error:
            'Failed to encrypt token. Check that ENCRYPTION_KEY is a valid 64-character hex string in your environment variables.',
        },
        { status: 500 }
      )
    }

    // Look up any pre-existing row for this account so we know whether
    // this number is already registered with Meta — if so we can skip
    // /register when the user didn't provide a PIN this time around.
    const { data: existing } = await supabase
      .from('whatsapp_config')
      .select('*')
      .eq('account_id', accountId)
      .maybeSingle()

    const resolvedMetaAppId = trimmedMetaAppId || existing?.meta_app_id || null
    let encryptedMetaAppSecret: string | null = existing?.meta_app_secret ?? null
    if (trimmedMetaAppSecret) {
      encryptedMetaAppSecret = encrypt(trimmedMetaAppSecret)
    } else if (resolvedMetaAppId && !encryptedMetaAppSecret) {
      return NextResponse.json(
        {
          error:
            'Meta App Secret is required when using your own Meta app. Paste it from Meta → App Settings → Basic → App Secret.',
        },
        { status: 400 },
      )
    }

    // Step 1: register the number with Cloud API — only when it is
    // actually needed (new/changed number, never registered, or the
    // admin explicitly asked). An already-registered number is left
    // untouched. PIN handling depends on what the admin reports seeing
    // in WhatsApp Manager; see registration-flow.ts. No automatic
    // retries: Meta allows 10 /register calls per 72h.
    const now = new Date()
    const plan = planRegistration(
      existing ?? null,
      {
        phoneNumberId: phone_number_id,
        pinMode: isPinMode(pin_mode) ? (pin_mode as CloudApiPinMode) : null,
        pin: typeof pin === 'string' ? pin : null,
        forceRegister: force_register === true,
        skipRegistration: skip_registration === true,
      },
      now,
    )
    if (plan.action === 'reject') {
      return NextResponse.json(
        { error: plan.message, code: plan.code },
        { status: plan.status },
      )
    }

    const sameNumber = existing?.phone_number_id === phone_number_id
    let registeredAt: string | null =
      sameNumber ? (existing?.registered_at ?? null) : null
    let registrationError: string | null = null
    let registrationErrorCode: number | null = null
    let registrationBlockedUntil: string | null =
      sameNumber ? (existing?.registration_blocked_until ?? null) : null
    let attempts: string[] = sameNumber
      ? recentAttempts(existing?.registration_attempts, now)
      : []
    // True when registration was deliberately not attempted. Distinct
    // from registrationError — an incomplete-but-valid save.
    const registrationSkipped =
      plan.action === 'skip' && plan.reason !== 'already_registered'
    const registrationSkipReason =
      plan.action === 'skip' ? plan.reason : null

    if (plan.action === 'register') {
      attempts = [...attempts, now.toISOString()]
      try {
        await registerPhoneNumber({
          phoneNumberId: phone_number_id,
          accessToken: access_token,
          pin: plan.pin,
        })
        registeredAt = new Date().toISOString()
        registrationBlockedUntil = null
      } catch (err) {
        const classified = classifyRegistrationError(err, plan.pinMode)
        registrationError = classified.message
        registrationErrorCode = classified.code
        if (classified.rateLimited) {
          registrationBlockedUntil = new Date(
            now.getTime() + REGISTRATION_WINDOW_MS,
          ).toISOString()
        }
        // Log the code only — never the PIN, token or request body.
        console.error(
          '[whatsapp/config] /register failed:',
          classified.code ?? 'no-code',
          plan.pinMode,
        )
        // Fall through and still save the row so the admin can retry
        // without re-entering everything.
      }
    }

    // Step 2: subscribe the WABA to this app. Idempotent on Meta's
    // side, so we call on every save and persist the timestamp.
    // Skipped only when there's no waba_id (legacy rows from before
    // we required it).
    let subscribedAppsAt: string | null = null
    if (waba_id) {
      try {
        await subscribeWabaToApp({
          wabaId: waba_id,
          accessToken: access_token,
        })
        subscribedAppsAt = new Date().toISOString()
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        console.warn('WABA subscribed_apps failed (non-fatal):', message)
        // Subscription failures are rare once the App has the right
        // permissions; we don't block save on them — the diagnostic
        // endpoint surfaces this state too.
      }
    }

    // Persist everything in one shot. If /register failed we still
    // store the credentials and the error so the UI can guide the
    // user through a retry.
    const baseRow = {
      phone_number_id,
      waba_id: waba_id || null,
      access_token: encryptedAccessToken,
      verify_token: encryptedVerifyToken,
      meta_app_id: resolvedMetaAppId,
      meta_app_secret: encryptedMetaAppSecret,
      status: registrationError ? 'disconnected' : 'connected',
      connected_at: registrationError ? null : new Date().toISOString(),
      registered_at: registrationError ? null : registeredAt,
      subscribed_apps_at: subscribedAppsAt ?? null,
      last_registration_error: registrationError,
      updated_at: new Date().toISOString(),
    }
    // Migration 118 columns. Written separately so a deploy that runs
    // ahead of the migration still saves credentials.
    const accountModelFields = {
      cloud_api_pin_mode: plan.pinMode,
      registration_attempts: attempts,
      registration_blocked_until: registrationBlockedUntil,
      last_registration_error_code: registrationErrorCode,
    }

    let savedConfigId: string | null = existing?.id ?? null
    if (existing) {
      let { error: updateError } = await supabase
        .from('whatsapp_config')
        .update({ ...baseRow, ...accountModelFields })
        .eq('account_id', accountId)
      if (updateError && isMissingSchemaError(updateError)) {
        ;({ error: updateError } = await supabase
          .from('whatsapp_config')
          .update(baseRow)
          .eq('account_id', accountId))
      }

      if (updateError) {
        console.error('Error updating whatsapp_config:', updateError)
        return NextResponse.json(
          { error: 'Failed to update configuration' },
          { status: 500 }
        )
      }
      invalidateWebhookAppSecretsCache()
    } else {
      // Insert with both columns: `account_id` is the tenancy key
      // (NOT NULL post-017, UNIQUE so duplicates trip the constraint
      // up-front), `user_id` is the audit column identifying which
      // member of the account saved the config.
      const insertRow = { account_id: accountId, user_id: user.id, ...baseRow }
      let { data: inserted, error: insertError } = await supabase
        .from('whatsapp_config')
        .insert({ ...insertRow, ...accountModelFields })
        .select('id')
        .maybeSingle()
      if (insertError && isMissingSchemaError(insertError)) {
        ;({ data: inserted, error: insertError } = await supabase
          .from('whatsapp_config')
          .insert(insertRow)
          .select('id')
          .maybeSingle())
      }
      savedConfigId = (inserted as { id?: string } | null)?.id ?? null

      if (insertError) {
        if (isUniqueViolation(insertError)) {
          return NextResponse.json(
            {
              error:
                'This WhatsApp phone number is already linked to another account on this instance. Each phone number can only be connected to one Vachat.in user.',
            },
            { status: 409 }
          )
        }
        console.error('Error inserting whatsapp_config:', insertError)
        return NextResponse.json(
          { error: 'Failed to save configuration' },
          { status: 500 }
        )
      }
      invalidateWebhookAppSecretsCache()
    }

    // The WABA ID in the form is this number's default Messaging
    // account (Meta: existing WABA IDs denote Messaging account IDs).
    // Link it, then re-derive which messaging_account_id sends carry.
    if (savedConfigId && typeof waba_id === 'string' && waba_id.trim()) {
      try {
        await upsertMessagingAccountLink(supabase, {
          accountId,
          whatsappConfigId: savedConfigId,
          messagingAccountId: waba_id.trim(),
          source: 'manual',
          makeDefault: true,
          subscribedAppsAt: subscribedAppsAt ?? undefined,
        })
        await syncMessagingAccountSelection(supabase, {
          whatsappConfigId: savedConfigId,
          phoneNumberId: phone_number_id,
        })
      } catch (err) {
        if (!isMissingSchemaError(err)) {
          console.warn(
            '[whatsapp/config] Messaging account link failed (non-fatal):',
            err instanceof Error ? err.message : err,
          )
        }
      }
    }

    if (registrationError) {
      // Save succeeded but the number isn't actually live. Return
      // 200 with a structured error so the UI can show the specific
      // remediation step instead of a generic toast.
      return NextResponse.json({
        success: false,
        saved: true,
        registered: false,
        registration_error: registrationError,
        registration_error_code: registrationErrorCode,
        phone_info: phoneInfo,
      })
    }

    after(async () => {
      try {
        const { data: shop } = await supabase
          .from('shopify_configs')
          .select('is_active')
          .eq('account_id', accountId)
          .maybeSingle()
        if (!shop || shop.is_active === false) return
        const { scheduleInstallShopifyOrderTemplates } = await import(
          '@/lib/shopify/install-order-templates'
        )
        await scheduleInstallShopifyOrderTemplates(supabase, accountId)
      } catch (err) {
        console.error('[whatsapp/config] shopify template install failed:', err)
      }
    })

    return NextResponse.json({
      success: true,
      saved: true,
      registered: registeredAt != null,
      // Credentials are valid and saved, but inbound webhook
      // registration was skipped because no PIN was supplied (e.g. a
      // Meta test number). The UI shows the "Not registered" banner
      // rather than claiming the number is fully live.
      registration_skipped: registrationSkipped,
      // 'admin_skipped' | 'mode_unknown' | 'already_registered' | null
      registration_skip_reason: registrationSkipReason,
      phone_info: phoneInfo,
    })
  } catch (error) {
    console.error('Error in WhatsApp config POST:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

/**
 * DELETE /api/whatsapp/config
 *
 * Removes the authenticated user's WhatsApp configuration row.
 * Used by the "Reset Configuration" button to recover from a corrupted
 * encrypted token (mismatched ENCRYPTION_KEY across environments).
 */
export async function DELETE() {
  try {
    const supabase = await createClient()

    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser()

    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const accountId = await resolveAccountId(supabase, user.id)
    if (!accountId) {
      return NextResponse.json(
        { error: 'Your profile is not linked to an account.' },
        { status: 403 },
      )
    }

    const { error: deleteError } = await supabase
      .from('whatsapp_config')
      .delete()
      .eq('account_id', accountId)

    if (deleteError) {
      console.error('Error deleting whatsapp_config:', deleteError)
      return NextResponse.json(
        { error: 'Failed to delete configuration' },
        { status: 500 }
      )
    }

    return NextResponse.json({ success: true })
  } catch (error) {
    console.error('Error in WhatsApp config DELETE:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
