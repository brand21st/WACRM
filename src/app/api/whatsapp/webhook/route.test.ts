import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// Shared, hoisted state the module mocks close over. Reset per test.
const h = vi.hoisted(() => ({
  runAutomationsForTrigger: vi.fn(),
  dispatchInboundToFlows: vi.fn(),
  dispatchInboundToAiReply: vi.fn(),
  enqueueVoiceInboundJob: vi.fn(),
  enqueueAiChatReply: vi.fn(),
  enqueueAiConversationAnalyze: vi.fn(),
  enqueueAiVoiceInbound: vi.fn(),
  markConversationLearningPending: vi.fn(),
  describeInboundImage: vi.fn(),
  transcribeInboundVoiceNote: vi.fn(),
  dispatchWebhookEvent: vi.fn(),
  loadAiConfig: vi.fn(),
  state: {
    // Result the message upsert's .select() resolves to. A genuine insert
    // returns the row; a replayed delivery conflicts and returns [].
    messageUpsertResult: [{ id: 'msg-1' }] as { id: string }[],
    priorCustomerMsgCount: 0,
    /** Row `lookupInternalIdByMetaId` resolves for a `context.id`. */
    replyContextParent: null as { id: string } | null,
    conversation: { id: 'conv-1', unread_count: 0, account_id: 'acc-1' },
    upsertCalls: [] as { row: Record<string, unknown>; options: unknown }[],
    rpcCalls: [] as { name: string; args: Record<string, unknown> }[],
    afterCallbacks: [] as (() => Promise<void> | void)[],
    automationStarted: 0,
    automationCompleted: 0,
    /** whatsapp_config.mirror_inbound_media for the matched row (#466). */
    mirrorInboundMedia: true as boolean | undefined,
    /** Objects the inbound-media mirror pushed into chat-media. */
    storageUploads: [] as {
      bucket: string
      path: string
      options: { contentType?: string }
    }[],
    /** Error the next storage upload resolves with, if any. */
    storageUploadError: null as { message: string } | null,
  },
}))

vi.mock('next/server', () => ({
  after: (cb: () => Promise<void> | void) => {
    h.state.afterCallbacks.push(cb)
  },
  NextResponse: {
    json: (body: unknown, init?: { status?: number }) => ({ body, init }),
  },
}))

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from(table: string) {
      switch (table) {
        case 'whatsapp_config':
          return {
            select: () => ({
              eq: () => {
                const rows = [
                  {
                    account_id: 'acc-1',
                    user_id: 'user-1',
                    access_token: 'enc',
                    phone_number_id: 'PNID-1',
                    mirror_inbound_media: h.state.mirrorInboundMedia,
                  },
                ]
                return {
                  then: (
                    resolve: (value: { data: typeof rows; error: null }) => unknown,
                  ) => Promise.resolve({ data: rows, error: null }).then(resolve),
                  single: () =>
                    Promise.resolve({ data: rows[0], error: null }),
                }
              },
              not: () => Promise.resolve({ data: [], error: null }),
            }),
            // recordWebhookSeen: update().eq() — best-effort receipt stamp.
            update: () => ({
              eq: () => Promise.resolve({ error: null }),
            }),
          }
        case 'meta_page_connections':
          return {
            select: () => ({
              not: () => Promise.resolve({ data: [], error: null }),
              eq: () => ({
                maybeSingle: () => Promise.resolve({ data: null, error: null }),
              }),
            }),
          }
        case 'contacts':
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  maybeSingle: () =>
                    Promise.resolve({
                      data: {
                        id: 'contact-1',
                        phone: '+15551234567',
                        channel: 'whatsapp',
                        channel_user_id: '15551234567',
                      },
                      error: null,
                    }),
                }),
              }),
            }),
          }
        case 'conversations':
          // findOrCreateConversation: select().eq().eq().order().limit()
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  order: () => ({
                    limit: () =>
                      Promise.resolve({
                        data: [h.state.conversation],
                        error: null,
                      }),
                  }),
                }),
              }),
            }),
            update: () => ({
              eq: () => Promise.resolve({ error: null }),
            }),
          }
        case 'broadcast_recipients':
          // flagBroadcastReplyIfAny: select().eq().eq().in().order().limit()
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  in: () => ({
                    order: () => ({
                      limit: () =>
                        Promise.resolve({ data: [], error: null }),
                    }),
                  }),
                }),
              }),
            }),
          }
        case 'accounts':
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: () =>
                  Promise.resolve({
                    data: { status: 'active', ai_enabled: true },
                    error: null,
                  }),
              }),
            }),
          }
        case 'postbus_notifications':
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: () => Promise.resolve({ data: null, error: null }),
              }),
            }),
            update: () => ({
              eq: () => Promise.resolve({ error: null }),
            }),
          }
        case 'messages':
          return {
            // Two different chains land here, told apart by the count
            // option: the prior-message count (head request) and the
            // reply-context parent lookup.
            select: (_columns: string, options?: { head?: boolean }) =>
              options?.head
                ? // priorCustomerMsgCount: select('id',{count,head}).eq().eq()
                  {
                    eq: () => ({
                      eq: () =>
                        Promise.resolve({
                          count: h.state.priorCustomerMsgCount,
                          error: null,
                        }),
                    }),
                  }
                : // lookupInternalIdByMetaId: select('id').eq().eq().maybeSingle()
                  {
                    eq: () => ({
                      eq: () => ({
                        maybeSingle: () =>
                          Promise.resolve({
                            data: h.state.replyContextParent,
                            error: null,
                          }),
                      }),
                    }),
                  },
            // Idempotent insert: upsert(...).select('id')
            upsert: (row: Record<string, unknown>, options: unknown) => {
              h.state.upsertCalls.push({ row, options })
              return {
                select: () =>
                  Promise.resolve({
                    data: h.state.messageUpsertResult,
                    error: null,
                  }),
              }
            },
            update: () => ({
              eq: () => Promise.resolve({ error: null }),
            }),
            insert: () => Promise.resolve({ error: null }),
          }
        default:
          throw new Error(`unexpected table: ${table}`)
      }
    },
    rpc: (name: string, args: Record<string, unknown>) => {
      h.state.rpcCalls.push({ name, args })
      return Promise.resolve({ data: null, error: null })
    },
    // Service-role Storage, used by the inbound-media mirror (#466).
    storage: {
      from(bucket: string) {
        return {
          upload: (
            path: string,
            _body: unknown,
            options: { contentType?: string },
          ) => {
            h.state.storageUploads.push({ bucket, path, options })
            return Promise.resolve({ error: h.state.storageUploadError })
          },
          getPublicUrl: (path: string) => ({
            data: { publicUrl: `https://cdn.test/${bucket}/${path}` },
          }),
        }
      },
    },
  }),
}))

vi.mock('@/lib/whatsapp/encryption', () => ({
  decrypt: () => 'plain-token',
  encrypt: (v: string) => v,
  isLegacyFormat: () => false,
}))
vi.mock('@/lib/whatsapp/meta-api', () => ({
  getMediaUrl: vi.fn(),
  downloadMedia: vi.fn(),
  sendTextMessage: vi.fn(async () => ({ messageId: 'wamid.ACK' })),
}))
vi.mock('@/lib/contacts/dedupe', () => ({
  findExistingContact: vi.fn(async () => ({
    id: 'contact-1',
    name: 'Ada',
    phone: '15551230000',
  })),
  isUniqueViolation: () => false,
}))
vi.mock('@/lib/whatsapp/webhook-signature', () => ({
  verifyMetaWebhookSignature: () => true,
}))
vi.mock('@/lib/whatsapp/template-webhook', () => ({
  isTemplateWebhookField: () => false,
  handleTemplateWebhookChange: vi.fn(),
}))
vi.mock('@/lib/whatsapp/call-webhook', () => ({
  handleCallsWebhook: vi.fn(async () => undefined),
}))
vi.mock('@/lib/automations/engine', () => ({
  runAutomationsForTrigger: h.runAutomationsForTrigger,
}))
vi.mock('@/lib/flows/engine', () => ({
  dispatchInboundToFlows: h.dispatchInboundToFlows,
}))
vi.mock('@/lib/ai/auto-reply', () => ({
  dispatchInboundToAiReply: h.dispatchInboundToAiReply,
}))
vi.mock('@/lib/ai/voice-inbound-jobs', () => ({
  enqueueVoiceInboundJob: h.enqueueVoiceInboundJob,
}))
vi.mock('@/lib/queue/enqueue', () => ({
  enqueueAiChatReply: h.enqueueAiChatReply,
  enqueueAiConversationAnalyze: h.enqueueAiConversationAnalyze,
  enqueueAiVoiceInbound: h.enqueueAiVoiceInbound,
}))
vi.mock('@/lib/ai/intelligence/trigger-learning', () => ({
  markConversationLearningPending: h.markConversationLearningPending,
}))
vi.mock('@/lib/ai/transcribe-inbound', () => ({
  transcribeInboundVoiceNote: h.transcribeInboundVoiceNote,
}))
vi.mock('@/lib/ai/follow-up', () => ({
  cancelConversationFollowUp: vi.fn(async () => undefined),
}))
vi.mock('@/lib/ai/config', () => ({
  loadAiConfig: h.loadAiConfig,
}))
vi.mock('@/lib/ai/describe-inbound-image', () => ({
  describeInboundImage: h.describeInboundImage,
}))
vi.mock('@/lib/shopify/config', () => ({
  loadShopifyConfig: vi.fn(async () => null),
}))
vi.mock('@/lib/webhooks/deliver', () => ({
  dispatchWebhookEvent: h.dispatchWebhookEvent,
}))
vi.mock('@/lib/notifications/expo-push', () => ({
  notifyAccountDevicesOfIncomingMessage: vi.fn(async () => undefined),
}))

import { GET, POST } from './route'
import { cancelConversationFollowUp } from '@/lib/ai/follow-up'
import { getMediaUrl, downloadMedia } from '@/lib/whatsapp/meta-api'

const mockGetMediaUrl = vi.mocked(getMediaUrl)
const mockDownloadMedia = vi.mocked(downloadMedia)

const TEXT_MESSAGE = {
  id: 'wamid.TEST1',
  from: '15551230000',
  timestamp: '1700000000',
  type: 'text',
  text: { body: 'hello' },
}

function inboundRequest(message: Record<string, unknown> = TEXT_MESSAGE) {
  const body = {
    entry: [
      {
        changes: [
          {
            field: 'messages',
            value: {
              metadata: { phone_number_id: 'pn-1' },
              contacts: [{ wa_id: '15551230000', profile: { name: 'Ada' } }],
              messages: [message],
            },
          },
        ],
      },
    ],
  }
  return {
    text: async () => JSON.stringify(body),
    headers: { get: () => 'sha256=stub' },
  } as unknown as Request
}

async function runWebhook(message?: Record<string, unknown>) {
  const res = await POST(inboundRequest(message))
  // Drain the after() callback exactly as the runtime would.
  for (const cb of h.state.afterCallbacks) await cb()
  // The analyze enqueue is a fail-open async IIFE after persist.
  await Promise.resolve()
  await Promise.resolve()
  return res
}

beforeEach(() => {
  vi.clearAllMocks()
  h.state.messageUpsertResult = [{ id: 'msg-1' }]
  h.state.priorCustomerMsgCount = 0
  h.state.replyContextParent = null
  h.state.conversation = { id: 'conv-1', unread_count: 0, account_id: 'acc-1' }
  h.state.upsertCalls = []
  h.state.rpcCalls = []
  h.state.afterCallbacks = []
  h.state.automationStarted = 0
  h.state.automationCompleted = 0
  h.state.mirrorInboundMedia = true
  h.state.storageUploads = []
  h.state.storageUploadError = null
  mockGetMediaUrl.mockResolvedValue({
    url: 'https://lookaside.fbsbx.com/whatsapp/abc',
    mimeType: 'image/jpeg',
    fileSize: 2048,
  })
  mockDownloadMedia.mockResolvedValue({
    buffer: Buffer.alloc(2048),
    contentType: 'image/jpeg',
  })
  h.dispatchInboundToFlows.mockResolvedValue({ consumed: false })
  h.dispatchInboundToAiReply.mockResolvedValue(undefined)
  h.enqueueVoiceInboundJob.mockResolvedValue(true)
  h.enqueueAiChatReply.mockResolvedValue(true)
  h.enqueueAiConversationAnalyze.mockResolvedValue(true)
  h.enqueueAiVoiceInbound.mockResolvedValue(true)
  h.markConversationLearningPending.mockResolvedValue(true)
  h.describeInboundImage.mockResolvedValue(null)
  h.transcribeInboundVoiceNote.mockResolvedValue(null)
  h.dispatchWebhookEvent.mockResolvedValue(undefined)
  h.loadAiConfig.mockResolvedValue(null)
  h.runAutomationsForTrigger.mockImplementation(() => {
    h.state.automationStarted++
    return new Promise<void>((resolve) => {
      setTimeout(() => {
        h.state.automationCompleted++
        resolve()
      }, 0)
    })
  })
})

describe('webhook GET: Meta handshake', () => {
  const originalToken = process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN

  afterEach(() => {
    if (originalToken === undefined) {
      delete process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN
    } else {
      process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN = originalToken
    }
  })

  it('returns the challenge when the env verify token matches', async () => {
    process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN = '123456'
    const res = await GET(
      new Request(
        'https://vachat.in/api/whatsapp/webhook?hub.mode=subscribe&hub.challenge=meta-challenge&hub.verify_token=123456',
      ),
    )
    expect(res).toBeInstanceOf(Response)
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('meta-challenge')
  })

  it('rejects a request missing the subscribe parameters', async () => {
    process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN = '123456'
    const res = await GET(new Request('https://vachat.in/api/whatsapp/webhook'))
    expect(res).toEqual({
      body: { error: 'Missing verification parameters' },
      init: { status: 400 },
    })
  })
})

describe('inbound webhook: idempotent insert (#367)', () => {
  it('a genuine first delivery persists once and fans out downstream', async () => {
    await runWebhook()

    // Inserted via upsert with the (conversation_id, message_id) conflict
    // target — not a bare insert.
    expect(h.state.upsertCalls).toHaveLength(1)
    expect(h.state.upsertCalls[0].options).toMatchObject({
      onConflict: 'conversation_id,message_id',
      ignoreDuplicates: true,
    })
    // Downstream side effects ran exactly once.
    expect(h.state.rpcCalls).toHaveLength(1)
    expect(h.dispatchInboundToFlows).toHaveBeenCalledTimes(1)
    expect(h.dispatchWebhookEvent).toHaveBeenCalledTimes(1)
    expect(cancelConversationFollowUp).toHaveBeenCalledWith(
      expect.objectContaining({
        accountId: 'acc-1',
        conversationId: 'conv-1',
      }),
    )
    expect(h.enqueueAiConversationAnalyze).toHaveBeenCalledWith(
      expect.objectContaining({
        accountId: 'acc-1',
        conversationId: 'conv-1',
        trigger: { type: 'message', messageId: 'msg-1' },
      }),
    )
    expect(h.markConversationLearningPending).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        accountId: 'acc-1',
        conversationId: 'conv-1',
        trigger: { type: 'message', messageId: 'msg-1' },
      }),
    )
  })

  it('a replayed delivery is a no-op: no unread bump, no fan-out', async () => {
    // Upsert hits the unique index and returns no row.
    h.state.messageUpsertResult = []

    await runWebhook()

    expect(h.state.upsertCalls).toHaveLength(1)
    // None of the downstream side effects fire on a replay.
    expect(h.state.rpcCalls).toHaveLength(0)
    expect(cancelConversationFollowUp).not.toHaveBeenCalled()
    expect(h.dispatchInboundToFlows).not.toHaveBeenCalled()
    expect(h.runAutomationsForTrigger).not.toHaveBeenCalled()
    expect(h.dispatchInboundToAiReply).not.toHaveBeenCalled()
    expect(h.enqueueAiChatReply).not.toHaveBeenCalled()
    expect(h.enqueueAiConversationAnalyze).not.toHaveBeenCalled()
    expect(h.markConversationLearningPending).not.toHaveBeenCalled()
    expect(h.dispatchWebhookEvent).not.toHaveBeenCalled()
  })
})

describe('inbound webhook: first-inbound AI flag', () => {
  const aiOn = {
    autoReplyEnabled: true,
    fullAgentEnabled: false,
  }

  it('passes isFirstInbound true on the first customer message', async () => {
    h.loadAiConfig.mockResolvedValue(aiOn)
    h.state.priorCustomerMsgCount = 0
    await runWebhook()
    expect(h.enqueueAiChatReply).toHaveBeenCalledWith(
      expect.objectContaining({ isFirstInbound: true }),
    )
    expect(h.dispatchInboundToAiReply).not.toHaveBeenCalled()
  })

  it('passes isFirstInbound false after the first customer message', async () => {
    h.loadAiConfig.mockResolvedValue(aiOn)
    h.state.priorCustomerMsgCount = 1
    await runWebhook()
    expect(h.enqueueAiChatReply).toHaveBeenCalledWith(
      expect.objectContaining({ isFirstInbound: false }),
    )
    expect(h.dispatchInboundToAiReply).not.toHaveBeenCalled()
  })

  it('falls back to inline auto-reply when Redis enqueue fails', async () => {
    h.loadAiConfig.mockResolvedValue(aiOn)
    h.enqueueAiChatReply.mockResolvedValueOnce(false)
    await runWebhook()
    expect(h.dispatchInboundToAiReply).toHaveBeenCalledWith(
      expect.objectContaining({ isFirstInbound: true, inboundContentType: 'text' }),
    )
  })

  it('runs the fully automated agent inline so a missing worker cannot drop the turn', async () => {
    h.loadAiConfig.mockResolvedValue({
      autoReplyEnabled: true,
      fullAgentEnabled: true,
    })
    await runWebhook()
    expect(h.enqueueAiChatReply).not.toHaveBeenCalled()
    expect(h.dispatchInboundToAiReply).toHaveBeenCalledWith(
      expect.objectContaining({ inboundContentType: 'text' }),
    )
  })
})

describe('inbound webhook: atomic unread bump (#369)', () => {
  it('increments unread through the DB-side RPC, not a read-modify-write', async () => {
    await runWebhook()

    expect(h.state.rpcCalls).toHaveLength(1)
    expect(h.state.rpcCalls[0]).toMatchObject({
      name: 'bump_conversation_on_inbound',
      args: { p_conversation_id: 'conv-1' },
    })
  })
})

describe('inbound webhook: swipe-reply context.id', () => {
  it('stores reply_to_message_id when the quoted parent is in messages', async () => {
    h.state.replyContextParent = { id: 'parent-uuid' }
    await runWebhook({
      ...TEXT_MESSAGE,
      id: 'wamid.REPLY1',
      text: { body: 'what size?' },
      context: { id: 'wamid.PARENT1' },
    })

    expect(h.state.upsertCalls).toHaveLength(1)
    expect(h.state.upsertCalls[0].row).toMatchObject({
      message_id: 'wamid.REPLY1',
      content_text: 'what size?',
      reply_to_message_id: 'parent-uuid',
    })
  })

  it('stores null reply_to_message_id when the parent wamid is missing from the DB', async () => {
    h.state.replyContextParent = null
    await runWebhook({
      ...TEXT_MESSAGE,
      context: { id: 'wamid.UNKNOWN' },
    })

    expect(h.state.upsertCalls[0].row).toMatchObject({
      reply_to_message_id: null,
    })
  })
})

describe('inbound webhook: template quick-reply buttons (#478)', () => {
  // A customer tapping a QUICK_REPLY button on a broadcast template.
  // `context.id` points at the template message we sent — which the
  // broadcast path never wrote to `messages`, so the parent lookup
  // legitimately misses and the reply is stored unquoted.
  const templateButtonTap = {
    id: 'wamid.BTN1',
    from: '15551230000',
    timestamp: '1700000000',
    type: 'button',
    button: { text: 'Yes, interested', payload: 'YES_INTERESTED' },
    context: { id: 'wamid.BROADCAST1' },
  }

  it('stores the tap as an interactive reply, not an unsupported message', async () => {
    await runWebhook(templateButtonTap)

    expect(h.state.upsertCalls).toHaveLength(1)
    expect(h.state.upsertCalls[0].row).toMatchObject({
      content_type: 'interactive',
      content_text: 'Yes, interested',
      interactive_reply_id: 'YES_INTERESTED',
      reply_to_message_id: null,
    })
  })

  it('routes the tap to flows and fires the interactive_reply trigger', async () => {
    await runWebhook(templateButtonTap)

    expect(h.dispatchInboundToFlows).toHaveBeenCalledWith(
      expect.objectContaining({
        message: {
          kind: 'interactive_reply',
          reply_id: 'YES_INTERESTED',
          reply_title: 'Yes, interested',
          meta_message_id: 'wamid.BTN1',
        },
      }),
    )
    const triggers = h.runAutomationsForTrigger.mock.calls.map(
      (call) => (call[0] as { triggerType: string }).triggerType,
    )
    expect(triggers).toContain('interactive_reply')
    // The AI auto-reply must stay out of it — a button tap is not a
    // free-text question.
    expect(h.dispatchInboundToAiReply).not.toHaveBeenCalled()
    expect(h.enqueueAiChatReply).not.toHaveBeenCalled()
  })

  it('falls back to the label when the template button carries no payload', async () => {
    await runWebhook({
      ...templateButtonTap,
      button: { text: 'Track my order' },
    })

    expect(h.state.upsertCalls[0].row).toMatchObject({
      content_type: 'interactive',
      content_text: 'Track my order',
      interactive_reply_id: 'Track my order',
    })
  })
})

describe('inbound webhook: language picker tap reaches AI', () => {
  const languageListTap = {
    id: 'wamid.LANG1',
    from: '15551230000',
    timestamp: '1700000000',
    type: 'interactive',
    interactive: {
      type: 'list_reply',
      list_reply: { id: 'wacrm:lang:ml', title: 'Malayalam' },
    },
  }

  it('enqueues AI for wacrm:lang:* without full-agent', async () => {
    h.loadAiConfig.mockResolvedValue({
      autoReplyEnabled: true,
      fullAgentEnabled: false,
    })
    await runWebhook(languageListTap)
    expect(h.enqueueAiChatReply).toHaveBeenCalledWith(
      expect.objectContaining({ inboundContentType: 'text' }),
    )
    expect(h.dispatchInboundToAiReply).not.toHaveBeenCalled()
  })

  it('does not enqueue AI for other interactive taps when full-agent is off', async () => {
    h.loadAiConfig.mockResolvedValue({
      autoReplyEnabled: true,
      fullAgentEnabled: false,
    })
    await runWebhook({
      id: 'wamid.BTN2',
      from: '15551230000',
      timestamp: '1700000000',
      type: 'interactive',
      interactive: {
        type: 'button_reply',
        button_reply: { id: 'wacrm:products', title: 'New products' },
      },
    })
    expect(h.enqueueAiChatReply).not.toHaveBeenCalled()
    expect(h.dispatchInboundToAiReply).not.toHaveBeenCalled()
  })
})

describe('inbound webhook: inbound media is mirrored (#466)', () => {
  const IMAGE_MESSAGE = {
    id: 'wamid.IMG1',
    from: '15551230000',
    timestamp: '1700000000',
    type: 'image',
    image: { id: '1234567890123456', mime_type: 'image/jpeg', caption: 'hi' },
  }

  it('stores a durable bucket URL instead of the expiring proxy path', async () => {
    await runWebhook(IMAGE_MESSAGE)

    expect(h.state.storageUploads).toHaveLength(1)
    expect(h.state.storageUploads[0].bucket).toBe('chat-media')
    expect(h.state.storageUploads[0].path).toBe(
      'account-acc-1/inbound/1234567890123456-image-1700000000.jpg',
    )
    expect(h.state.upsertCalls[0].row).toMatchObject({
      media_url:
        'https://cdn.test/chat-media/account-acc-1/inbound/1234567890123456-image-1700000000.jpg',
      // Meta's MIME type used to be discarded outright (`void mediaType`).
      media_type: 'image/jpeg',
    })
  })

  it('falls back to the proxy URL when the upload is refused', async () => {
    h.state.storageUploadError = { message: 'mime type not supported' }

    await runWebhook(IMAGE_MESSAGE)

    // The message still lands, and it still lands with a usable URL —
    // the mirror failing must never cost us the message.
    expect(h.state.upsertCalls).toHaveLength(1)
    expect(h.state.upsertCalls[0].row).toMatchObject({
      media_url: '/api/whatsapp/media/1234567890123456',
      media_type: 'image/jpeg',
    })
  })

  it('falls back to the proxy URL when the download from Meta throws', async () => {
    mockDownloadMedia.mockRejectedValueOnce(new Error('Media download failed: 404'))

    await runWebhook(IMAGE_MESSAGE)

    expect(h.state.upsertCalls[0].row).toMatchObject({
      media_url: '/api/whatsapp/media/1234567890123456',
    })
  })

  it('skips media larger than the bucket accepts, without downloading it', async () => {
    mockGetMediaUrl.mockResolvedValue({
      url: 'https://lookaside.fbsbx.com/whatsapp/big',
      mimeType: 'application/pdf',
      fileSize: 40 * 1024 * 1024,
    })

    await runWebhook({
      id: 'wamid.DOC1',
      from: '15551230000',
      timestamp: '1700000000',
      type: 'document',
      document: {
        id: '999',
        mime_type: 'application/pdf',
        filename: 'huge.pdf',
      },
    })

    expect(mockDownloadMedia).not.toHaveBeenCalled()
    expect(h.state.storageUploads).toHaveLength(0)
    expect(h.state.upsertCalls[0].row).toMatchObject({
      media_url: '/api/whatsapp/media/999',
      media_type: 'application/pdf',
    })
  })

  it("names the object after a document's own filename", async () => {
    mockGetMediaUrl.mockResolvedValue({
      url: 'https://lookaside.fbsbx.com/whatsapp/doc',
      mimeType: 'application/pdf',
      fileSize: 4096,
    })
    mockDownloadMedia.mockResolvedValue({
      buffer: Buffer.alloc(4096),
      contentType: 'application/pdf',
    })

    await runWebhook({
      id: 'wamid.DOC2',
      from: '15551230000',
      timestamp: '1700000000',
      type: 'document',
      document: {
        id: '1234567890123456',
        mime_type: 'application/pdf',
        filename: 'invoice.pdf',
        caption: 'have a look',
      },
    })

    expect(h.state.storageUploads[0].path).toBe(
      'account-acc-1/inbound/1234567890123456-invoice.pdf',
    )
  })

  it('does not mirror when the account has opted out', async () => {
    h.state.mirrorInboundMedia = false

    await runWebhook(IMAGE_MESSAGE)

    expect(mockDownloadMedia).not.toHaveBeenCalled()
    expect(h.state.storageUploads).toHaveLength(0)
    expect(h.state.upsertCalls[0].row).toMatchObject({
      media_url: '/api/whatsapp/media/1234567890123456',
      // Still recorded — the MIME type costs nothing and makes the
      // download name right even for proxied media.
      media_type: 'image/jpeg',
    })
  })

  it('mirrors when the column is absent, e.g. a row read before migration 039', async () => {
    h.state.mirrorInboundMedia = undefined

    await runWebhook(IMAGE_MESSAGE)

    expect(h.state.storageUploads).toHaveLength(1)
  })

  it('leaves text messages alone', async () => {
    await runWebhook()

    expect(mockGetMediaUrl).not.toHaveBeenCalled()
    expect(h.state.storageUploads).toHaveLength(0)
    expect(h.state.upsertCalls[0].row).toMatchObject({ media_type: null })
  })
})

describe('inbound webhook: after() awaits automations (#368)', () => {
  it('every triggered automation settles before the after() callback resolves', async () => {
    await runWebhook()

    // first_inbound_message + new_message_received + keyword_match.
    expect(h.state.automationStarted).toBe(3)
    // If the dispatches were fire-and-forget, completed would still be 0
    // here — the callback would have resolved before the timers fired.
    expect(h.state.automationCompleted).toBe(3)
  })
})

describe('inbound webhook: voice notes are queued for the worker', () => {
  const AUDIO_MESSAGE = {
    id: 'wamid.AUD1',
    from: '15551230000',
    timestamp: '1700000000',
    type: 'audio',
    audio: { id: 'media-voice-1', mime_type: 'audio/ogg; codecs=opus' },
  }

  beforeEach(() => {
    mockGetMediaUrl.mockResolvedValue({
      url: 'https://lookaside.fbsbx.com/whatsapp/ogg',
      mimeType: 'audio/ogg',
      fileSize: 4096,
    })
    mockDownloadMedia.mockResolvedValue({
      buffer: Buffer.alloc(4096),
      contentType: 'audio/ogg',
    })
  })

  it('enqueues a BullMQ job and does not transcribe or auto-reply inline', async () => {
    h.loadAiConfig.mockResolvedValue({
      autoReplyEnabled: true,
      fullAgentEnabled: false,
    })

    await runWebhook(AUDIO_MESSAGE)

    expect(h.enqueueAiVoiceInbound).toHaveBeenCalledWith(
      expect.objectContaining({
        accountId: 'acc-1',
        conversationId: 'conv-1',
        contactId: 'contact-1',
        messageId: 'msg-1',
        userId: 'user-1',
        metaMessageId: 'wamid.AUD1',
        mediaId: 'media-voice-1',
        mimeType: 'audio/ogg; codecs=opus',
      }),
    )
    expect(h.enqueueVoiceInboundJob).not.toHaveBeenCalled()
    expect(h.transcribeInboundVoiceNote).not.toHaveBeenCalled()
    expect(h.dispatchInboundToAiReply).not.toHaveBeenCalled()
    expect(h.dispatchInboundToFlows).not.toHaveBeenCalled()
  })

  it('falls back to Postgres jobs when Redis enqueue fails', async () => {
    h.enqueueAiVoiceInbound.mockResolvedValueOnce(false)
    h.loadAiConfig.mockResolvedValue({
      autoReplyEnabled: true,
      fullAgentEnabled: false,
    })

    await runWebhook(AUDIO_MESSAGE)

    expect(h.enqueueVoiceInboundJob).toHaveBeenCalledWith(
      expect.objectContaining({
        accountId: 'acc-1',
        messageId: 'msg-1',
        mediaId: 'media-voice-1',
      }),
    )
    expect(h.transcribeInboundVoiceNote).not.toHaveBeenCalled()
    expect(h.dispatchInboundToAiReply).not.toHaveBeenCalled()
  })

  it('runs the fully automated agent inline so a missing voice worker cannot drop the note', async () => {
    h.loadAiConfig.mockResolvedValue({
      autoReplyEnabled: true,
      fullAgentEnabled: true,
    })
    h.transcribeInboundVoiceNote.mockResolvedValueOnce('please send the blue set')

    await runWebhook(AUDIO_MESSAGE)

    expect(h.enqueueAiVoiceInbound).not.toHaveBeenCalled()
    expect(h.enqueueVoiceInboundJob).not.toHaveBeenCalled()
    expect(h.transcribeInboundVoiceNote).toHaveBeenCalled()
    expect(h.dispatchInboundToAiReply).toHaveBeenCalledWith(
      expect.objectContaining({
        inboundContentType: 'audio',
        inboundMetaMessageId: 'wamid.AUD1',
      }),
    )
  })

  it('falls back to inline STT + AI when both queues fail', async () => {
    h.enqueueAiVoiceInbound.mockResolvedValueOnce(false)
    h.enqueueVoiceInboundJob.mockResolvedValueOnce(false)
    h.transcribeInboundVoiceNote.mockResolvedValueOnce('hello from voice')
    h.loadAiConfig.mockResolvedValue({
      autoReplyEnabled: true,
      fullAgentEnabled: false,
    })

    await runWebhook(AUDIO_MESSAGE)

    expect(h.transcribeInboundVoiceNote).toHaveBeenCalled()
    expect(h.dispatchInboundToAiReply).toHaveBeenCalledWith(
      expect.objectContaining({
        inboundContentType: 'audio',
        inboundMetaMessageId: 'wamid.AUD1',
      }),
    )
  })

  it('still auto-replies when inline STT is empty', async () => {
    h.enqueueAiVoiceInbound.mockResolvedValueOnce(false)
    h.enqueueVoiceInboundJob.mockResolvedValueOnce(false)
    h.transcribeInboundVoiceNote.mockResolvedValueOnce(null)
    h.loadAiConfig.mockResolvedValue({
      autoReplyEnabled: true,
      fullAgentEnabled: false,
    })

    await runWebhook(AUDIO_MESSAGE)

    expect(h.dispatchInboundToAiReply).toHaveBeenCalledWith(
      expect.objectContaining({
        inboundContentType: 'audio',
        inboundMetaMessageId: 'wamid.AUD1',
      }),
    )
  })

  it('does not enqueue on an idempotent Meta replay', async () => {
    h.state.messageUpsertResult = []
    await runWebhook(AUDIO_MESSAGE)
    expect(h.enqueueAiVoiceInbound).not.toHaveBeenCalled()
    expect(h.enqueueVoiceInboundJob).not.toHaveBeenCalled()
  })
})

describe('inbound webhook: image AI is queued for the worker', () => {
  const IMAGE_MESSAGE = {
    id: 'wamid.IMG-AI',
    from: '15551230000',
    timestamp: '1700000000',
    type: 'image',
    image: { id: 'img-1', mime_type: 'image/jpeg', caption: 'look' },
  }

  it('enqueues an image chat job and does not run vision inline', async () => {
    h.loadAiConfig.mockResolvedValue({
      autoReplyEnabled: true,
      fullAgentEnabled: false,
      provider: 'openai',
      apiKey: 'sk-test',
    })
    await runWebhook(IMAGE_MESSAGE)
    expect(h.enqueueAiChatReply).toHaveBeenCalledWith(
      expect.objectContaining({
        inboundContentType: 'image',
        inboundMetaMessageId: 'wamid.IMG-AI',
        inboundMediaId: 'img-1',
      }),
    )
    expect(h.describeInboundImage).not.toHaveBeenCalled()
    expect(h.dispatchInboundToAiReply).not.toHaveBeenCalled()
  })

  it('runs inline vision + dispatch when Redis enqueue fails', async () => {
    h.loadAiConfig.mockResolvedValue({
      autoReplyEnabled: true,
      fullAgentEnabled: false,
      provider: 'openai',
      apiKey: 'sk-test',
    })
    h.enqueueAiChatReply.mockResolvedValueOnce(false)
    h.describeInboundImage.mockResolvedValueOnce('a blue bag')
    await runWebhook(IMAGE_MESSAGE)
    expect(h.describeInboundImage).toHaveBeenCalled()
    expect(h.dispatchInboundToAiReply).toHaveBeenCalledWith(
      expect.objectContaining({ inboundContentType: 'image' }),
    )
  })
})

describe('POST /api/whatsapp/webhook calls field', () => {
  it('routes field=calls to handleCallsWebhook and skips messaging', async () => {
    const { handleCallsWebhook } = await import('@/lib/whatsapp/call-webhook')
    const body = {
      entry: [
        {
          changes: [
            {
              field: 'calls',
              value: {
                metadata: { phone_number_id: 'pn-1' },
                contacts: [{ wa_id: '15551230000', profile: { name: 'Ada' } }],
                calls: [
                  {
                    id: 'wacid.TESTCALL',
                    event: 'connect',
                    session: { sdp_type: 'offer', sdp: 'v=0' },
                  },
                ],
              },
            },
          ],
        },
      ],
    }
    const req = {
      text: async () => JSON.stringify(body),
      headers: { get: () => 'sha256=stub' },
    } as unknown as Request
    await POST(req)
    for (const cb of h.state.afterCallbacks) await cb()
    expect(handleCallsWebhook).toHaveBeenCalledTimes(1)
    expect(h.state.upsertCalls).toHaveLength(0)
  })
})

