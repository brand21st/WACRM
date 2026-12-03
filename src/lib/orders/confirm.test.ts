import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'

import { FakeDb } from './__fixtures__/fake-db'
import { emptyOrderAddress, type OrderAddress } from './address'
import {
  handleOrderAddressReply,
  recordAddressVersion,
  requestAddressConfirmation,
  type OrderMessenger,
} from './confirm'
import { confirmReplyId, editReplyId, parseOrderAddressReply } from './confirm-message'
import { drainDueAddressReminders, handleReminderOptOut } from './reminders'
import { defaultOrderAutomationSettings, type OrderAutomationSettings } from './settings'

const ACCOUNT = 'acct-1'
const NOW = new Date('2026-12-03T10:00:00Z')

const ADDRESS: OrderAddress = {
  ...emptyOrderAddress(),
  receiver_name: 'Anu Joseph',
  mobile: '9847012345',
  house: 'Rose Villa, House 12',
  street: 'MG Road',
  city: 'Ernakulam',
  state: 'Kerala',
  pincode: '682011',
}

function settings(patch: Partial<OrderAutomationSettings> = {}): OrderAutomationSettings {
  const s = defaultOrderAutomationSettings()
  s.toggles.address_confirmation = true
  s.toggles.pending_confirmation_reminders = true
  return { ...s, ...patch }
}

function messenger() {
  let n = 0
  const sent = () => ({ messageId: `m-${++n}`, whatsappMessageId: `wamid-${n}` })
  return {
    sendInteractive: vi.fn<OrderMessenger['sendInteractive']>(async () => sent()),
    sendText: vi.fn<OrderMessenger['sendText']>(async () => sent()),
    sendTemplate: vi.fn<OrderMessenger['sendTemplate']>(async () => sent()),
  }
}

function setup(opts: { windowOpen?: boolean; fulfillment?: string; account?: string } = {}) {
  const db = new FakeDb()
  db.seed('whatsapp_commerce_orders', [
    {
      id: 'order-1',
      account_id: opts.account ?? ACCOUNT,
      contact_id: 'contact-1',
      conversation_id: 'conv-1',
      reference_id: 'VC-1001',
      source: 'ai_detected',
      confirmation_status: 'confirmed',
      address_status: 'missing',
      payment_mode: 'cod',
      payment_status: 'cod',
      postbus_sync_status: 'not_synced',
      fulfillment_status: opts.fulfillment ?? 'not_ready',
      current_address_id: null,
      customer_language: null,
      hold_reason: null,
    },
  ])
  db.seed('conversations', [
    {
      id: 'conv-1',
      account_id: opts.account ?? ACCOUNT,
      customer_service_expires_at:
        opts.windowOpen === false ? '2026-12-02T00:00:00Z' : '2026-12-03T20:00:00Z',
    },
  ])
  db.seed('contact_ai_memory', [
    { account_id: opts.account ?? ACCOUNT, contact_id: 'contact-1', facts: { language_code: 'ml' } },
  ])
  db.seed('message_templates', [
    { account_id: ACCOUNT, name: 'address_confirm', language: 'ml', status: 'APPROVED' },
  ])
  return { db, client: db as unknown as SupabaseClient }
}

async function readyToConfirm(client: SupabaseClient, s = settings()) {
  const rec = await recordAddressVersion(client, {
    accountId: ACCOUNT,
    orderId: 'order-1',
    address: ADDRESS,
    source: 'conversation',
    actorType: 'ai',
    settings: s,
    pinLookup: null,
  })
  expect(rec).toMatchObject({ ok: true, outcome: 'valid', version: 1 })
  return rec
}

function tokenFrom(m: ReturnType<typeof messenger>, call = 0): string {
  const payload = m.sendInteractive.mock.calls[call][1]
  return parseOrderAddressReply(payload.buttons[0].id)!.token
}

function reply(client: SupabaseClient, m: OrderMessenger, replyId: string, extra: Partial<{ conversationId: string; contactId: string; accountId: string }> = {}) {
  return handleOrderAddressReply(client, m, {
    accountId: extra.accountId ?? ACCOUNT,
    conversationId: extra.conversationId ?? 'conv-1',
    contactId: extra.contactId ?? 'contact-1',
    replyId,
    inboundWamid: 'wamid-in',
    loadSettings: async () => settings(),
    now: NOW,
  })
}

const order = (db: FakeDb) => db.table('whatsapp_commerce_orders')[0]
const addresses = (db: FakeDb) => db.table('commerce_order_addresses')
const events = (db: FakeDb) => db.table('commerce_order_events').map((e) => e.event_type)

beforeEach(() => vi.clearAllMocks())

describe('recordAddressVersion', () => {
  it('marks an incomplete address as still collecting', async () => {
    const { db, client } = setup()
    const res = await recordAddressVersion(client, {
      accountId: ACCOUNT,
      orderId: 'order-1',
      address: { ...emptyOrderAddress(), receiver_name: 'Anu', city: 'Kochi' },
      source: 'conversation',
      actorType: 'ai',
      settings: settings(),
      pinLookup: null,
    })
    expect(res).toMatchObject({ ok: true, outcome: 'invalid' })
    expect(order(db).address_status).toBe('collecting')
    // No PII in the audit log.
    expect(JSON.stringify(db.table('commerce_order_events'))).not.toContain('Kochi')
  })

  it('requires validation for an invalid PIN only when PIN validation is on', async () => {
    const { db, client } = setup()
    const s = settings()
    s.toggles.pin_code_validation = true
    await recordAddressVersion(client, {
      accountId: ACCOUNT, orderId: 'order-1', address: ADDRESS, source: 'conversation', actorType: 'ai', settings: s, pinLookup: null,
    })
    expect(order(db).address_status).toBe('validation_required')
  })

  it('supersedes older versions and holds a ready-to-ship order', async () => {
    const { db, client } = setup({ fulfillment: 'ready_to_ship' })
    await readyToConfirm(client)
    const second = await recordAddressVersion(client, {
      accountId: ACCOUNT, orderId: 'order-1', address: { ...ADDRESS, street: 'Broadway' }, source: 'conversation', actorType: 'customer', settings: settings(), pinLookup: null,
    })
    expect(second).toMatchObject({ ok: true, version: 2 })
    expect(addresses(db).map((a) => a.status)).toEqual(['superseded', 'valid'])
    expect(order(db)).toMatchObject({ fulfillment_status: 'on_hold', hold_reason: 'address_changed' })
  })

  it('refuses edits once booking has started', async () => {
    const { client } = setup({ fulfillment: 'booked' })
    const res = await recordAddressVersion(client, {
      accountId: ACCOUNT, orderId: 'order-1', address: ADDRESS, source: 'merchant', actorType: 'merchant', settings: settings(), pinLookup: null,
    })
    expect(res).toEqual({ ok: false, reason: 'address_locked' })
  })

  it('never touches legacy Meta-cart orders', async () => {
    const { db, client } = setup()
    order(db).confirmation_status = null
    const res = await recordAddressVersion(client, {
      accountId: ACCOUNT, orderId: 'order-1', address: ADDRESS, source: 'conversation', actorType: 'ai', settings: settings(), pinLookup: null,
    })
    expect(res).toEqual({ ok: false, reason: 'order_not_found' })
  })
})

describe('requestAddressConfirmation', () => {
  it('sends an interactive message in the customer language inside the window', async () => {
    const { db, client } = setup()
    await readyToConfirm(client)
    const m = messenger()
    const res = await requestAddressConfirmation(client, m, {
      accountId: ACCOUNT, orderId: 'order-1', settings: settings(), actorType: 'system', now: NOW,
    })
    expect(res).toMatchObject({ ok: true, channel: 'interactive' })
    const payload = m.sendInteractive.mock.calls[0][1]
    expect(payload.body).toContain('VC-1001')
    expect(payload.body).toContain('682011')
    expect(payload.buttons.map((b) => b.title)).toEqual(['✅ സ്ഥിരീകരിക്കുക', '✏️ തിരുത്തുക'])
    expect(order(db)).toMatchObject({ address_status: 'awaiting_confirmation', customer_language: 'ml' })
    expect(db.table('commerce_order_reminders')).toHaveLength(3)
  })

  it('holds the order outside the window when no template is mapped', async () => {
    const { db, client } = setup({ windowOpen: false })
    await readyToConfirm(client)
    const m = messenger()
    const res = await requestAddressConfirmation(client, m, {
      accountId: ACCOUNT, orderId: 'order-1', settings: settings(), actorType: 'system', now: NOW,
    })
    expect(res).toEqual({ ok: false, reason: 'template_required' })
    expect(order(db).hold_reason).toBe('confirmation_template_missing')
    expect(m.sendInteractive).not.toHaveBeenCalled()
  })

  it('uses the approved template with per-send button payloads outside the window', async () => {
    const { client } = setup({ windowOpen: false })
    await readyToConfirm(client)
    const m = messenger()
    const res = await requestAddressConfirmation(client, m, {
      accountId: ACCOUNT, orderId: 'order-1', settings: settings({ confirmation_template_name: 'address_confirm' }), actorType: 'system', now: NOW,
    })
    expect(res).toMatchObject({ ok: true, channel: 'template' })
    const [, name, lang, params] = m.sendTemplate.mock.calls[0]
    expect(name).toBe('address_confirm')
    expect(lang).toBe('ml')
    expect(parseOrderAddressReply(params.buttonParams[0])?.action).toBe('confirm')
    expect(parseOrderAddressReply(params.buttonParams[1])?.action).toBe('edit')
  })

  it('refuses when the address is not valid yet', async () => {
    const { client } = setup()
    const res = await requestAddressConfirmation(client, messenger(), {
      accountId: ACCOUNT, orderId: 'order-1', settings: settings(), actorType: 'system', now: NOW,
    })
    expect(res).toEqual({ ok: false, reason: 'address_not_ready' })
  })
})

describe('handleOrderAddressReply', () => {
  async function sentConfirmation() {
    const ctx = setup()
    await readyToConfirm(ctx.client)
    const m = messenger()
    await requestAddressConfirmation(ctx.client, m, {
      accountId: ACCOUNT, orderId: 'order-1', settings: settings(), actorType: 'system', now: NOW,
    })
    return { ...ctx, m, token: tokenFrom(m) }
  }

  it('ignores ids that are not order-address buttons', async () => {
    const { client } = setup()
    expect(await reply(client, messenger(), 'wac_addr_ok:abc')).toBeNull()
  })

  it('confirms the exact version, saves the address book and stops reminders', async () => {
    const { db, client, m, token } = await sentConfirmation()
    expect(await reply(client, m, confirmReplyId(token))).toBe('confirmed')
    expect(addresses(db)[0]).toMatchObject({ status: 'confirmed', confirmed_wamid: 'wamid-in' })
    expect(order(db).address_status).toBe('confirmed')
    expect(db.table('contact_saved_addresses')).toHaveLength(1)
    expect(db.table('commerce_order_reminders').every((r) => r.cancel_reason === 'confirmed')).toBe(true)
    expect(events(db)).toContain('address_confirmed')
  })

  it('treats a second tap as a duplicate without re-sending', async () => {
    const { client, m, token } = await sentConfirmation()
    await reply(client, m, confirmReplyId(token))
    const textsBefore = m.sendText.mock.calls.length
    expect(await reply(client, m, confirmReplyId(token))).toBe('duplicate')
    expect(m.sendText.mock.calls.length).toBe(textsBefore)
  })

  it('an old confirmation can never approve a newer address', async () => {
    const { db, client, m, token } = await sentConfirmation()
    await recordAddressVersion(client, {
      accountId: ACCOUNT, orderId: 'order-1', address: { ...ADDRESS, street: 'Broadway' }, source: 'conversation', actorType: 'customer', settings: settings(), pinLookup: null,
    })
    expect(await reply(client, m, confirmReplyId(token))).toBe('stale')
    expect(addresses(db).map((a) => a.status)).toEqual(['superseded', 'valid'])
    expect(order(db).address_status).toBe('valid')
  })

  it('a resend invalidates the previous buttons', async () => {
    const { client, m, token } = await sentConfirmation()
    await requestAddressConfirmation(client, m, {
      accountId: ACCOUNT, orderId: 'order-1', settings: settings(), actorType: 'merchant', now: NOW,
    })
    expect(await reply(client, m, confirmReplyId(token))).toBe('stale')
    expect(await reply(client, m, confirmReplyId(tokenFrom(m, 1)))).toBe('confirmed')
  })

  it('edit holds the shipment, invalidates the buttons and asks what to change', async () => {
    const { db, client, m, token } = await sentConfirmation()
    order(db).fulfillment_status = 'ready_to_ship'
    expect(await reply(client, m, editReplyId(token))).toBe('edit_requested')
    expect(order(db)).toMatchObject({ address_status: 'collecting', fulfillment_status: 'on_hold', hold_reason: 'address_edit_requested' })
    expect(addresses(db)[0].status).toBe('superseded')
    expect(await reply(client, m, confirmReplyId(token))).toBe('stale')
  })

  it('edit is refused after booking', async () => {
    const { db, client, m, token } = await sentConfirmation()
    order(db).fulfillment_status = 'booked'
    expect(await reply(client, m, editReplyId(token))).toBe('locked')
    expect(addresses(db)[0].status).toBe('awaiting_confirmation')
  })

  it('a token from another workspace never resolves', async () => {
    const { db, client, m, token } = await sentConfirmation()
    expect(await reply(client, m, confirmReplyId(token), { accountId: 'acct-2' })).toBe('stale')
    expect(addresses(db)[0].status).toBe('awaiting_confirmation')
  })

  it('ignores a token tapped from a different customer conversation', async () => {
    const { db, client, m, token } = await sentConfirmation()
    expect(
      await reply(client, m, confirmReplyId(token), { conversationId: 'conv-9', contactId: 'contact-9' }),
    ).toBe('ignored')
    expect(addresses(db)[0].status).toBe('awaiting_confirmation')
  })
})

describe('reminders', () => {
  async function pending() {
    const ctx = setup()
    await readyToConfirm(ctx.client)
    const m = messenger()
    await requestAddressConfirmation(ctx.client, m, {
      accountId: ACCOUNT, orderId: 'order-1', settings: settings(), actorType: 'system', now: NOW,
    })
    ctx.db.seed('postbus_integrations', [{ account_id: ACCOUNT, order_automation: settings() }])
    return { ...ctx, m }
  }

  it('schedules 30 min / 6 h / 24 h by default and sends only what is due, once', async () => {
    const { db, client, m } = await pending()
    const dues = db.table('commerce_order_reminders').map((r) => r.due_at)
    expect(dues).toEqual([
      '2026-12-03T10:30:00.000Z',
      '2026-12-03T16:00:00.000Z',
      '2026-12-04T10:00:00.000Z',
    ])
    const at = new Date('2026-12-03T10:31:00Z')
    const first = await drainDueAddressReminders(client, () => m, { now: at })
    expect(first).toMatchObject({ due: 1, sent: 1 })
    const again = await drainDueAddressReminders(client, () => m, { now: at })
    expect(again.sent).toBe(0)
    // The reminder re-sends the SAME token — still confirms.
    const token = tokenFrom(m, 1)
    expect(token).toBe(tokenFrom(m, 0))
  })

  it('cancels instead of sending once the customer has confirmed', async () => {
    const { db, client, m } = await pending()
    await reply(client, m, confirmReplyId(tokenFrom(m)))
    const res = await drainDueAddressReminders(client, () => m, { now: new Date('2026-12-05T00:00:00Z') })
    expect(res.sent).toBe(0)
    expect(db.table('commerce_order_reminders').every((r) => r.cancelled_at)).toBe(true)
  })

  it('cancels when the reminders switch is turned off', async () => {
    const { db, client, m } = await pending()
    db.table('postbus_integrations')[0].order_automation = defaultOrderAutomationSettings()
    const res = await drainDueAddressReminders(client, () => m, { now: new Date('2026-12-03T10:31:00Z') })
    expect(res).toMatchObject({ sent: 0, cancelled: 1 })
  })

  it('STOP cancels every pending reminder', async () => {
    const { db, client } = await pending()
    expect(await handleReminderOptOut(client, { accountId: ACCOUNT, contactId: 'contact-1', text: 'STOP' })).toBe(true)
    expect(db.table('commerce_order_reminders').every((r) => r.cancel_reason === 'opt_out')).toBe(true)
    expect(await handleReminderOptOut(client, { accountId: ACCOUNT, contactId: 'contact-1', text: 'stop by tomorrow?' })).toBe(false)
  })
})
