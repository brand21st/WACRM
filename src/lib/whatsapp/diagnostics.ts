/**
 * Turn raw WhatsApp connection probes into actionable diagnostics.
 *
 * Two separate questions, deliberately kept apart in the UI:
 *   * "Connected in Meta" — the token works and Meta knows the number.
 *   * "Verified in Vachat" — Vachat actually processed an inbound
 *     message webhook / a delivered-or-read receipt for this number.
 * A number can be green in WhatsApp Manager and still never deliver a
 * webhook to Vachat (wrong subscription, webhook override pointing
 * elsewhere, missing permission, ambiguous Messaging account…).
 *
 * Messages are written for business admins: no tokens, no secrets, no
 * stack traces.
 */

export type DiagnosticSeverity = 'error' | 'warning' | 'info'

export interface Diagnostic {
  id: string
  severity: DiagnosticSeverity
  message: string
}

export interface MessagingAccountProbe {
  messagingAccountId: string
  isDefault: boolean
  /** null = could not check */
  appSubscribed: boolean | null
  error?: string | null
}

export interface DiagnosticsInput {
  tokenDecryptable: boolean
  /** GET /{phone_number_id} succeeded */
  phoneMetadataOk: boolean
  /** Meta error code from the phone lookup, if it failed */
  phoneMetadataErrorCode?: number | null
  /** null = permissions could not be read for this token type */
  permissions: string[] | null
  messagingAccounts: MessagingAccountProbe[]
  messagingAccountAmbiguous: boolean
  /** Our webhook URL for comparison with overrides */
  expectedWebhookUrl: string | null
  webhookOverride: {
    phone_number?: string
    whatsapp_business_account?: string
    application?: string
  } | null
  registeredAt: string | null
  lastRegistrationError: string | null
  registrationBlockedUntil: string | null
  pinMode: string | null
  lastWebhookAt: string | null
  inboundVerifiedAt: string | null
  outboundVerifiedAt: string | null
  now?: Date
}

export interface DiagnosticsSummary {
  connectedInMeta: boolean
  registered: boolean
  webhookWired: boolean
  inboundVerified: boolean
  outboundVerified: boolean
  diagnostics: Diagnostic[]
}

const REQUIRED_PERMISSIONS = ['whatsapp_business_messaging', 'whatsapp_business_management']

function sameUrl(a: string, b: string): boolean {
  const norm = (u: string) => u.trim().replace(/\/+$/, '').toLowerCase()
  return norm(a) === norm(b)
}

export function summarizeDiagnostics(input: DiagnosticsInput): DiagnosticsSummary {
  const d: Diagnostic[] = []
  const now = input.now ?? new Date()

  if (!input.tokenDecryptable) {
    d.push({
      id: 'token_unreadable',
      severity: 'error',
      message:
        'The saved access token can no longer be read by this server (the encryption key changed). Re-enter the access token and save.',
    })
  } else if (!input.phoneMetadataOk) {
    const invalidToken = input.phoneMetadataErrorCode === 190
    d.push({
      id: invalidToken ? 'token_invalid' : 'phone_lookup_failed',
      severity: 'error',
      message: invalidToken
        ? 'Meta rejected the access token (expired or revoked). Generate a new permanent System User token and save it.'
        : 'Meta did not return this phone number for the saved token. Check the Phone Number ID and that the token has access to it.',
    })
  }

  if (input.permissions) {
    const missing = REQUIRED_PERMISSIONS.filter((p) => !input.permissions!.includes(p))
    if (missing.length > 0) {
      d.push({
        id: 'missing_permissions',
        severity: 'error',
        message: `The access token is missing ${missing.join(' and ')}. Re-issue the System User token with these permissions.`,
      })
    }
  }

  if (input.messagingAccounts.length === 0) {
    d.push({
      id: 'no_messaging_account',
      severity: 'error',
      message:
        'No Messaging account (WhatsApp Business Account ID) is saved for this number, so Vachat cannot subscribe to its webhooks or sync templates.',
    })
  }
  for (const m of input.messagingAccounts) {
    if (m.appSubscribed === false) {
      d.push({
        id: `not_subscribed:${m.messagingAccountId}`,
        severity: m.isDefault ? 'error' : 'warning',
        message: `This app is not subscribed to webhooks on Messaging account ${m.messagingAccountId}. ${
          m.isDefault ? 'Save the configuration again to subscribe it.' : 'Messages through that account will not reach Vachat.'
        }`,
      })
    } else if (m.appSubscribed === null && m.error) {
      d.push({
        id: `subscription_unknown:${m.messagingAccountId}`,
        severity: 'warning',
        message: `Could not check the webhook subscription on Messaging account ${m.messagingAccountId}: ${m.error}`,
      })
    }
  }

  if (input.messagingAccountAmbiguous) {
    d.push({
      id: 'messaging_account_ambiguous',
      severity: 'error',
      message:
        'This number is linked to several Messaging accounts and none is chosen for sending. Choose the Messaging account to bill; sending is paused until you do.',
    })
  }

  if (input.expectedWebhookUrl && input.webhookOverride) {
    const o = input.webhookOverride
    const effective = o.phone_number || o.whatsapp_business_account
    if (effective && !sameUrl(effective, input.expectedWebhookUrl)) {
      d.push({
        id: 'webhook_override',
        severity: 'error',
        message: `A webhook override on ${
          o.phone_number ? 'this phone number' : 'the Messaging account'
        } sends this number's messages to a different URL, so they do not reach Vachat. Remove or update the override in Meta.`,
      })
    }
  }

  const registered = Boolean(input.registeredAt)
  if (!registered) {
    const blocked = input.registrationBlockedUntil && Date.parse(input.registrationBlockedUntil) > now.getTime()
    d.push({
      id: blocked ? 'registration_rate_limited' : 'not_registered',
      severity: 'warning',
      message: blocked
        ? `Meta has paused registration for this number until ${new Date(input.registrationBlockedUntil!).toLocaleString()}.`
        : input.lastRegistrationError
          ? `Registration with Cloud API has not completed: ${input.lastRegistrationError}`
          : input.pinMode === 'unknown' || !input.pinMode
            ? 'Registration not completed. Tell Vachat whether WhatsApp Manager still shows the Two-step verification tab for this number, then save.'
            : 'Registration not completed. Save the configuration to register the number.',
    })
  }

  const subscribedDefault = input.messagingAccounts.find((m) => m.isDefault)?.appSubscribed === true
  const webhookWired = subscribedDefault && !d.some((x) => x.id === 'webhook_override')

  // "Registered + subscribed for an hour, but no webhook ever arrived"
  // is the classic delivery failure (wrong callback URL, signature
  // secret mismatch, server unreachable). Meta's delivery log is not
  // available over the API, so infer it.
  if (registered && webhookWired && !input.lastWebhookAt && input.registeredAt) {
    const since = now.getTime() - Date.parse(input.registeredAt)
    if (since > 60 * 60 * 1000) {
      d.push({
        id: 'no_webhooks_received',
        severity: 'warning',
        message:
          'Meta reports the number as set up, but Vachat has not received any webhook for it yet. Send a test message to the number; if it does not appear, check the callback URL, verify token and app secret in the Meta app dashboard.',
      })
    }
  }
  if (!input.inboundVerifiedAt) {
    d.push({
      id: 'inbound_unverified',
      severity: 'info',
      message: 'No incoming message has been received through Vachat yet. Send a WhatsApp message to this number to confirm.',
    })
  }
  if (!input.outboundVerifiedAt) {
    d.push({
      id: 'outbound_unverified',
      severity: 'info',
      message: 'No delivery receipt has been received yet. Reply from the inbox to confirm outgoing messages are delivered.',
    })
  }

  return {
    connectedInMeta: input.tokenDecryptable && input.phoneMetadataOk,
    registered,
    webhookWired,
    inboundVerified: Boolean(input.inboundVerifiedAt),
    outboundVerified: Boolean(input.outboundVerifiedAt),
    diagnostics: d,
  }
}
