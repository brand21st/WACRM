/**
 * POST /api/whatsapp/config — Cloud API registration for legacy-PIN and
 * deprecated-PIN numbers, plus Messaging-account linking. Meta is a
 * fetch mock; the database is in memory. Nothing leaves the process.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createMemoryDb, type MemoryDb } from '@/lib/whatsapp/memory-db.test-helper'

const h = vi.hoisted(() => ({ db: null as unknown as MemoryDb }))

vi.mock('next/server', () => ({
  after: () => undefined,
  NextResponse: {
    json: (body: unknown, init?: { status?: number }) => ({ body, status: init?.status ?? 200 }),
  },
}))
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: { id: 'user-A' } }, error: null }) },
    from: (t: string) => h.db.from(t),
  }),
}))
vi.mock('@supabase/supabase-js', () => ({ createClient: () => h.db }))
vi.mock('@/lib/billing/entitlements', () => ({ assertWhatsAppConnect: async () => undefined }))
vi.mock('@/lib/whatsapp/webhook-app-secrets', () => ({ invalidateWebhookAppSecretsCache: () => undefined }))

import { POST } from './route'

const PN = '100000000000001'
const WABA = '900000000000001'

type Res = { status: number; body: Record<string, unknown> }
let fetchMock: ReturnType<typeof vi.fn>
let registerBodies: Record<string, unknown>[]
let registerResponse: () => Response

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

beforeEach(() => {
  const fresh = createMemoryDb({
    profiles: [{ user_id: 'user-A', account_id: 'acc-A' }],
    whatsapp_config: [],
    whatsapp_messaging_accounts: [],
  })
  if (!h.db) h.db = fresh
  else {
    for (const k of Object.keys(h.db.tables)) delete h.db.tables[k]
    Object.assign(h.db.tables, fresh.tables)
  }
  registerBodies = []
  registerResponse = () => json({ success: true })
  fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.includes('/register')) {
      registerBodies.push(JSON.parse(String(init?.body)))
      return registerResponse()
    }
    if (url.includes('/subscribed_apps')) return json({ success: true })
    return json({ id: PN, display_phone_number: '+91 88912 45100', verified_name: 'Shop' })
  })
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function save(extra: Record<string, unknown>): Promise<Res> {
  const req = {
    json: async () => ({ phone_number_id: PN, waba_id: WABA, access_token: 'EAAtesttoken000', ...extra }),
  } as unknown as Request
  return (await POST(req)) as unknown as Res
}
const row = () => h.db.tables.whatsapp_config[0]

describe('deprecated-PIN number (no Two-step verification tab)', () => {
  it('registers with a valid 6-digit pin parameter and never asks for a PIN', async () => {
    const res = await save({ pin_mode: 'pin_deprecated' })
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ success: true, registered: true })
    expect(registerBodies).toHaveLength(1)
    expect(registerBodies[0].messaging_product).toBe('whatsapp')
    expect(String(registerBodies[0].pin)).toMatch(/^\d{6}$/)
    expect(row()).toMatchObject({ cloud_api_pin_mode: 'pin_deprecated', last_registration_error: null })
    expect(row().registered_at).toBeTruthy()
    // The generated value is not persisted anywhere (no PIN column).
    const keys = Object.keys(row()).filter((k) => /pin/i.test(k))
    expect(keys).toEqual(['cloud_api_pin_mode'])
  })

  it('re-saving an already-registered number does not call /register again', async () => {
    await save({ pin_mode: 'pin_deprecated' })
    await save({ pin_mode: 'pin_deprecated' })
    expect(registerBodies).toHaveLength(1)
  })

  it('if Meta still validates the PIN, explains the number is not eligible yet', async () => {
    registerResponse = () =>
      json({ error: { message: 'Two-step verification PIN incorrect.', code: 133005 } }, 400)
    const res = await save({ pin_mode: 'pin_deprecated' })
    expect(res.body).toMatchObject({ saved: true, registered: false, registration_error_code: 133005 })
    expect(String(res.body.registration_error)).toMatch(/not been retired/)
    expect(registerBodies).toHaveLength(1) // no automatic retry
  })
})

describe('legacy number (Two-step verification tab shown)', () => {
  it('registers with the existing PIN exactly as typed, and never logs it', async () => {
    const logs: string[] = []
    for (const m of ['log', 'info', 'warn', 'error'] as const) {
      vi.spyOn(console, m).mockImplementation((...a: unknown[]) => {
        logs.push(a.map(String).join(' '))
      })
    }
    registerResponse = () =>
      json({ error: { message: 'Two-step verification PIN incorrect.', code: 133005 } }, 400)
    await save({ pin_mode: 'legacy_pin', pin: '482913' })
    expect(registerBodies[0].pin).toBe('482913')
    expect(logs.join('\n')).not.toContain('482913')
    expect(logs.join('\n')).not.toContain('EAAtesttoken000')
    expect(JSON.stringify(h.db.tables)).not.toContain('482913')
  })

  it('refuses without a PIN and does not call Meta', async () => {
    const res = await save({ pin_mode: 'legacy_pin' })
    expect(res.status).toBe(400)
    expect(res.body.code).toBe('pin_required')
    expect(registerBodies).toHaveLength(0)
  })

  it('a successful legacy registration is stored', async () => {
    const res = await save({ pin_mode: 'legacy_pin', pin: '111222' })
    expect(res.body).toMatchObject({ registered: true })
    expect(row().cloud_api_pin_mode).toBe('legacy_pin')
  })
})

describe('no answer yet / rate limits', () => {
  it('blank form without a mode saves credentials but does not guess', async () => {
    const res = await save({})
    expect(res.body).toMatchObject({ success: true, registered: false, registration_skipped: true, registration_skip_reason: 'mode_unknown' })
    expect(registerBodies).toHaveLength(0)
  })

  it('133016 blocks further attempts locally for 72h', async () => {
    registerResponse = () => json({ error: { message: 'Rate limit', code: 133016 } }, 400)
    await save({ pin_mode: 'pin_deprecated' })
    expect(row().registration_blocked_until).toBeTruthy()
    const again = await save({ pin_mode: 'pin_deprecated' })
    expect(again.status).toBe(429)
    expect(registerBodies).toHaveLength(1)
  })
})

describe('Messaging accounts', () => {
  it('links the WABA ID as the default Messaging account; single account → no send parameter', async () => {
    await save({ pin_mode: 'pin_deprecated' })
    expect(h.db.tables.whatsapp_messaging_accounts).toEqual([
      expect.objectContaining({ messaging_account_id: WABA, is_default: true, account_id: 'acc-A' }),
    ])
    expect(row()).toMatchObject({ waba_id: WABA, send_messaging_account_id: null, messaging_account_ambiguous: false })
  })

  it('with a second Messaging account on the same number, sends carry the default', async () => {
    await save({ pin_mode: 'pin_deprecated' })
    const { upsertMessagingAccountLink, syncMessagingAccountSelection } = await import(
      '@/lib/whatsapp/messaging-accounts'
    )
    await upsertMessagingAccountLink(h.db as never, {
      accountId: 'acc-A',
      whatsappConfigId: String(row().id),
      messagingAccountId: '900000000000777',
      source: 'manual',
    })
    const sel = await syncMessagingAccountSelection(h.db as never, { whatsappConfigId: String(row().id) })
    expect(sel).toEqual({ defaultId: WABA, sendMessagingAccountId: WABA, ambiguous: false })
    expect(row().send_messaging_account_id).toBe(WABA)

    // Switching the default re-routes billing explicitly.
    await upsertMessagingAccountLink(h.db as never, {
      accountId: 'acc-A',
      whatsappConfigId: String(row().id),
      messagingAccountId: '900000000000777',
      source: 'manual',
      makeDefault: true,
    })
    await syncMessagingAccountSelection(h.db as never, { whatsappConfigId: String(row().id) })
    expect(row()).toMatchObject({ waba_id: '900000000000777', send_messaging_account_id: '900000000000777' })
    expect(h.db.tables.whatsapp_messaging_accounts.filter((m) => m.is_default)).toHaveLength(1)
  })
})
