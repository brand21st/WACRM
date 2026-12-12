import type { SupabaseClient } from '@supabase/supabase-js'

import { exchangeLoginCode } from '@/lib/meta/graph'
import { isUniqueViolation } from '@/lib/contacts/dedupe'
import { encrypt } from '@/lib/whatsapp/encryption'
import {
  getPhoneCoexistenceStatus,
  subscribeWabaToApp,
  verifyPhoneNumber,
  type MetaPhoneInfo,
} from '@/lib/whatsapp/meta-api'
import { invalidateWebhookAppSecretsCache } from '@/lib/whatsapp/webhook-app-secrets'
import {
  isMissingSchemaError,
  syncMessagingAccountSelection,
  upsertMessagingAccountLink,
} from '@/lib/whatsapp/messaging-accounts'
import {
  startCoexistenceSync,
  type CoexistenceSyncOutcome,
} from '@/lib/whatsapp/coexistence/sync'

export class EmbeddedSignupError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
    this.name = 'EmbeddedSignupError'
  }
}

export interface EmbeddedSignupInput {
  code: string
  wabaId: string
  phoneNumberId: string
  businessId: string | null
  /** Session event was FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING. */
  coexistence: boolean
}

const NUMERIC_ID = /^\d{5,32}$/

export function parseEmbeddedSignupBody(
  body: Record<string, unknown> | null,
): EmbeddedSignupInput {
  if (!body) throw new EmbeddedSignupError('Request body must be JSON', 400)
  const str = (key: string) =>
    typeof body[key] === 'string' ? (body[key] as string).trim() : ''
  const code = str('code')
  const wabaId = str('waba_id')
  const phoneNumberId = str('phone_number_id')
  const businessId = str('business_id')
  if (!code) throw new EmbeddedSignupError('Missing signup code', 400)
  if (!NUMERIC_ID.test(wabaId)) {
    throw new EmbeddedSignupError('Missing or invalid waba_id', 400)
  }
  if (!NUMERIC_ID.test(phoneNumberId)) {
    throw new EmbeddedSignupError('Missing or invalid phone_number_id', 400)
  }
  return {
    code,
    wabaId,
    phoneNumberId,
    businessId: NUMERIC_ID.test(businessId) ? businessId : null,
    coexistence: body.coexistence === true,
  }
}

export interface EmbeddedSignupResult {
  phoneInfo: MetaPhoneInfo
  onboardingMethod: 'embedded_signup' | 'coexistence'
  registered: boolean
  sync: CoexistenceSyncOutcome | null
}

const ALREADY_CLAIMED =
  'This WhatsApp phone number is already linked to another account on this instance.'

/**
 * Finish Embedded Signup for a Tech Provider:
 *   1. exchange the 5-minute code for the customer's business token
 *   2. subscribe our app to the customer's WABA webhooks
 *   3. save the encrypted config
 *   4. for WhatsApp Business app numbers (coexistence): skip /register —
 *      the number is already registered — and immediately start the
 *      one-shot contacts + history sync (24h deadline).
 *
 * New Cloud API numbers still need /register. We leave `registered_at`
 * empty so Settings asks the admin whether WhatsApp Manager still shows
 * the Two-step verification tab (legacy PIN) or not (PIN deprecated by
 * Meta) — there is no API signal for that, and we never set a PIN on the
 * merchant's behalf.
 *
 * The `waba_id` Embedded Signup returns is the Messaging account Meta
 * created for this partner (account-model Phase 1); it is linked as the
 * number's default Messaging account.
 */
export async function completeEmbeddedSignup(args: {
  db: SupabaseClient
  admin: SupabaseClient
  accountId: string
  userId: string
  input: EmbeddedSignupInput
}): Promise<EmbeddedSignupResult> {
  const { db, admin, accountId, userId, input } = args

  const { data: claimed, error: claimedError } = await admin
    .from('whatsapp_config')
    .select('account_id')
    .eq('phone_number_id', input.phoneNumberId)
    .neq('account_id', accountId)
    .maybeSingle()
  if (claimedError) {
    console.error('[embedded-signup] claim check failed:', claimedError)
    throw new EmbeddedSignupError('Failed to validate configuration', 500)
  }
  if (claimed) throw new EmbeddedSignupError(ALREADY_CLAIMED, 409)

  let accessToken: string
  try {
    accessToken = (await exchangeLoginCode({ code: input.code })).accessToken
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    throw new EmbeddedSignupError(
      `Meta rejected the signup code: ${message}. The code is valid for 5 minutes — run the signup again.`,
      400,
    )
  }

  let phoneInfo: MetaPhoneInfo
  try {
    phoneInfo = await verifyPhoneNumber({
      phoneNumberId: input.phoneNumberId,
      accessToken,
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    throw new EmbeddedSignupError(`Meta API error: ${message}`, 400)
  }

  let subscribedAppsAt: string | null = null
  try {
    await subscribeWabaToApp({ wabaId: input.wabaId, accessToken })
    subscribedAppsAt = new Date().toISOString()
  } catch (err) {
    // Without the subscription no webhooks (messages, echoes, history)
    // reach us, so for coexistence this is fatal — the 24h sync
    // window would be wasted.
    const message = err instanceof Error ? err.message : String(err)
    if (input.coexistence) {
      throw new EmbeddedSignupError(
        `Could not subscribe to the WhatsApp account's webhooks: ${message}`,
        502,
      )
    }
    console.warn('[embedded-signup] subscribed_apps failed (non-fatal):', message)
  }

  let isOnBizApp: boolean | null = null
  if (input.coexistence) {
    try {
      isOnBizApp = (
        await getPhoneCoexistenceStatus({
          phoneNumberId: input.phoneNumberId,
          accessToken,
        })
      ).isOnBizApp
    } catch (err) {
      console.warn(
        '[embedded-signup] is_on_biz_app check failed (non-fatal):',
        err instanceof Error ? err.message : err,
      )
    }
  }

  const now = new Date().toISOString()
  const onboardingMethod = input.coexistence ? 'coexistence' : 'embedded_signup'
  const row = {
    phone_number_id: input.phoneNumberId,
    waba_id: input.wabaId,
    business_id: input.businessId,
    access_token: encrypt(accessToken),
    // Platform app: webhooks verify against the platform secret, not a
    // per-tenant one, so clear any bring-your-own-app credentials.
    meta_app_id: null,
    meta_app_secret: null,
    onboarding_method: onboardingMethod,
    status: 'connected',
    connected_at: now,
    registered_at: input.coexistence ? now : null,
    subscribed_apps_at: subscribedAppsAt,
    last_registration_error: null,
    is_on_biz_app: isOnBizApp,
    coexistence_onboarded_at: input.coexistence ? now : null,
    // A fresh onboarding resets Meta's one-shot sync allowance.
    contacts_sync_requested_at: null,
    contacts_sync_request_id: null,
    history_sync_requested_at: null,
    history_sync_request_id: null,
    history_sync_status: null,
    history_sync_progress: null,
    history_sync_error: null,
    history_synced_at: null,
    partner_removed_at: null,
    disconnection_reason: null,
    updated_at: now,
  }

  const { data: existing } = await db
    .from('whatsapp_config')
    .select('id')
    .eq('account_id', accountId)
    .maybeSingle()

  const { error: saveError } = existing
    ? await db.from('whatsapp_config').update(row).eq('account_id', accountId)
    : await db
        .from('whatsapp_config')
        .insert({ account_id: accountId, user_id: userId, ...row })

  if (saveError) {
    if (isUniqueViolation(saveError)) {
      throw new EmbeddedSignupError(ALREADY_CLAIMED, 409)
    }
    console.error('[embedded-signup] save failed:', saveError)
    throw new EmbeddedSignupError('Failed to save configuration', 500)
  }
  invalidateWebhookAppSecretsCache()

  try {
    const { data: saved } = await db
      .from('whatsapp_config')
      .select('id')
      .eq('account_id', accountId)
      .maybeSingle()
    const configId = (saved as { id?: string } | null)?.id
    if (configId) {
      await upsertMessagingAccountLink(db, {
        accountId,
        whatsappConfigId: configId,
        messagingAccountId: input.wabaId,
        source: 'embedded_signup',
        makeDefault: true,
        subscribedAppsAt: subscribedAppsAt ?? undefined,
      })
      await syncMessagingAccountSelection(db, {
        whatsappConfigId: configId,
        phoneNumberId: input.phoneNumberId,
      })
    }
  } catch (err) {
    if (!isMissingSchemaError(err)) {
      console.warn(
        '[embedded-signup] Messaging account link failed (non-fatal):',
        err instanceof Error ? err.message : err,
      )
    }
  }

  let sync: CoexistenceSyncOutcome | null = null
  if (input.coexistence) {
    sync = await startCoexistenceSync({
      db: admin,
      accountId,
      phoneNumberId: input.phoneNumberId,
      accessToken,
      row: {
        coexistence_onboarded_at: now,
        contacts_sync_requested_at: null,
        history_sync_requested_at: null,
      },
    })
  }

  return {
    phoneInfo,
    onboardingMethod,
    registered: input.coexistence,
    sync,
  }
}
