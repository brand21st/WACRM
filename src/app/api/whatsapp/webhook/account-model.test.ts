/**
 * Account-model routing for the WhatsApp webhook, against an in-memory
 * database (real filtering, real HMAC signatures, real decrypt).
 *
 * Scenario mirrors production: two business numbers under ONE Messaging
 * account (WABA), each connected to its own Vachat tenant, plus a third
 * tenant on a different Messaging account. Fixture IDs are fake; no
 * request leaves the process.
 */
import crypto from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createMemoryDb, type MemoryDb } from '@/lib/whatsapp/memory-db.test-helper'
import { encrypt } from '@/lib/whatsapp/encryption'

const h = vi.hoisted(() => ({
  db: null as unknown as MemoryDb,
  fanout: [] as { accountId: string; conversationId: string; metaMessageId: string; phone: string }[],
  events: [] as { accountId: string; event: string; payload: Record<string, unknown> }[],
}))

vi.mock('next/server', () => ({
  after: () => undefined,
  NextResponse: {
    json: (body: unknown, init?: { status?: number }) => ({ body, status: init?.status ?? 200 }),
  },
}))
vi.mock('@supabase/supabase-js', () => ({ createClient: () => h.db }))
vi.mock('@/lib/whatsapp/webhook-app-secrets', () => ({
  getWebhookAppSecrets: async () => [],
}))
vi.mock('@/lib/ai/platform-settings', () => ({
  loadAccountPlatformFlags: async () => null,
}))
vi.mock('@/lib/inbox/inbound-fanout', () => ({
  dispatchInboundFanout: async (a: {
    accountId: string
    conversation: { id: string }
    metaMessageId: string
    contactDisplayPhone: string
  }) => {
    h.fanout.push({
      accountId: a.accountId,
      conversationId: a.conversation.id,
      metaMessageId: a.metaMessageId,
      phone: a.contactDisplayPhone,
    })
  },
}))
vi.mock('@/lib/webhooks/deliver', () => ({
  dispatchWebhookEvent: async (
    _db: unknown,
    accountId: string,
    event: string,
    payload: Record<string, unknown>,
  ) => {
    h.events.push({ accountId, event, payload })
  },
}))
vi.mock('@/lib/postbus/notification-status', () => ({
  applyPostBusNotificationStatus: async () => ({}),
}))
vi.mock('@/lib/ai/follow-up', () => ({ cancelConversationFollowUp: async () => undefined }))

import { POST } from './route'
import { sendMessageToConversation } from '@/lib/whatsapp/send-message'
import { __setSendRoutingLookup, invalidateSendRoutingCache } from '@/lib/whatsapp/send-routing'

const SECRET = 'test-meta-app-secret' // META_APP_SECRET in vitest.config.ts
const SHARED_WABA = '900000000000001'
const OTHER_WABA = '900000000000002'
const PN_1 = '100000000000001' // e.g. the deprecated-PIN number
const PN_2 = '100000000000002' // e.g. the second number, same WABA
const PN_3 = '100000000000003' // tenant C, different WABA

function seed() {
  return createMemoryDb({
    whatsapp_config: [
      { id: 'cfg-a', account_id: 'acc-A', user_id: 'user-A', phone_number_id: PN_1, waba_id: SHARED_WABA, access_token: encrypt('token-A'), status: 'connected' },
      { id: 'cfg-b', account_id: 'acc-B', user_id: 'user-B', phone_number_id: PN_2, waba_id: SHARED_WABA, access_token: encrypt('token-B'), status: 'connected' },
      { id: 'cfg-c', account_id: 'acc-C', user_id: 'user-C', phone_number_id: PN_3, waba_id: OTHER_WABA, access_token: encrypt('token-C'), status: 'connected' },
    ],
    whatsapp_messaging_accounts: [
      { id: 'ma-a', account_id: 'acc-A', whatsapp_config_id: 'cfg-a', messaging_account_id: SHARED_WABA, is_default: true },
      { id: 'ma-b', account_id: 'acc-B', whatsapp_config_id: 'cfg-b', messaging_account_id: SHARED_WABA, is_default: true },
      { id: 'ma-c', account_id: 'acc-C', whatsapp_config_id: 'cfg-c', messaging_account_id: OTHER_WABA, is_default: true },
    ],
    contacts: [],
    conversations: [],
    messages: [],
    broadcast_recipients: [],
    broadcasts: [],
  })
}

function sign(raw: string, secret = SECRET) {
  return 'sha256=' + crypto.createHmac('sha256', secret).update(raw).digest('hex')
}

function request(body: unknown, signature?: string | null) {
  const raw = JSON.stringify(body)
  const sig = signature === undefined ? sign(raw) : signature
  return {
    text: async () => raw,
    headers: { get: (k: string) => (k.toLowerCase() === 'x-hub-signature-256' ? sig : null) },
  } as unknown as Request
}

function inbound(entryId: string, phoneNumberId: string, msgs: Record<string, unknown>[], contacts: Record<string, unknown>[]) {
  return {
    object: 'whatsapp_business_account',
    entry: [
      {
        id: entryId,
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: { display_phone_number: 'x', phone_number_id: phoneNumberId },
              contacts,
              messages: msgs,
            },
          },
        ],
      },
    ],
  }
}

function statusEvent(entryId: string, phoneNumberId: string, statuses: Record<string, unknown>[]) {
  return {
    object: 'whatsapp_business_account',
    entry: [
      {
        id: entryId,
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: { display_phone_number: 'x', phone_number_id: phoneNumberId },
              statuses,
            },
          },
        ],
      },
    ],
  }
}

const text = (id: string, from: string, body: string, extra: Record<string, unknown> = {}) => ({
  id,
  from,
  timestamp: '1765500000',
  type: 'text',
  text: { body },
  ...extra,
})

beforeEach(() => {
  // The route caches its admin client, so keep one db object and swap
  // its tables between tests.
  const fresh = seed()
  if (!h.db) {
    h.db = fresh
  } else {
    for (const k of Object.keys(h.db.tables)) delete h.db.tables[k]
    Object.assign(h.db.tables, fresh.tables)
  }
  h.fanout = []
  h.events = []
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  vi.spyOn(console, 'info').mockImplementation(() => undefined)
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  __setSendRoutingLookup(null)
  invalidateSendRoutingCache()
})

const convsOf = (acc: string) => h.db.tables.conversations.filter((c) => c.account_id === acc)
const msgsOf = (acc: string) => {
  const ids = new Set(convsOf(acc).map((c) => c.id))
  return h.db.tables.messages.filter((m) => ids.has(m.conversation_id))
}

describe('webhook signature', () => {
  it('rejects a payload signed with the wrong secret and stores nothing', async () => {
    const body = inbound(SHARED_WABA, PN_1, [text('wamid.1', '919800000001', 'hi')], [{ wa_id: '919800000001', profile: { name: 'Asha' } }])
    const res = (await POST(request(body, sign(JSON.stringify(body), 'wrong-secret')))) as unknown as { status: number }
    expect(res.status).toBe(401)
    expect(h.db.tables.messages).toHaveLength(0)
  })

  it('rejects a missing signature', async () => {
    const body = inbound(SHARED_WABA, PN_1, [text('wamid.1', '919800000001', 'hi')], [])
    const res = (await POST(request(body, null))) as unknown as { status: number }
    expect(res.status).toBe(401)
  })
})

describe('two numbers under one Messaging account', () => {
  it('each inbound message lands in its own tenant inbox, by metadata.phone_number_id', async () => {
    await POST(request(inbound(SHARED_WABA, PN_1, [text('wamid.p1', '919800000001', 'to number one')], [{ wa_id: '919800000001', profile: { name: 'Asha' } }])))
    await POST(request(inbound(SHARED_WABA, PN_2, [text('wamid.p2', '919800000002', 'to number two')], [{ wa_id: '919800000002', profile: { name: 'Ravi' } }])))

    expect(msgsOf('acc-A').map((m) => m.message_id)).toEqual(['wamid.p1'])
    expect(msgsOf('acc-B').map((m) => m.message_id)).toEqual(['wamid.p2'])
    expect(msgsOf('acc-C')).toHaveLength(0)
    expect(h.fanout.map((f) => [f.accountId, f.metaMessageId])).toEqual([
      ['acc-A', 'wamid.p1'],
      ['acc-B', 'wamid.p2'],
    ])
    // Both numbers are now "inbound verified" independently.
    const cfg = (id: string) => h.db.tables.whatsapp_config.find((c) => c.id === id)!
    expect(cfg('cfg-a').inbound_verified_at).toBeTruthy()
    expect(cfg('cfg-b').inbound_verified_at).toBeTruthy()
    expect(cfg('cfg-c').inbound_verified_at).toBeUndefined()
  })

  it('the same customer messaging both numbers gets one conversation per tenant', async () => {
    const who = [{ wa_id: '919811111111', profile: { name: 'Meera' } }]
    await POST(request(inbound(SHARED_WABA, PN_1, [text('wamid.a', '919811111111', 'hello A')], who)))
    await POST(request(inbound(SHARED_WABA, PN_2, [text('wamid.b', '919811111111', 'hello B')], who)))
    expect(convsOf('acc-A')).toHaveLength(1)
    expect(convsOf('acc-B')).toHaveLength(1)
    expect(h.db.tables.contacts.filter((c) => c.account_id === 'acc-A')).toHaveLength(1)
    expect(h.db.tables.contacts.filter((c) => c.account_id === 'acc-B')).toHaveLength(1)
  })

  it('replies go out from the replying tenant’s own phone number and token', async () => {
    await POST(request(inbound(SHARED_WABA, PN_1, [text('wamid.p1', '919800000001', 'q1')], [{ wa_id: '919800000001', profile: { name: 'Asha' } }])))
    await POST(request(inbound(SHARED_WABA, PN_2, [text('wamid.p2', '919800000002', 'q2')], [{ wa_id: '919800000002', profile: { name: 'Ravi' } }])))

    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ messages: [{ id: `wamid.out.${fetchMock.mock.calls.length}` }] }), { status: 200 }),
    )
    vi.stubGlobal('fetch', fetchMock)
    __setSendRoutingLookup(async () => ({ messagingAccountId: null, ambiguous: false }))

    await sendMessageToConversation(h.db as never, 'acc-B', {
      conversationId: String(convsOf('acc-B')[0].id),
      messageType: 'text',
      contentText: 'reply from B',
    })
    await sendMessageToConversation(h.db as never, 'acc-A', {
      conversationId: String(convsOf('acc-A')[0].id),
      messageType: 'text',
      contentText: 'reply from A',
    })

    const calls = fetchMock.mock.calls as unknown as [string, RequestInit][]
    expect(calls[0][0]).toContain(`/${PN_2}/messages`)
    expect((calls[0][1].headers as Record<string, string>).Authorization).toBe('Bearer token-B')
    expect(JSON.parse(String(calls[0][1].body)).to).toBe('919800000002')
    expect(calls[1][0]).toContain(`/${PN_1}/messages`)
    expect((calls[1][1].headers as Record<string, string>).Authorization).toBe('Bearer token-A')
    expect(msgsOf('acc-B').some((m) => m.content_text === 'reply from B')).toBe(true)
    expect(msgsOf('acc-A').some((m) => m.content_text === 'reply from B')).toBe(false)
  })
})

describe('inbound identity and duplicates', () => {
  it('pairs messages with contacts by wa_id, not array position', async () => {
    const body = inbound(
      SHARED_WABA,
      PN_1,
      [text('wamid.x', '919822222222', 'from X'), text('wamid.y', '919833333333', 'from Y')],
      // Reversed relative to messages.
      [
        { wa_id: '919833333333', profile: { name: 'Yusuf' } },
        { wa_id: '919822222222', profile: { name: 'Xena' } },
      ],
    )
    await POST(request(body))
    const contacts = h.db.tables.contacts
    expect(contacts.find((c) => String(c.phone).endsWith('919822222222'))?.name).toBe('Xena')
    expect(contacts.find((c) => String(c.phone).endsWith('919833333333'))?.name).toBe('Yusuf')
  })

  it('accepts a username-only customer (BSUID, no phone) without crashing or misrouting', async () => {
    const body = inbound(
      SHARED_WABA,
      PN_2,
      [{ id: 'wamid.u1', from_user_id: 'IN.1234567890', timestamp: '1765500000', type: 'text', text: { body: 'hi' } }],
      [{ user_id: 'IN.1234567890', profile: { name: 'Anon' } }],
    )
    await POST(request(body))
    await POST(request({ ...body, entry: [{ ...body.entry[0], changes: [{ ...body.entry[0].changes[0], value: { ...body.entry[0].changes[0].value, messages: [{ id: 'wamid.u2', from_user_id: 'IN.1234567890', timestamp: '1765500001', type: 'text', text: { body: 'again' } }] } }] }] }))
    const contacts = h.db.tables.contacts.filter((c) => c.account_id === 'acc-B')
    expect(contacts).toHaveLength(1)
    expect(contacts[0]).toMatchObject({ phone: null, whatsapp_user_id: 'IN.1234567890' })
    expect(msgsOf('acc-B').map((m) => m.message_id).sort()).toEqual(['wamid.u1', 'wamid.u2'])
  })

  it('a retried delivery of the same message is stored and fanned out once', async () => {
    const body = inbound(SHARED_WABA, PN_1, [text('wamid.dup', '919800000001', 'once')], [{ wa_id: '919800000001', profile: { name: 'Asha' } }])
    await POST(request(body))
    await POST(request(body))
    expect(msgsOf('acc-A').filter((m) => m.message_id === 'wamid.dup')).toHaveLength(1)
    expect(h.fanout.filter((f) => f.metaMessageId === 'wamid.dup')).toHaveLength(1)
  })
})

describe('tenant isolation', () => {
  it('drops an event for a number that arrives via another tenant’s Messaging account', async () => {
    // PN_1 belongs to tenant A (SHARED_WABA). An event claiming PN_1 but
    // delivered through tenant C's Messaging account must not land in A.
    await POST(request(inbound(OTHER_WABA, PN_1, [text('wamid.bad', '919800000009', 'spoof')], [{ wa_id: '919800000009', profile: { name: 'Z' } }])))
    expect(h.db.tables.messages).toHaveLength(0)
    expect(h.fanout).toHaveLength(0)
  })

  it('routes by number when the Messaging account is unknown to every tenant (legacy rows keep working)', async () => {
    await POST(request(inbound('955555555555555', PN_3, [text('wamid.l', '919800000005', 'legacy')], [{ wa_id: '919800000005', profile: { name: 'L' } }])))
    expect(msgsOf('acc-C').map((m) => m.message_id)).toEqual(['wamid.l'])
  })

  it('ignores numbers no tenant owns', async () => {
    await POST(request(inbound(SHARED_WABA, '100000000000999', [text('wamid.n', '919800000006', 'x')], [{ wa_id: '919800000006', profile: { name: 'N' } }])))
    expect(h.db.tables.messages).toHaveLength(0)
  })
})

describe('delivery statuses', () => {
  function seedOutbound() {
    // Same Meta message id in two tenants (Meta ids are not unique
    // across numbers) — each must only see its own status.
    h.db.tables.conversations.push(
      { id: 'conv-a', account_id: 'acc-A', contact_id: 'ct-a' },
      { id: 'conv-b', account_id: 'acc-B', contact_id: 'ct-b' },
    )
    h.db.tables.messages.push(
      { id: 'm-a', conversation_id: 'conv-a', message_id: 'wamid.OUT', status: 'sent', sender_type: 'agent' },
      { id: 'm-b', conversation_id: 'conv-b', message_id: 'wamid.OUT', status: 'sent', sender_type: 'agent' },
    )
  }
  const status = (s: string, extra: Record<string, unknown> = {}) => ({
    id: 'wamid.OUT',
    status: s,
    timestamp: '1765500100',
    recipient_id: '919800000001',
    ...extra,
  })
  const row = (id: string) => h.db.tables.messages.find((m) => m.id === id)!

  it('updates only the tenant that owns the receiving number', async () => {
    seedOutbound()
    await POST(request(statusEvent(SHARED_WABA, PN_1, [status('delivered')])))
    expect(row('m-a').status).toBe('delivered')
    expect(row('m-b').status).toBe('sent')
    expect(h.events.map((e) => e.accountId)).toEqual(['acc-A'])
    expect(h.db.tables.whatsapp_config.find((c) => c.id === 'cfg-a')!.outbound_verified_at).toBeTruthy()
    expect(h.db.tables.whatsapp_config.find((c) => c.id === 'cfg-b')!.outbound_verified_at).toBeUndefined()
  })

  it('never regresses on out-of-order delivery (read before delivered)', async () => {
    seedOutbound()
    await POST(request(statusEvent(SHARED_WABA, PN_1, [status('read')])))
    await POST(request(statusEvent(SHARED_WABA, PN_1, [status('delivered')])))
    await POST(request(statusEvent(SHARED_WABA, PN_1, [status('sent')])))
    expect(row('m-a').status).toBe('read')
  })

  it('duplicate statuses are no-ops and notify subscribers once', async () => {
    seedOutbound()
    const body = statusEvent(SHARED_WABA, PN_1, [status('delivered')])
    await POST(request(body))
    await POST(request(body))
    expect(h.events.filter((e) => e.event === 'message.status_updated')).toHaveLength(1)
  })

  it('failed keeps redacted Meta error details; a late sent never overwrites failed', async () => {
    seedOutbound()
    await POST(
      request(
        statusEvent(SHARED_WABA, PN_2, [
          status('failed', {
            errors: [
              {
                code: 131026,
                title: 'Message undeliverable',
                message: 'Message undeliverable',
                error_data: { details: 'Receiver incapable. token EAAGm0PX4ZCpsBAKZB0ZDZD' },
              },
            ],
          }),
        ]),
      ),
    )
    await POST(request(statusEvent(SHARED_WABA, PN_2, [status('sent')])))
    expect(row('m-b').status).toBe('failed')
    expect(row('m-b').status_error).toMatchObject({ code: 131026, title: 'Message undeliverable' })
    expect(JSON.stringify(row('m-b').status_error)).not.toContain('EAAGm0PX4ZCpsBAKZB0ZDZD')
    expect(row('m-a').status).toBe('sent')
  })

  it('failed after delivered is ignored', async () => {
    seedOutbound()
    await POST(request(statusEvent(SHARED_WABA, PN_1, [status('delivered')])))
    await POST(request(statusEvent(SHARED_WABA, PN_1, [status('failed', { errors: [{ code: 131000 }] })])))
    expect(row('m-a').status).toBe('delivered')
  })

  it('handles statuses without recipient_id (BSUID recipients)', async () => {
    seedOutbound()
    await POST(request(statusEvent(SHARED_WABA, PN_1, [{ id: 'wamid.OUT', status: 'delivered', timestamp: '1765500100', recipient_user_id: 'IN.99' }])))
    expect(row('m-a').status).toBe('delivered')
  })
})
