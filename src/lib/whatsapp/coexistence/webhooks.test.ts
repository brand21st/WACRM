import { beforeEach, describe, expect, it, vi } from 'vitest'

const resolveConversationByPhone = vi.fn()
const findExistingContact = vi.fn()
const resolveAuditUserId = vi.fn()
const cancelConversationFollowUp = vi.fn()
const enqueueWhatsAppHistoryImport = vi.fn()

vi.mock('@/lib/whatsapp/resolve-conversation', () => ({
  resolveConversationByPhone: (...a: unknown[]) => resolveConversationByPhone(...a),
}))
vi.mock('@/lib/contacts/dedupe', () => ({
  findExistingContact: (...a: unknown[]) => findExistingContact(...a),
  isUniqueViolation: (e: { code?: string } | null) => e?.code === '23505',
}))
vi.mock('@/lib/api/v1/contacts', () => ({
  resolveAuditUserId: (...a: unknown[]) => resolveAuditUserId(...a),
}))
vi.mock('@/lib/ai/follow-up', () => ({
  cancelConversationFollowUp: (...a: unknown[]) => cancelConversationFollowUp(...a),
}))
vi.mock('@/lib/queue/enqueue', () => ({
  enqueueWhatsAppHistoryImport: (...a: unknown[]) => enqueueWhatsAppHistoryImport(...a),
}))

import {
  handleCoexistenceWebhookChange,
  isCoexistenceWebhookField,
} from './webhooks'
import { createFakeDb, hasOp, opArgs, type FakeOp } from './test-db'

const CONFIG = { account_id: 'acct-1', phone_number_id: 'pn-1' }
const METADATA = { phone_number_id: 'pn-1', display_phone_number: '15550783881' }

function baseResolver(extra?: (table: string, ops: FakeOp[]) => unknown) {
  return (table: string, ops: FakeOp[]) => {
    const custom = extra?.(table, ops)
    if (custom) return custom as { data?: unknown }
    if (table === 'whatsapp_config' && ops[0]?.method === 'select') {
      return { data: [CONFIG] }
    }
    if (table === 'messages' && ops[0]?.method === 'upsert') {
      const rows = ops[0].args[0]
      const n = Array.isArray(rows) ? rows.length : 1
      return { data: Array.from({ length: n }, (_, i) => ({ id: `m-${i}` })) }
    }
    if (table === 'conversations' && ops[0]?.method === 'select') {
      return { data: { last_message_at: '2020-01-01T00:00:00Z' } }
    }
    return {}
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  resolveConversationByPhone.mockResolvedValue({
    conversationId: 'conv-1',
    contactId: 'contact-1',
    contactCreated: false,
  })
  resolveAuditUserId.mockResolvedValue('owner-1')
  cancelConversationFollowUp.mockResolvedValue(undefined)
})

describe('isCoexistenceWebhookField', () => {
  it('recognizes the four coexistence fields only', () => {
    for (const f of ['smb_message_echoes', 'smb_app_state_sync', 'history', 'account_update']) {
      expect(isCoexistenceWebhookField(f)).toBe(true)
    }
    expect(isCoexistenceWebhookField('messages')).toBe(false)
  })
})

describe('smb_message_echoes', () => {
  it('stores a phone-app message as an agent message and cancels AI follow-up', async () => {
    const { db, calls } = createFakeDb(baseResolver())
    await handleCoexistenceWebhookChange({
      db: db as never,
      field: 'smb_message_echoes',
      value: {
        metadata: METADATA,
        message_echoes: [
          {
            from: '15550783881',
            to: '16505551234',
            id: 'wamid.echo1',
            timestamp: '1700255121',
            type: 'text',
            text: { body: 'On my way' },
          },
        ],
      },
    })

    expect(resolveConversationByPhone).toHaveBeenCalledWith(db, 'acct-1', '16505551234')
    const upsert = calls.find((c) => c.table === 'messages' && hasOp(c, 'upsert'))!
    expect(opArgs(upsert, 'upsert')?.[0]).toMatchObject({
      conversation_id: 'conv-1',
      sender_type: 'agent',
      content_text: 'On my way',
      message_id: 'wamid.echo1',
      sent_via: 'business_app',
      status: 'sent',
    })
    const preview = calls.find((c) => c.table === 'conversations' && hasOp(c, 'update'))!
    expect(opArgs(preview, 'update')?.[0]).toMatchObject({
      last_message_text: 'On my way',
    })
    expect(cancelConversationFollowUp).toHaveBeenCalledWith(
      expect.objectContaining({ accountId: 'acct-1', conversationId: 'conv-1' }),
    )
  })

  it('ignores echoes for unknown numbers', async () => {
    const { db, calls } = createFakeDb(() => ({ data: [] }))
    await handleCoexistenceWebhookChange({
      db: db as never,
      field: 'smb_message_echoes',
      value: { metadata: METADATA, message_echoes: [{ id: 'x', to: '1650', type: 'text' }] },
    })
    expect(calls.filter((c) => c.table === 'messages')).toHaveLength(0)
  })
})

describe('smb_app_state_sync', () => {
  const value = (action: string, name = 'Pablo Morales') => ({
    metadata: METADATA,
    state_sync: [
      {
        type: 'contact',
        action,
        contact: { full_name: name, first_name: 'Pablo', phone_number: '16505551234' },
      },
    ],
  })

  it('creates a missing contact without opening a conversation', async () => {
    findExistingContact.mockResolvedValue(null)
    const { db, calls } = createFakeDb(baseResolver())
    await handleCoexistenceWebhookChange({
      db: db as never,
      field: 'smb_app_state_sync',
      value: value('add'),
    })
    const insert = calls.find((c) => c.table === 'contacts' && hasOp(c, 'insert'))!
    expect(opArgs(insert, 'insert')?.[0]).toMatchObject({
      account_id: 'acct-1',
      user_id: 'owner-1',
      phone: '16505551234',
      name: 'Pablo Morales',
    })
    expect(resolveConversationByPhone).not.toHaveBeenCalled()
  })

  it('fills a placeholder name but never overwrites a real one', async () => {
    findExistingContact.mockResolvedValueOnce({ id: 'c1', name: '16505551234' })
    const first = createFakeDb(baseResolver())
    await handleCoexistenceWebhookChange({
      db: first.db as never,
      field: 'smb_app_state_sync',
      value: value('add'),
    })
    expect(first.calls.some((c) => c.table === 'contacts' && hasOp(c, 'update'))).toBe(true)

    findExistingContact.mockResolvedValueOnce({ id: 'c1', name: 'VIP Pablo' })
    const second = createFakeDb(baseResolver())
    await handleCoexistenceWebhookChange({
      db: second.db as never,
      field: 'smb_app_state_sync',
      value: value('add'),
    })
    expect(second.calls.some((c) => c.table === 'contacts')).toBe(false)
  })

  it('does not delete CRM contacts on remove', async () => {
    const { db, calls } = createFakeDb(baseResolver())
    await handleCoexistenceWebhookChange({
      db: db as never,
      field: 'smb_app_state_sync',
      value: value('remove'),
    })
    expect(calls.some((c) => c.table === 'contacts')).toBe(false)
    expect(findExistingContact).not.toHaveBeenCalled()
  })
})

describe('history', () => {
  const historyValue = {
    metadata: METADATA,
    history: [
      {
        metadata: { phase: 0, chunk_order: 1, progress: 100 },
        threads: [
          {
            id: '16505551234',
            messages: [
              {
                from: '15550783881',
                id: 'wamid.h1',
                timestamp: '1739230955',
                type: 'text',
                text: { body: 'Here is the info' },
                history_context: { status: 'read' },
              },
              {
                from: '16505551234',
                id: 'wamid.h2',
                timestamp: '1739230970',
                type: 'text',
                text: { body: 'Thanks!' },
                history_context: { status: 'read' },
              },
            ],
          },
        ],
      },
    ],
  }

  it('marks the sync declined when the business did not share history', async () => {
    const { db, calls } = createFakeDb(baseResolver())
    await handleCoexistenceWebhookChange({
      db: db as never,
      field: 'history',
      value: {
        metadata: METADATA,
        history: [{ errors: [{ code: 2593109, title: 'declined' }] }],
      },
    })
    const update = calls.find((c) => c.table === 'whatsapp_config' && hasOp(c, 'update'))!
    expect(opArgs(update, 'update')?.[0]).toMatchObject({ history_sync_status: 'declined' })
    expect(calls.some((c) => c.table === 'whatsapp_history_chunks')).toBe(false)
    expect(enqueueWhatsAppHistoryImport).not.toHaveBeenCalled()
  })

  it('captures the chunk and queues it when a worker is available', async () => {
    enqueueWhatsAppHistoryImport.mockResolvedValue(true)
    const { db, calls } = createFakeDb(
      baseResolver((table, ops) =>
        table === 'whatsapp_history_chunks' && ops[0]?.method === 'insert'
          ? { data: { id: 'chunk-1' } }
          : null,
      ),
    )
    await handleCoexistenceWebhookChange({
      db: db as never,
      field: 'history',
      value: historyValue,
    })
    const insert = calls.find((c) => c.table === 'whatsapp_history_chunks' && hasOp(c, 'insert'))!
    expect(opArgs(insert, 'insert')?.[0]).toMatchObject({
      account_id: 'acct-1',
      phase: 0,
      chunk_order: 1,
      progress: 100,
    })
    expect(enqueueWhatsAppHistoryImport).toHaveBeenCalledWith({
      accountId: 'acct-1',
      chunkId: 'chunk-1',
    })
    expect(calls.some((c) => c.table === 'messages')).toBe(false)
  })

  it('imports inline without Redis, splitting sides and leaving the service window alone', async () => {
    enqueueWhatsAppHistoryImport.mockResolvedValue(false)
    const { db, calls } = createFakeDb(
      baseResolver((table, ops) => {
        if (table === 'whatsapp_history_chunks' && ops[0]?.method === 'insert') {
          return { data: { id: 'chunk-1' } }
        }
        if (
          table === 'whatsapp_history_chunks' &&
          ops[0]?.method === 'select' &&
          hasOp({ table, ops }, 'maybeSingle')
        ) {
          return {
            data: {
              id: 'chunk-1',
              account_id: 'acct-1',
              phone_number_id: 'pn-1',
              status: 'pending',
              attempts: 0,
              payload: historyValue,
            },
          }
        }
        if (table === 'whatsapp_history_chunks' && hasOp({ table, ops }, 'order')) {
          return { data: [{ progress: 100 }] }
        }
        if (table === 'whatsapp_history_chunks' && ops[0]?.method === 'select') {
          return { count: 0 }
        }
        return null
      }),
    )
    await handleCoexistenceWebhookChange({
      db: db as never,
      field: 'history',
      value: historyValue,
    })

    const upsert = calls.find((c) => c.table === 'messages' && hasOp(c, 'upsert'))!
    const rows = opArgs(upsert, 'upsert')?.[0] as Array<Record<string, unknown>>
    expect(rows.map((r) => [r.message_id, r.sender_type, r.sent_via, r.status])).toEqual([
      ['wamid.h1', 'agent', 'history_import', 'read'],
      ['wamid.h2', 'customer', 'history_import', 'read'],
    ])
    // History must not bump unread or the 24h window (no RPC, no
    // last_customer_message_at write).
    const convUpdates = calls
      .filter((c) => c.table === 'conversations' && hasOp(c, 'update'))
      .map((c) => opArgs(c, 'update')?.[0] as Record<string, unknown>)
    for (const patch of convUpdates) {
      expect(patch).not.toHaveProperty('last_customer_message_at')
      expect(patch).not.toHaveProperty('unread_count')
    }
    const configPatches = calls
      .filter((c) => c.table === 'whatsapp_config' && hasOp(c, 'update'))
      .map((c) => opArgs(c, 'update')?.[0] as Record<string, unknown>)
    expect(configPatches.some((p) => p.history_sync_status === 'complete')).toBe(true)
  })
})

describe('account_update', () => {
  it('marks the number disconnected on PARTNER_REMOVED', async () => {
    const { db, calls } = createFakeDb(() => ({}))
    await handleCoexistenceWebhookChange({
      db: db as never,
      field: 'account_update',
      entryId: 'partner-biz',
      value: {
        event: 'PARTNER_REMOVED',
        waba_info: { waba_id: 'waba-1' },
        disconnection_info: { reason: 'PRIMARY_INACTIVITY', initiated_by: 'SYSTEM' },
      },
    })
    const update = calls[0]
    expect(opArgs(update, 'update')?.[0]).toMatchObject({
      status: 'disconnected',
      disconnection_reason: 'PRIMARY_INACTIVITY',
    })
    expect(opArgs(update, 'eq')).toEqual(['waba_id', 'waba-1'])
  })

  it('uses the entry id for ACCOUNT_OFFBOARDED and reconnects on ACCOUNT_RECONNECTED', async () => {
    const off = createFakeDb(() => ({}))
    await handleCoexistenceWebhookChange({
      db: off.db as never,
      field: 'account_update',
      entryId: 'waba-2',
      value: { event: 'ACCOUNT_OFFBOARDED' },
    })
    expect(opArgs(off.calls[0], 'eq')).toEqual(['waba_id', 'waba-2'])

    const on = createFakeDb(() => ({}))
    await handleCoexistenceWebhookChange({
      db: on.db as never,
      field: 'account_update',
      entryId: 'waba-2',
      value: { event: 'ACCOUNT_RECONNECTED' },
    })
    expect(opArgs(on.calls[0], 'update')?.[0]).toMatchObject({
      status: 'connected',
      partner_removed_at: null,
    })
  })

  it('ignores unrelated account_update events', async () => {
    const { db, calls } = createFakeDb(() => ({}))
    await handleCoexistenceWebhookChange({
      db: db as never,
      field: 'account_update',
      entryId: 'waba-3',
      value: { event: 'VERIFIED_ACCOUNT' },
    })
    expect(calls).toHaveLength(0)
  })
})
