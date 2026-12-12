import { describe, expect, it } from 'vitest'

import { summarizeDiagnostics, type DiagnosticsInput } from './diagnostics'

const NOW = new Date('2026-12-12T12:00:00Z')
const healthy: DiagnosticsInput = {
  tokenDecryptable: true,
  phoneMetadataOk: true,
  permissions: ['whatsapp_business_messaging', 'whatsapp_business_management'],
  messagingAccounts: [{ messagingAccountId: '900000000000001', isDefault: true, appSubscribed: true }],
  messagingAccountAmbiguous: false,
  expectedWebhookUrl: 'https://vachat.example/api/whatsapp/webhook',
  webhookOverride: { application: 'https://vachat.example/api/whatsapp/webhook' },
  registeredAt: '2026-12-12T08:00:00Z',
  lastRegistrationError: null,
  registrationBlockedUntil: null,
  pinMode: 'pin_deprecated',
  lastWebhookAt: '2026-12-12T09:00:00Z',
  inboundVerifiedAt: '2026-12-12T09:00:00Z',
  outboundVerifiedAt: '2026-12-12T09:05:00Z',
  now: NOW,
}
const ids = (x: DiagnosticsInput) => summarizeDiagnostics(x).diagnostics.map((d) => d.id)

describe('summarizeDiagnostics', () => {
  it('a fully verified number has no diagnostics', () => {
    const s = summarizeDiagnostics(healthy)
    expect(s).toMatchObject({ connectedInMeta: true, webhookWired: true, inboundVerified: true, outboundVerified: true })
    expect(s.diagnostics).toEqual([])
  })

  it('"connected in Meta" is not "verified in Vachat"', () => {
    const s = summarizeDiagnostics({ ...healthy, inboundVerifiedAt: null, outboundVerifiedAt: null, lastWebhookAt: null })
    expect(s.connectedInMeta).toBe(true)
    expect(s.inboundVerified).toBe(false)
    expect(s.diagnostics.map((d) => d.id)).toEqual(['no_webhooks_received', 'inbound_unverified', 'outbound_unverified'])
  })

  it('flags invalid tokens and missing permissions', () => {
    expect(ids({ ...healthy, phoneMetadataOk: false, phoneMetadataErrorCode: 190 })).toContain('token_invalid')
    const s = summarizeDiagnostics({ ...healthy, permissions: ['whatsapp_business_management'] })
    expect(s.diagnostics[0]).toMatchObject({ id: 'missing_permissions', severity: 'error' })
    expect(s.diagnostics[0].message).toContain('whatsapp_business_messaging')
  })

  it('flags a missing app subscription on the Messaging account', () => {
    const s = summarizeDiagnostics({
      ...healthy,
      messagingAccounts: [{ messagingAccountId: '900000000000001', isDefault: true, appSubscribed: false }],
    })
    expect(s.webhookWired).toBe(false)
    expect(s.diagnostics[0].id).toBe('not_subscribed:900000000000001')
  })

  it('flags a webhook override that diverts this number elsewhere', () => {
    const s = summarizeDiagnostics({
      ...healthy,
      webhookOverride: { phone_number: 'https://other-bsp.example/hook', application: healthy.expectedWebhookUrl! },
    })
    expect(s.webhookWired).toBe(false)
    expect(s.diagnostics.map((d) => d.id)).toContain('webhook_override')
    expect(s.diagnostics.find((d) => d.id === 'webhook_override')!.message).not.toContain('other-bsp')
  })

  it('flags an ambiguous Messaging account', () => {
    expect(ids({ ...healthy, messagingAccountAmbiguous: true })).toContain('messaging_account_ambiguous')
  })

  it('asks for the PIN-tab answer instead of telling users to create a PIN', () => {
    const s = summarizeDiagnostics({ ...healthy, registeredAt: null, pinMode: 'unknown' })
    const d = s.diagnostics.find((x) => x.id === 'not_registered')!
    expect(d.message).toMatch(/Two-step verification tab/)
    expect(d.message).not.toMatch(/create|reset/i)
  })
})
