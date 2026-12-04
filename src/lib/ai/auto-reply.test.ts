import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { AiConfig } from './types'
import { AI_VOICE_DEFAULTS } from './types'
import { FULL_AGENT_FALLBACK_REPLY } from './defaults'

// Shared, hoisted mock state so the module mocks can close over it.
const h = vi.hoisted(() => ({
  loadAiConfig: vi.fn(),
  loadShopifyConfig: vi.fn(),
  executeShopifyTool: vi.fn(),
  matchProductsFromPhoto: vi.fn(),
  toCard: vi.fn(),
  getProductLive: vi.fn(),
  getProductFromCatalog: vi.fn(),
  buildCartOffer: vi.fn(),
  resolveCartOfferItems: vi.fn(),
  cartOfferFallbackText: vi.fn(),
  buildConversationContext: vi.fn(),
  loadContactMemory: vi.fn(),
  persistLanguageLock: vi.fn(),
  formatCustomerMemoryBlock: vi.fn(),
  emptyContactMemory: vi.fn(),
  retrieveKnowledge: vi.fn(),
  retrieveShopifyStoreContent: vi.fn(),
  generateReply: vi.fn(),
  loadCatalogCardQueue: vi.fn(),
  persistCatalogCardQueue: vi.fn(),
  loadCommerceTurn: vi.fn(),
  persistCommerceTurn: vi.fn(),
  clearCommerceTurn: vi.fn(),
  engineSendText: vi.fn(),
  engineSendInteractiveButtons: vi.fn(),
  engineSendInteractiveList: vi.fn(),
  engineSendCtaUrl: vi.fn(),
  engineSendProduct: vi.fn(),
  engineSendProductList: vi.fn(),
  engineSendCatalogMessage: vi.fn(),
  buildCatalogCollectionSections: vi.fn(),
  loadCommerceSettings: vi.fn(),
  handleInboundWhatsAppOrder: vi.fn(),
  conversationHasPendingCommerceOrder: vi.fn(),
  engineSendMedia: vi.fn(),
  engineSendTypingIndicator: vi.fn(),
  textToSpeech: vi.fn(),
  synthesizeSpeech: vi.fn(),
  uploadGeneratedAudio: vi.fn(),
  rehostPublicImage: vi.fn(),
  scheduleConversationFollowUp: vi.fn(),
  realtimeTurn: vi.fn(),
  pcm16ToOggOpus: vi.fn(),
  state: {
    conv: null as Record<string, unknown> | null,
    autoResponders: [] as { id: string }[],
    liveCalls: [] as { id: string }[],
    claim: true as boolean,
    updatePayload: null as Record<string, unknown> | null,
    rpcCalls: [] as { name: string; args: unknown }[],
    catalogQueue: [] as Record<string, unknown>[],
    commerceTurn: null as Record<string, unknown> | null,
    contactName: null as string | null,
    inboundMessage: null as {
      id: string
      message_id: string
      reply_to_message_id: string | null
    } | null,
    quotedParent: null as {
      id: string
      sender_type?: string
      content_type?: string
      content_text?: string | null
      interactive_payload?: Record<string, unknown> | null
    } | null,
  },
}))

vi.mock('./config', () => ({ loadAiConfig: h.loadAiConfig }))
vi.mock('@/lib/shopify', () => ({
  loadShopifyConfig: h.loadShopifyConfig,
  executeShopifyTool: h.executeShopifyTool,
  matchProductsFromPhoto: h.matchProductsFromPhoto,
  toCard: h.toCard,
  getProductLive: h.getProductLive,
  getProductFromCatalog: h.getProductFromCatalog,
  catalogOnlyStoreConfig: (accountId: string, extras?: Record<string, unknown>) => ({
    accountId,
    shopDomain: '',
    accessToken: '',
    isActive: false,
    shopName: null,
    primaryDomain: null,
    currency: null,
    metaCatalogId: extras?.metaCatalogId ?? null,
    lastVerifiedAt: null,
    lastCatalogSyncAt: null,
    catalogProductCount: 0,
  }),
  isShopifyStoreConnected: (config?: { shopDomain?: string; accessToken?: string } | null) =>
    Boolean(config?.shopDomain && config?.accessToken),
  retrieveShopifyStoreContent: h.retrieveShopifyStoreContent,
  buildCartOffer: h.buildCartOffer,
  resolveCartOfferItems: h.resolveCartOfferItems,
  cartOfferFallbackText: h.cartOfferFallbackText,
  shopifyLlmTools: (opts?: { whatsappCatalog?: boolean; focused?: boolean }) => {
    if (opts?.focused) {
      return [
        {
          name: 'get_product',
          description: 'get',
          parameters: { type: 'object', properties: { id: { type: 'string' } } },
        },
      ]
    }
    const tools = [
      {
        name: 'search_products',
        description: 'search',
        parameters: { type: 'object', properties: { query: { type: 'string' } } },
      },
      {
        name: 'list_new_arrivals',
        description: 'arrivals',
        parameters: { type: 'object', properties: {} },
      },
      {
        name: 'offer_cart',
        description: 'cart',
        parameters: { type: 'object', properties: {} },
      },
    ]
    if (opts?.whatsappCatalog) {
      tools.push({
        name: 'send_whatsapp_catalog',
        description: 'catalog',
        parameters: { type: 'object', properties: {} },
      })
    }
    return tools
  },
}))
vi.mock('./context', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./context')>()
  return {
    ...actual,
    buildConversationContext: h.buildConversationContext,
  }
})
vi.mock('./chat-memory', () => ({
  loadContactMemory: h.loadContactMemory,
  persistLanguageLock: h.persistLanguageLock,
  formatCustomerMemoryBlock: h.formatCustomerMemoryBlock,
  emptyContactMemory: h.emptyContactMemory,
}))
vi.mock('./knowledge', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./knowledge')>()
  return { ...actual, retrieveKnowledge: h.retrieveKnowledge }
})
vi.mock('./generate', () => ({ generateReply: h.generateReply }))
vi.mock('./catalog-card-queue', () => ({
  loadCatalogCardQueue: h.loadCatalogCardQueue,
  persistCatalogCardQueue: h.persistCatalogCardQueue,
}))
vi.mock('./commerce-turn', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./commerce-turn')>()
  return {
    ...actual,
    loadCommerceTurn: h.loadCommerceTurn,
    persistCommerceTurn: h.persistCommerceTurn,
    clearCommerceTurn: h.clearCommerceTurn,
  }
})
vi.mock('@/lib/flows/meta-send', () => ({
  engineSendText: h.engineSendText,
  engineSendInteractiveButtons: h.engineSendInteractiveButtons,
  engineSendInteractiveList: h.engineSendInteractiveList,
  engineSendCtaUrl: h.engineSendCtaUrl,
  engineSendProduct: h.engineSendProduct,
  engineSendProductList: h.engineSendProductList,
  engineSendCatalogMessage: h.engineSendCatalogMessage,
  engineSendMedia: h.engineSendMedia,
  engineSendTypingIndicator: h.engineSendTypingIndicator,
}))
vi.mock('@/lib/shopify/commerce-config', () => ({
  loadCommerceSettings: h.loadCommerceSettings,
}))
vi.mock('@/lib/catalog/sync/catalog-message-sections', () => ({
  buildCatalogCollectionSections: h.buildCatalogCollectionSections,
}))
vi.mock('@/lib/commerce/checkout', () => ({
  tryCompleteCommerceAddress: vi.fn(async () => false),
  tryCompleteCommerceDiscount: vi.fn(async () => false),
  tryCompleteCommerceEmail: vi.fn(async () => false),
  handleInboundWhatsAppOrder: h.handleInboundWhatsAppOrder,
  conversationHasPendingCommerceOrder: h.conversationHasPendingCommerceOrder,
}))
vi.mock('./speech', () => ({
  canSpeak: (config: { ttsEnabled: boolean; voiceProvider: string; elevenlabsApiKey: string | null; sarvamApiKey: string | null }) =>
    config.ttsEnabled &&
    (config.voiceProvider === 'sarvam'
      ? Boolean(config.sarvamApiKey)
      : Boolean(config.elevenlabsApiKey)),
  synthesizeSpeech: h.synthesizeSpeech,
}))
vi.mock('@/lib/elevenlabs/storage', () => ({
  uploadGeneratedAudio: h.uploadGeneratedAudio,
}))
vi.mock('@/lib/storage/generated-media', () => ({
  rehostPublicImage: h.rehostPublicImage,
}))
vi.mock('./follow-up', () => ({
  scheduleConversationFollowUp: h.scheduleConversationFollowUp,
}))
vi.mock('./realtime', () => ({ realtimeTurn: h.realtimeTurn }))
vi.mock('@/lib/audio/pcm-to-opus', () => ({
  pcm16ToOggOpus: h.pcm16ToOggOpus,
}))
vi.mock('./admin-client', () => ({
  supabaseAdmin: () => ({
    from: (table: string) => {
      if (table === 'calls') {
        const chain = {
          select: () => chain,
          eq: () => chain,
          in: () => chain,
          limit: () =>
            Promise.resolve({ data: h.state.liveCalls, error: null }),
        }
        return chain
      }
      if (table === 'automations') {
        // .select().eq().eq().in().limit() → active auto-responders
        const chain = {
          select: () => chain,
          eq: () => chain,
          in: () => chain,
          limit: () =>
            Promise.resolve({ data: h.state.autoResponders, error: null }),
        }
        return chain
      }
      if (table === 'messages') {
        const filters: Record<string, unknown> = {}
        const chain = {
          select: () => chain,
          eq: (col: string, val: unknown) => {
            filters[col] = val
            return chain
          },
          order: () => chain,
          limit: () => chain,
          maybeSingle: () => {
            if (typeof filters.message_id === 'string') {
              const inbound = h.state.inboundMessage
              return Promise.resolve({
                data:
                  inbound && inbound.message_id === filters.message_id
                    ? inbound
                    : null,
                error: null,
              })
            }
            if (typeof filters.id === 'string') {
              const parent = h.state.quotedParent
              return Promise.resolve({
                data: parent && parent.id === filters.id ? parent : null,
                error: null,
              })
            }
            if (filters.sender_type === 'customer') {
              return Promise.resolve({
                data: h.state.inboundMessage,
                error: null,
              })
            }
            return Promise.resolve({ data: null, error: null })
          },
        }
        return chain
      }
      // conversations (and other simple lookups like contacts)
      const convChain = {
        select: () => convChain,
        eq: () => convChain,
        maybeSingle: () => {
          if (table === 'contacts') {
            return Promise.resolve({
              data: { phone: '15551212', name: h.state.contactName },
              error: null,
            })
          }
          return Promise.resolve({ data: h.state.conv, error: null })
        },
      }
      return {
        ...convChain,
        update: (payload: Record<string, unknown>) => {
          h.state.updatePayload = {
            ...(h.state.updatePayload ?? {}),
            ...payload,
          }
          return { eq: () => Promise.resolve({ error: null }) }
        },
        upsert: () => Promise.resolve({ error: null }),
      }
    },
    rpc: (name: string, args: unknown) => {
      h.state.rpcCalls.push({ name, args })
      return Promise.resolve({ data: h.state.claim, error: null })
    },
  }),
}))

import { __resetRateLimitForTests } from '@/lib/rate-limit'
import { dispatchInboundToAiReply, startFocusedOrderForConversation } from './auto-reply'

const ARGS = {
  accountId: 'acct-1',
  conversationId: 'conv-1',
  contactId: 'contact-1',
  configOwnerUserId: 'user-1',
}

function aiConfig(overrides: Partial<AiConfig> = {}): AiConfig {
  return {
    provider: 'openai',
    model: 'gpt-test',
    apiKey: 'sk-test',
    systemPrompt: null,
    isActive: true,
    autoReplyEnabled: true,
    autoReplyUnlimited: false,
    autoReplyMaxPerConversation: 3,
    handoffAgentId: null,
    embeddingsApiKey: null,
    ...AI_VOICE_DEFAULTS,
    ...overrides,
  }
}

beforeEach(() => {
  __resetRateLimitForTests()
  h.state.conv = {
    assigned_agent_id: null,
    ai_autoreply_disabled: false,
    ai_reply_count: 0,
    ai_product_focus: null,
  }
  h.state.autoResponders = []
  h.state.liveCalls = []
  h.state.claim = true
  h.state.updatePayload = null
  h.state.rpcCalls = []
  h.state.catalogQueue = []
  h.state.commerceTurn = null
  h.loadCatalogCardQueue.mockReset().mockImplementation(async () => h.state.catalogQueue)
  h.loadCommerceTurn.mockReset().mockImplementation(async () => h.state.commerceTurn)
  h.persistCommerceTurn.mockReset().mockImplementation(
    async (
      _db: unknown,
      _accountId: string,
      _contactId: string,
      _conversationId: string,
      turn: Record<string, unknown> | null,
    ) => {
      h.state.commerceTurn = turn
    },
  )
  h.clearCommerceTurn.mockReset().mockImplementation(async () => {
    h.state.commerceTurn = null
  })
  h.persistCatalogCardQueue.mockReset().mockImplementation(
    async (
      _db: unknown,
      _accountId: string,
      _contactId: string,
      _conversationId: string,
      cards: Record<string, unknown>[],
    ) => {
      h.state.catalogQueue = cards
    },
  )
  h.state.contactName = null
  h.state.inboundMessage = null
  h.state.quotedParent = null
  h.scheduleConversationFollowUp.mockReset().mockResolvedValue(undefined)
  h.loadAiConfig.mockResolvedValue(aiConfig())
  h.loadShopifyConfig.mockResolvedValue(null)
  h.buildCatalogCollectionSections.mockResolvedValue([])
  h.loadCommerceSettings.mockResolvedValue({
    metaCatalogId: null,
    metaCatalogAutoSync: false,
    lastMetaCatalogSyncAt: null,
    metaCatalogItemCount: 0,
    retailerIdSource: 'sku',
    waPaymentConfigurationName: null,
    razorpayKeyId: null,
    hasRazorpaySecret: false,
    hasRazorpayWebhookSecret: false,
    shipBeneficiary: null,
  })
  h.handleInboundWhatsAppOrder.mockReset().mockResolvedValue('awaiting_address')
  h.conversationHasPendingCommerceOrder.mockReset().mockResolvedValue(false)
  h.executeShopifyTool.mockResolvedValue({ json: '{}', cards: [] })
  h.buildCartOffer.mockReturnValue(null)
  h.resolveCartOfferItems.mockResolvedValue([])
  h.cartOfferFallbackText.mockImplementation(
    (items: { title: string; quantity: number; price?: string | null }[]) =>
      items.length === 0
        ? ''
        : `Here is your cart:\n${items.map((i) => `• ${i.title}`).join('\n')}`,
  )
  h.matchProductsFromPhoto.mockResolvedValue([])
  h.getProductLive.mockResolvedValue(null)
  h.getProductFromCatalog.mockResolvedValue(null)
  h.rehostPublicImage.mockResolvedValue('https://cdn.example/hosted.jpg')
  h.toCard.mockImplementation((p: {
    title: string
    handle?: string
    imageUrl?: string | null
    productUrl?: string
    cartUrl?: string | null
    checkoutUrl?: string | null
    priceMin?: string | null
    priceMax?: string | null
    currency?: string | null
    variants?: {
      available: boolean
      variantId?: string
      title?: string
      price?: string | null
      options?: { name: string; value: string }[]
    }[]
  }, _source?: unknown, selected?: { variantId?: string; available?: boolean; price?: string | null; options?: { name: string; value: string }[] }) => {
    const inStock =
      p.variants && p.variants.length > 0
        ? p.variants.some((v) => v.available)
        : Boolean(p.checkoutUrl)
    const price =
      p.priceMin && p.priceMax && p.priceMin !== p.priceMax
        ? `${p.priceMin}–${p.priceMax}${p.currency ? ` ${p.currency}` : ''}`
        : `${p.priceMin ?? ''}${p.currency ? ` ${p.currency}` : ''}`.trim()
    const sizes: string[] = []
    const colors: string[] = []
    const seenSize = new Set<string>()
    const seenColor = new Set<string>()
    for (const v of p.variants ?? []) {
      const size = (v.options ?? []).find((o) => /^size$/i.test(o.name))
        ?.value.trim()
      const color = (v.options ?? []).find((o) => /^colou?r$/i.test(o.name))
        ?.value.trim()
      if (size && !/^(default(?: title)?)$/i.test(size)) {
        const key = size.toLowerCase()
        if (!seenSize.has(key)) {
          seenSize.add(key)
          sizes.push(size)
        }
      }
      if (color && !/^(default(?: title)?)$/i.test(color)) {
        const key = color.toLowerCase()
        if (!seenColor.has(key)) {
          seenColor.add(key)
          colors.push(color)
        }
      }
    }
    const variantId = selected?.variantId
    const cartUrl =
      variantId && p.cartUrl
        ? p.cartUrl.replace(/\/cart\/[^/?#]+/, `/cart/${variantId}:1`)
        : (p.cartUrl ?? null)
    const checkoutUrl = cartUrl
      ? cartUrl.includes('?checkout')
        ? cartUrl
        : `${cartUrl}?checkout`
      : (p.checkoutUrl ?? null)
    return {
      title: p.title,
      handle: p.handle ?? null,
      imageUrl: p.imageUrl ?? null,
      productUrl: p.productUrl ?? '',
      cartUrl,
      checkoutUrl,
      inStock: selected ? Boolean(selected.available) : inStock,
      retailerId: null,
      variantId: variantId ?? null,
      caption: [
        p.title,
        selected?.price ?? price,
        (selected ? Boolean(selected.available) : inStock) ? 'Stock in' : 'Stock out',
        sizes.length > 0 ? `Variants: ${sizes.join(', ')}` : '',
        colors.length > 0 ? `Color: ${colors.join(', ')}` : '',
        p.productUrl ? `View: ${p.productUrl}` : '',
      ]
        .filter(Boolean)
        .join('\n'),
    }
  })
  h.buildConversationContext.mockResolvedValue([{ role: 'user', content: 'hi' }])
  h.loadContactMemory.mockResolvedValue({
    profileSummary: '',
    lastSessionSummary: '',
    facts: {
      intent: null,
      products: [],
      preferences: [],
      language: 'English',
      language_code: 'en',
      language_script: 'latin',
      language_locked: true,
      open_questions: [],
    },
    notes: [],
    summarizedThroughAt: null,
    messageCountAtSummary: 0,
    conversationId: null,
  })
  h.persistLanguageLock.mockImplementation(
    async (args: { existing: Record<string, unknown>; lock: { name: string; code: string; script: string } }) => ({
      ...args.existing,
      facts: {
        language: args.lock.name,
        language_code: args.lock.code,
        language_script: args.lock.script,
        language_locked: true,
      },
    }),
  )
  h.formatCustomerMemoryBlock.mockReturnValue('')
  h.emptyContactMemory.mockReturnValue({
    profileSummary: '',
    lastSessionSummary: '',
    facts: {
      intent: null,
      products: [],
      preferences: [],
      language: null,
      language_code: null,
      language_script: null,
      language_locked: false,
      open_questions: [],
    },
    notes: [],
    summarizedThroughAt: null,
    messageCountAtSummary: 0,
    conversationId: null,
  })
  h.retrieveKnowledge.mockResolvedValue([])
  h.retrieveShopifyStoreContent.mockResolvedValue([])
  h.generateReply.mockResolvedValue({ text: 'Hello!', handoff: false })
  h.engineSendText.mockResolvedValue({ whatsapp_message_id: 'm1' })
  h.engineSendInteractiveButtons.mockResolvedValue({ whatsapp_message_id: 'm-btn' })
  h.engineSendInteractiveList.mockReset().mockResolvedValue({ whatsapp_message_id: 'm-list' })
  h.engineSendCtaUrl.mockReset().mockResolvedValue({ whatsapp_message_id: 'm-cta' })
  h.engineSendProduct.mockReset().mockResolvedValue({ whatsapp_message_id: 'm-prod' })
  h.engineSendProductList.mockReset().mockResolvedValue({ whatsapp_message_id: 'm-list' })
  h.engineSendCatalogMessage.mockReset().mockResolvedValue({ whatsapp_message_id: 'm-cat' })
  h.buildCatalogCollectionSections.mockReset().mockResolvedValue([])
  h.engineSendMedia.mockResolvedValue({ whatsapp_message_id: 'm-audio' })
  h.engineSendTypingIndicator.mockResolvedValue(undefined)
  h.synthesizeSpeech.mockResolvedValue({
    bytes: new Uint8Array([1, 2, 3]),
    mimeType: 'audio/ogg',
  })
  h.uploadGeneratedAudio.mockResolvedValue({
    publicUrl: 'https://cdn.example/ai-reply.ogg',
    path: 'account-acct-1/generated/ai-reply.ogg',
    mimeType: 'audio/ogg',
  })
  h.realtimeTurn.mockResolvedValue({
    text: 'Realtime hello',
    handoff: false,
    pcm: new Uint8Array([1, 2, 3]),
    sampleRate: 24000,
    usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
    model: 'gpt-realtime-2.1-mini',
  })
  h.pcm16ToOggOpus.mockResolvedValue({
    bytes: new Uint8Array([9, 9]),
    mimeType: 'audio/ogg',
  })
})

describe('dispatchInboundToAiReply — eligibility gates', () => {
  it('claims a slot and sends on the happy path', async () => {
    await dispatchInboundToAiReply(ARGS)
    expect(h.state.rpcCalls).toEqual([
      {
        name: 'claim_ai_reply_slot',
        args: { conversation_id: 'conv-1', max_replies: 3 },
      },
    ])
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: 'conv-1', text: 'Hello!' }),
    )
    expect(h.engineSendText.mock.calls[0][0].contextMessageId).toBeUndefined()
    expect(h.engineSendTypingIndicator).not.toHaveBeenCalled()
    expect(h.scheduleConversationFollowUp).toHaveBeenCalledWith(
      expect.objectContaining({
        accountId: ARGS.accountId,
        conversationId: ARGS.conversationId,
      }),
    )
  })

  it('does not inject swipe-reply context when the inbound has no reply_to', async () => {
    h.state.inboundMessage = {
      id: 'inbound-uuid',
      message_id: 'wamid.inbound',
      reply_to_message_id: null,
    }
    await dispatchInboundToAiReply({
      ...ARGS,
      inboundMetaMessageId: 'wamid.inbound',
    })
    const messages = h.generateReply.mock.calls[0][0].messages as { content: string }[]
    expect(messages.some((m) => m.content.includes('PRIMARY CONTEXT'))).toBe(false)
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'Hello!' }),
    )
    expect(h.engineSendText.mock.calls[0][0].contextMessageId).toBeUndefined()
  })

  it('injects the quoted parent as primary context and quotes the inbound send', async () => {
    h.state.inboundMessage = {
      id: 'inbound-uuid',
      message_id: 'wamid.inbound',
      reply_to_message_id: 'parent-1',
    }
    h.state.quotedParent = {
      id: 'parent-1',
      sender_type: 'bot',
      content_type: 'text',
      content_text: 'We close at 8pm on Sundays.',
      interactive_payload: null,
    }
    h.buildConversationContext.mockResolvedValue([
      { role: 'user', content: 'what size?' },
    ])
    await dispatchInboundToAiReply({
      ...ARGS,
      inboundMetaMessageId: 'wamid.inbound',
    })
    const messages = h.generateReply.mock.calls[0][0].messages as { role: string; content: string }[]
    expect(messages[0]).toEqual({
      role: 'assistant',
      content:
        'PRIMARY CONTEXT (customer swipe-replied to this message):\nWe close at 8pm on Sundays.',
    })
    expect(messages[1]).toEqual({
      role: 'user',
      content: '[Replying to: "We close at 8pm on Sundays."]\nwhat size?',
    })
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({
        text: 'Hello!',
        contextMessageId: 'wamid.inbound',
        replyToMessageId: 'inbound-uuid',
      }),
    )
  })

  it('skips auto-reply while a live WhatsApp call is in progress', async () => {
    h.state.liveCalls = [{ id: 'call-1' }]
    await dispatchInboundToAiReply(ARGS)
    expect(h.generateReply).not.toHaveBeenCalled()
    expect(h.engineSendText).not.toHaveBeenCalled()
  })

  it('grounds the reply in retrieved knowledge', async () => {
    h.retrieveKnowledge.mockResolvedValue(['Returns accepted within 30 days.'])
    await dispatchInboundToAiReply(ARGS)
    expect(h.retrieveKnowledge).toHaveBeenCalled()
    expect(h.retrieveShopifyStoreContent).not.toHaveBeenCalled()
    const systemPrompt = h.generateReply.mock.calls[0][0].systemPrompt as string
    expect(systemPrompt).toContain('Returns accepted within 30 days.')
  })

  it('grounds the reply in Shopify store pages and policies', async () => {
    h.loadShopifyConfig.mockResolvedValue({
      accountId: 'acct-1',
      shopDomain: 'acme.myshopify.com',
      accessToken: 't',
      isActive: true,
    })
    h.retrieveShopifyStoreContent.mockResolvedValue([
      'Policy: Refund Policy\nReturns accepted within 30 days.',
    ])
    await dispatchInboundToAiReply(ARGS)
    expect(h.retrieveShopifyStoreContent).toHaveBeenCalled()
    const systemPrompt = h.generateReply.mock.calls[0][0].systemPrompt as string
    expect(systemPrompt).toContain('Returns accepted within 30 days.')
    expect(systemPrompt).toMatch(/search_store_info/i)
    expect(systemPrompt).toMatch(/delivery time/i)
    expect(systemPrompt).not.toMatch(/tools failed/i)
    expect(systemPrompt).not.toMatch(/This is their first message/)
  })

  it('welcomes the WhatsApp first name on the first Shopify inbound', async () => {
    h.state.contactName = 'Anil Kumar'
    h.loadShopifyConfig.mockResolvedValue({
      accountId: 'acct-1',
      shopDomain: 'acme.myshopify.com',
      accessToken: 't',
      isActive: true,
      shopName: 'Aurimo',
    })
    await dispatchInboundToAiReply({ ...ARGS, isFirstInbound: true })
    const systemPrompt = h.generateReply.mock.calls[0][0].systemPrompt as string
    expect(systemPrompt).toMatch(/first name is Anil/)
    expect(systemPrompt).toMatch(/This is their first message/)
    expect(systemPrompt).toMatch(/MUST open with a short welcome using their first name Anil/)
    expect(systemPrompt).toMatch(/Welcome them to Aurimo/)
  })

  it('stands down when an active message-level automation exists', async () => {
    h.state.autoResponders = [{ id: 'auto-1' }]
    await dispatchInboundToAiReply(ARGS)
    expect(h.generateReply).not.toHaveBeenCalled()
    expect(h.engineSendText).not.toHaveBeenCalled()
  })

  it('does not send when the atomic slot claim loses the race', async () => {
    h.state.claim = false
    await dispatchInboundToAiReply(ARGS)
    // It still attempts the claim, but the send is skipped.
    expect(h.state.rpcCalls).toHaveLength(1)
    expect(h.engineSendText).not.toHaveBeenCalled()
  })

  it('skips when AI is off / not configured', async () => {
    h.loadAiConfig.mockResolvedValue(null)
    await dispatchInboundToAiReply(ARGS)
    expect(h.generateReply).not.toHaveBeenCalled()
    expect(h.engineSendText).not.toHaveBeenCalled()
  })

  it('skips when auto-reply is disabled for the account', async () => {
    h.loadAiConfig.mockResolvedValue(aiConfig({ autoReplyEnabled: false }))
    await dispatchInboundToAiReply(ARGS)
    expect(h.engineSendText).not.toHaveBeenCalled()
  })

  it('skips when a human agent is assigned', async () => {
    h.state.conv = {
      assigned_agent_id: 'agent-9',
      ai_autoreply_disabled: false,
      ai_reply_count: 0,
    }
    await dispatchInboundToAiReply(ARGS)
    expect(h.engineSendText).not.toHaveBeenCalled()
  })

  it('skips when auto-reply was disabled on this conversation', async () => {
    h.state.conv = {
      assigned_agent_id: null,
      ai_autoreply_disabled: true,
      ai_reply_count: 0,
    }
    await dispatchInboundToAiReply(ARGS)
    expect(h.engineSendText).not.toHaveBeenCalled()
  })

  it('skips when auto-reply was disabled even if full-agent mode is on', async () => {
    h.loadAiConfig.mockResolvedValue(aiConfig({ fullAgentEnabled: true }))
    h.state.conv = {
      assigned_agent_id: null,
      ai_autoreply_disabled: true,
      ai_reply_count: 0,
    }
    await dispatchInboundToAiReply(ARGS)
    expect(h.generateReply).not.toHaveBeenCalled()
    expect(h.engineSendText).not.toHaveBeenCalled()
  })

  it('skips when the per-conversation cap is reached', async () => {
    h.state.conv = {
      assigned_agent_id: null,
      ai_autoreply_disabled: false,
      ai_reply_count: 3,
    }
    await dispatchInboundToAiReply(ARGS)
    expect(h.engineSendText).not.toHaveBeenCalled()
    expect(h.engineSendInteractiveButtons).not.toHaveBeenCalled()
  })

  it('does not skip when unlimited and the count is high', async () => {
    h.loadAiConfig.mockResolvedValue(aiConfig({ autoReplyUnlimited: true }))
    h.state.conv = {
      assigned_agent_id: null,
      ai_autoreply_disabled: false,
      ai_reply_count: 50,
    }
    await dispatchInboundToAiReply(ARGS)
    expect(h.generateReply).toHaveBeenCalled()
    expect(h.state.rpcCalls[0]).toMatchObject({
      name: 'claim_ai_reply_slot',
      args: { max_replies: null },
    })
  })

  it('still replies when the cap is reached but full-agent mode is on', async () => {
    h.loadAiConfig.mockResolvedValue(aiConfig({ fullAgentEnabled: true }))
    h.state.conv = {
      assigned_agent_id: null,
      ai_autoreply_disabled: false,
      ai_reply_count: 20,
    }
    await dispatchInboundToAiReply(ARGS)
    expect(h.generateReply).toHaveBeenCalled()
    expect(h.engineSendText).toHaveBeenCalled()
    expect(h.state.rpcCalls[0]).toMatchObject({
      name: 'claim_ai_reply_slot',
      args: { max_replies: null },
    })
  })

  it('injects stored chat memory into the system prompt', async () => {
    h.formatCustomerMemoryBlock.mockReturnValue(
      'Profile: Wants a red saree, size M',
    )
    await dispatchInboundToAiReply(ARGS)
    expect(h.loadContactMemory).toHaveBeenCalled()
    const prompt = h.generateReply.mock.calls[0]?.[0]?.systemPrompt as string
    expect(prompt).toMatch(/Wants a red saree, size M/)
    expect(prompt).toMatch(/Do not re-ask/)
    expect(prompt).toMatch(/Do not recite this dump/)
  })

  it('keeps a locked language when the next turn is English product text', async () => {
    h.loadContactMemory.mockResolvedValue({
      profileSummary: '',
      lastSessionSummary: '',
      facts: {
        intent: null,
        products: [],
        preferences: [],
        language: 'Malayalam',
        language_code: 'ml',
        language_script: 'romanized',
        language_locked: true,
        open_questions: [],
      },
      notes: [],
      summarizedThroughAt: null,
      messageCountAtSummary: 1,
      conversationId: 'conv-1',
    })
    h.buildConversationContext.mockResolvedValue([
      { role: 'user', content: 'I want the red saree' },
    ])
    await dispatchInboundToAiReply(ARGS)
    expect(h.persistLanguageLock).not.toHaveBeenCalled()
    expect(h.engineSendInteractiveList).not.toHaveBeenCalled()
    expect(h.generateReply.mock.calls[0][0].replyLanguage).toMatchObject({
      code: 'ml',
    })
    expect(h.generateReply.mock.calls[0][0].systemPrompt).toMatch(
      /Locked reply language: Malayalam/,
    )
  })

  it('switches language only when the customer explicitly asks', async () => {
    h.loadContactMemory.mockResolvedValue({
      profileSummary: '',
      lastSessionSummary: '',
      facts: {
        intent: null,
        products: [],
        preferences: [],
        language: 'Malayalam',
        language_code: 'ml',
        language_script: 'native',
        language_locked: true,
        open_questions: [],
      },
      notes: [],
      summarizedThroughAt: null,
      messageCountAtSummary: 1,
      conversationId: 'conv-1',
    })
    h.buildConversationContext.mockResolvedValue([
      { role: 'user', content: 'talk in English please' },
    ])
    await dispatchInboundToAiReply(ARGS)
    expect(h.persistLanguageLock).toHaveBeenCalledWith(
      expect.objectContaining({
        lock: expect.objectContaining({ code: 'en', locked: true }),
      }),
    )
    expect(h.generateReply).not.toHaveBeenCalled()
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'Got it — I’ll reply in English.' }),
    )
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'How can I help you?' }),
    )
  })

  it('skips when there is nothing to reply to', async () => {
    h.buildConversationContext.mockResolvedValue([])
    await dispatchInboundToAiReply(ARGS)
    expect(h.generateReply).not.toHaveBeenCalled()
    expect(h.engineSendText).not.toHaveBeenCalled()
  })

  it('still replies to an inbound voice note when context is empty', async () => {
    h.loadAiConfig.mockResolvedValue(
      aiConfig({ elevenlabsApiKey: 'xi-test' }),
    )
    h.buildConversationContext.mockResolvedValue([])
    await dispatchInboundToAiReply({ ...ARGS, inboundContentType: 'audio' })
    expect(h.generateReply).toHaveBeenCalled()
    expect(h.synthesizeSpeech).toHaveBeenCalled()
    expect(h.engineSendMedia).toHaveBeenCalledWith(
      expect.objectContaining({ voice: true }),
    )
  })
})

describe('dispatchInboundToAiReply — welcome language picker', () => {
  function unlockedMemory() {
    return {
      profileSummary: '',
      lastSessionSummary: '',
      facts: {
        intent: null,
        products: [],
        preferences: [],
        language: null,
        language_code: null,
        language_script: null,
        language_locked: false,
        open_questions: [],
      },
      notes: [],
      summarizedThroughAt: null,
      messageCountAtSummary: 0,
      conversationId: null,
    }
  }

  it('sends Hi then the language list and does not call generateReply', async () => {
    h.loadContactMemory.mockResolvedValue(unlockedMemory())
    h.state.contactName = 'Anil Kumar'
    h.loadShopifyConfig.mockResolvedValue({
      accountId: 'acct-1',
      shopDomain: 'acme.myshopify.com',
      accessToken: 't',
      isActive: true,
    })
    h.buildConversationContext.mockResolvedValue([
      { role: 'user', content: 'I want the red saree' },
    ])
    await dispatchInboundToAiReply({ ...ARGS, isFirstInbound: true })
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'Hi, Anil' }),
    )
    expect(h.engineSendInteractiveList).toHaveBeenCalledWith(
      expect.objectContaining({
        bodyText: 'What’s your language?',
        buttonLabel: 'Language',
        sections: [
          expect.objectContaining({
            rows: expect.arrayContaining([
              expect.objectContaining({ id: 'wacrm:lang:ml', title: 'Malayalam' }),
              expect.objectContaining({ id: 'wacrm:lang:en', title: 'English' }),
            ]),
          }),
        ],
      }),
    )
    const hiOrder = h.engineSendText.mock.invocationCallOrder[0]
    const listOrder = h.engineSendInteractiveList.mock.invocationCallOrder[0]
    expect(hiOrder).toBeLessThan(listOrder)
    expect(h.generateReply).not.toHaveBeenCalled()
    expect(h.persistLanguageLock).not.toHaveBeenCalled()
    expect(h.retrieveKnowledge).not.toHaveBeenCalled()
    expect(h.retrieveShopifyStoreContent).not.toHaveBeenCalled()
    expect(h.executeShopifyTool).not.toHaveBeenCalled()
  })

  it('locks Malayalam from a picker tap and then answers the prior question', async () => {
    h.loadContactMemory.mockResolvedValue(unlockedMemory())
    h.loadShopifyConfig.mockResolvedValue({
      accountId: 'acct-1',
      shopDomain: 'acme.myshopify.com',
      accessToken: 't',
      isActive: true,
    })
    h.buildConversationContext.mockResolvedValue([
      { role: 'user', content: 'I want the red saree' },
      { role: 'assistant', content: 'Hi' },
      {
        role: 'user',
        content: '[Customer tapped "Malayalam" (action: wacrm:lang:ml)]',
      },
    ])
    await dispatchInboundToAiReply(ARGS)
    expect(h.persistLanguageLock).toHaveBeenCalledWith(
      expect.objectContaining({
        lock: expect.objectContaining({ code: 'ml', locked: true }),
      }),
    )
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({ text: expect.stringMatching(/മലയാളത്തിൽ/) }),
    )
    expect(h.generateReply).toHaveBeenCalled()
    expect(h.generateReply.mock.calls[0][0].replyLanguage).toMatchObject({
      code: 'ml',
    })
    expect(h.retrieveShopifyStoreContent).toHaveBeenCalledWith(
      expect.anything(),
      'acct-1',
      'I want the red saree',
      5,
    )
  })

  it('asks how we can help after a language tap with no prior question', async () => {
    h.loadContactMemory.mockResolvedValue(unlockedMemory())
    h.buildConversationContext.mockResolvedValue([
      { role: 'user', content: 'hi' },
      {
        role: 'user',
        content: '[Customer tapped "English" (action: wacrm:lang:en)]',
      },
    ])
    await dispatchInboundToAiReply(ARGS)
    expect(h.persistLanguageLock).toHaveBeenCalled()
    expect(h.generateReply).not.toHaveBeenCalled()
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'Got it — I’ll reply in English.' }),
    )
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'How can I help you?' }),
    )
  })

  it('does not ask language again after the first inbound', async () => {
    h.loadContactMemory.mockResolvedValue(unlockedMemory())
    h.buildConversationContext.mockResolvedValue([
      { role: 'user', content: 'Hai' },
      { role: 'assistant', content: 'Hi, Simi' },
      { role: 'assistant', content: 'What’s your language?' },
      { role: 'user', content: 'Malayalam, English' },
    ])
    await dispatchInboundToAiReply(ARGS)
    expect(h.engineSendInteractiveList).not.toHaveBeenCalledWith(
      expect.objectContaining({ buttonLabel: 'Language' }),
    )
    expect(h.persistLanguageLock).toHaveBeenCalledWith(
      expect.objectContaining({
        lock: expect.objectContaining({ code: 'ml', locked: true }),
      }),
    )
    expect(h.engineSendInteractiveList).not.toHaveBeenCalled()
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({ text: expect.stringMatching(/മലയാളത്തിൽ/) }),
    )
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'എന്ത് സഹായം വേണം?' }),
    )
    expect(h.generateReply).not.toHaveBeenCalled()
  })

  it('does not send the picker twice even on a duplicated first inbound', async () => {
    h.loadContactMemory.mockResolvedValue(unlockedMemory())
    h.buildConversationContext.mockResolvedValue([
      { role: 'user', content: 'Hai' },
      { role: 'assistant', content: 'What’s your language?' },
    ])
    await dispatchInboundToAiReply({ ...ARGS, isFirstInbound: true })
    expect(h.engineSendInteractiveList).not.toHaveBeenCalled()
    expect(h.generateReply).toHaveBeenCalled()
  })

  it('replies to a later question without asking language again', async () => {
    h.loadContactMemory.mockResolvedValue(unlockedMemory())
    h.buildConversationContext.mockResolvedValue([
      { role: 'user', content: 'Hai' },
      { role: 'assistant', content: 'What’s your language?' },
      { role: 'user', content: 'I want the red saree' },
    ])
    h.generateReply.mockResolvedValue({ text: 'Here is the red saree.', handoff: false })
    await dispatchInboundToAiReply(ARGS)
    expect(h.engineSendInteractiveList).not.toHaveBeenCalledWith(
      expect.objectContaining({ buttonLabel: 'Language' }),
    )
    expect(h.generateReply).toHaveBeenCalled()
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'Here is the red saree.' }),
    )
  })
})

describe('dispatchInboundToAiReply — handoff', () => {
  it('disables auto-reply, writes a summary, and does not send on handoff', async () => {
    h.generateReply.mockResolvedValue({ text: '', handoff: true })
    await dispatchInboundToAiReply(ARGS)
    expect(h.engineSendText).not.toHaveBeenCalled()
    expect(h.state.rpcCalls).toHaveLength(0)
    expect(h.state.updatePayload).toMatchObject({ ai_autoreply_disabled: true })
    expect(h.state.updatePayload?.ai_handoff_summary).toContain(
      'AI agent handed off',
    )
    // No handoff target configured → conversation left unassigned.
    expect(h.state.updatePayload).not.toHaveProperty('assigned_agent_id')
  })

  it('retries without the handoff protocol when full-agent mode is on', async () => {
    h.loadAiConfig.mockResolvedValue(aiConfig({ fullAgentEnabled: true }))
    h.generateReply
      .mockResolvedValueOnce({ text: '', handoff: true })
      .mockResolvedValueOnce({ text: 'I can help with that.', handoff: false })
    await dispatchInboundToAiReply(ARGS)
    expect(h.generateReply).toHaveBeenCalledTimes(2)
    expect(h.generateReply.mock.calls[1]?.[0].systemPrompt).not.toContain(
      '[[HANDOFF]]',
    )
    expect(h.state.updatePayload).toBeNull()
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'I can help with that.' }),
    )
  })

  it('sends a fallback line when full-agent retries still hand off', async () => {
    h.loadAiConfig.mockResolvedValue(aiConfig({ fullAgentEnabled: true }))
    h.generateReply.mockResolvedValue({ text: '', handoff: true })
    await dispatchInboundToAiReply(ARGS)
    expect(h.state.updatePayload).toBeNull()
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({ text: FULL_AGENT_FALLBACK_REPLY }),
    )
  })

  it('still replies when the provider throws in full-agent mode', async () => {
    h.loadAiConfig.mockResolvedValue(aiConfig({ fullAgentEnabled: true }))
    h.generateReply.mockRejectedValue(new Error('provider down'))
    await dispatchInboundToAiReply(ARGS)
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({ text: FULL_AGENT_FALLBACK_REPLY }),
    )
    expect(h.state.updatePayload).toBeNull()
  })

  it('routes to the configured handoff agent on handoff', async () => {
    h.loadAiConfig.mockResolvedValue(aiConfig({ handoffAgentId: 'agent-7' }))
    h.generateReply.mockResolvedValue({ text: '', handoff: true })
    await dispatchInboundToAiReply(ARGS)
    expect(h.state.updatePayload).toMatchObject({
      ai_autoreply_disabled: true,
      assigned_agent_id: 'agent-7',
    })
  })
})

describe('dispatchInboundToAiReply — voice modality', () => {
  it('sends a voice note for inbound audio when mode is same', async () => {
    h.loadAiConfig.mockResolvedValue(
      aiConfig({ elevenlabsApiKey: 'xi-test' }),
    )
    await dispatchInboundToAiReply({ ...ARGS, inboundContentType: 'audio' })
    expect(h.synthesizeSpeech).toHaveBeenCalledWith(
      expect.objectContaining({
        text: 'Hello!',
        whatsapp: true,
      }),
    )
    expect(h.uploadGeneratedAudio).toHaveBeenCalledWith(
      expect.objectContaining({
        accountId: 'acct-1',
        mimeType: 'audio/ogg',
        fileName: 'ai-reply.ogg',
      }),
    )
    expect(h.engineSendMedia).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'audio',
        link: 'https://cdn.example/ai-reply.ogg',
        contentText: 'Hello!',
        aiGenerated: true,
        voice: true,
      }),
    )
    expect(h.engineSendText).not.toHaveBeenCalled()
  })

  it('falls back to text when TTS fails on a voice note', async () => {
    h.loadAiConfig.mockResolvedValue(
      aiConfig({ elevenlabsApiKey: 'xi-test', voiceReplyMode: 'audio' }),
    )
    h.synthesizeSpeech.mockRejectedValue(new Error('tts down'))
    await dispatchInboundToAiReply({ ...ARGS, inboundContentType: 'audio' })
    expect(h.engineSendMedia).not.toHaveBeenCalled()
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'Hello!' }),
    )
  })

  it('sends text and a voice note when mode is both', async () => {
    h.loadAiConfig.mockResolvedValue(
      aiConfig({ elevenlabsApiKey: 'xi-test', voiceReplyMode: 'both' }),
    )
    await dispatchInboundToAiReply(ARGS)
    expect(h.engineSendMedia).toHaveBeenCalledWith(
      expect.objectContaining({ voice: true }),
    )
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'Hello!' }),
    )
  })

  it('sends text only when mode is text even if TTS is configured', async () => {
    h.loadAiConfig.mockResolvedValue(
      aiConfig({ elevenlabsApiKey: 'xi-test', voiceReplyMode: 'text' }),
    )
    await dispatchInboundToAiReply(ARGS)
    expect(h.synthesizeSpeech).not.toHaveBeenCalled()
    expect(h.engineSendMedia).not.toHaveBeenCalled()
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'Hello!' }),
    )
  })

  it('sends text for a voice note when mode is text', async () => {
    h.loadAiConfig.mockResolvedValue(
      aiConfig({ elevenlabsApiKey: 'xi-test', voiceReplyMode: 'text' }),
    )
    await dispatchInboundToAiReply({ ...ARGS, inboundContentType: 'audio' })
    expect(h.synthesizeSpeech).not.toHaveBeenCalled()
    expect(h.engineSendMedia).not.toHaveBeenCalled()
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'Hello!' }),
    )
  })

  it('replies in voice on inbound audio when full-agent is on even if mode is text', async () => {
    h.loadAiConfig.mockResolvedValue(
      aiConfig({
        fullAgentEnabled: true,
        elevenlabsApiKey: 'xi-test',
        voiceReplyMode: 'text',
      }),
    )
    await dispatchInboundToAiReply({ ...ARGS, inboundContentType: 'audio' })
    expect(h.synthesizeSpeech).toHaveBeenCalledWith(
      expect.objectContaining({
        text: 'Hello!',
        whatsapp: true,
      }),
    )
    expect(h.engineSendMedia).toHaveBeenCalledWith(
      expect.objectContaining({ voice: true }),
    )
  })

  it('falls back to text when full-agent inbound voice TTS fails', async () => {
    h.loadAiConfig.mockResolvedValue(
      aiConfig({
        fullAgentEnabled: true,
        elevenlabsApiKey: 'xi-test',
        voiceReplyMode: 'text',
      }),
    )
    h.synthesizeSpeech.mockRejectedValue(new Error('tts down'))
    await dispatchInboundToAiReply({ ...ARGS, inboundContentType: 'audio' })
    expect(h.engineSendMedia).not.toHaveBeenCalled()
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'Hello!' }),
    )
  })

  it('does not speak website links in the voice note', async () => {
    h.loadAiConfig.mockResolvedValue(
      aiConfig({ elevenlabsApiKey: 'xi-test', voiceReplyMode: 'both' }),
    )
    h.generateReply.mockResolvedValue({
      text: 'This looks like our Red Bag. Buy now: https://shop.example/cart/99:1?checkout',
      handoff: false,
    })
    await dispatchInboundToAiReply(ARGS)
    expect(h.synthesizeSpeech).toHaveBeenCalledWith(
      expect.objectContaining({
        text: 'This looks like our Red Bag.',
        whatsapp: true,
      }),
    )
    expect(h.engineSendMedia).toHaveBeenCalledWith(
      expect.objectContaining({
        voice: true,
        contentText:
          'This looks like our Red Bag. Buy now: https://shop.example/cart/99:1?checkout',
      }),
    )
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({
        text: 'This looks like our Red Bag. Buy now: https://shop.example/cart/99:1?checkout',
      }),
    )
  })

  it('skips TTS and sends text when the reply is only a URL', async () => {
    h.loadAiConfig.mockResolvedValue(
      aiConfig({ elevenlabsApiKey: 'xi-test', voiceReplyMode: 'audio' }),
    )
    h.generateReply.mockResolvedValue({
      text: 'https://shop.example/products/red-bag',
      handoff: false,
    })
    await dispatchInboundToAiReply(ARGS)
    expect(h.synthesizeSpeech).not.toHaveBeenCalled()
    expect(h.engineSendMedia).not.toHaveBeenCalled()
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({
        text: 'https://shop.example/products/red-bag',
      }),
    )
  })

  it('sends a voice note only when mode is audio', async () => {
    h.loadAiConfig.mockResolvedValue(
      aiConfig({ elevenlabsApiKey: 'xi-test', voiceReplyMode: 'audio' }),
    )
    await dispatchInboundToAiReply(ARGS)
    expect(h.engineSendMedia).toHaveBeenCalledWith(
      expect.objectContaining({ voice: true }),
    )
    expect(h.engineSendText).not.toHaveBeenCalled()
  })

  it('sends text only when mode is same and inbound is text', async () => {
    h.loadAiConfig.mockResolvedValue(
      aiConfig({ elevenlabsApiKey: 'xi-test', voiceReplyMode: 'same' }),
    )
    await dispatchInboundToAiReply(ARGS)
    expect(h.synthesizeSpeech).not.toHaveBeenCalled()
    expect(h.engineSendMedia).not.toHaveBeenCalled()
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'Hello!' }),
    )
  })

  it('falls back to text when audio is requested but no speech key is set', async () => {
    h.loadAiConfig.mockResolvedValue(aiConfig({ voiceReplyMode: 'audio' }))
    await dispatchInboundToAiReply({ ...ARGS, inboundContentType: 'audio' })
    expect(h.synthesizeSpeech).not.toHaveBeenCalled()
    expect(h.engineSendMedia).not.toHaveBeenCalled()
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'Hello!' }),
    )
  })

  it('still speaks on a voice note when a text automation exists', async () => {
    h.state.autoResponders = [{ id: 'auto-1' }]
    h.loadAiConfig.mockResolvedValue(aiConfig({ elevenlabsApiKey: 'xi-test' }))
    await dispatchInboundToAiReply({ ...ARGS, inboundContentType: 'audio' })
    expect(h.engineSendMedia).toHaveBeenCalled()
    expect(h.engineSendText).not.toHaveBeenCalled()
  })

  it('ignores text automations when full-agent mode is on', async () => {
    h.state.autoResponders = [{ id: 'auto-1' }]
    h.loadAiConfig.mockResolvedValue(aiConfig({ fullAgentEnabled: true }))
    await dispatchInboundToAiReply(ARGS)
    expect(h.engineSendText).toHaveBeenCalled()
  })
})

describe('dispatchInboundToAiReply — typing indicator', () => {
  it('shows typing before generate when enabled and a Meta id is present', async () => {
    await dispatchInboundToAiReply({
      ...ARGS,
      inboundMetaMessageId: 'wamid.inbound',
    })
    expect(h.engineSendTypingIndicator).toHaveBeenCalledWith({
      accountId: 'acct-1',
      inboundMessageId: 'wamid.inbound',
    })
    expect(h.engineSendTypingIndicator.mock.invocationCallOrder[0]).toBeLessThan(
      h.generateReply.mock.invocationCallOrder[0],
    )
    expect(h.engineSendText).toHaveBeenCalled()
  })

  it('skips typing when the toggle is off', async () => {
    h.loadAiConfig.mockResolvedValue(
      aiConfig({ typingIndicatorEnabled: false }),
    )
    await dispatchInboundToAiReply({
      ...ARGS,
      inboundMetaMessageId: 'wamid.inbound',
    })
    expect(h.engineSendTypingIndicator).not.toHaveBeenCalled()
    expect(h.engineSendText).toHaveBeenCalled()
  })

  it('skips typing when no inbound Meta id is provided', async () => {
    await dispatchInboundToAiReply(ARGS)
    expect(h.engineSendTypingIndicator).not.toHaveBeenCalled()
  })

  it('does not show typing when a human owns the thread', async () => {
    h.state.conv = {
      assigned_agent_id: 'agent-9',
      ai_autoreply_disabled: false,
      ai_reply_count: 0,
    }
    await dispatchInboundToAiReply({
      ...ARGS,
      inboundMetaMessageId: 'wamid.inbound',
    })
    expect(h.engineSendTypingIndicator).not.toHaveBeenCalled()
    expect(h.generateReply).not.toHaveBeenCalled()
  })
})

describe('dispatchInboundToAiReply — OpenAI Realtime voice', () => {
  it('uses the tool loop for voice notes so catalog search stays available', async () => {
    h.loadAiConfig.mockResolvedValue(
      aiConfig({
        realtimeVoiceEnabled: true,
        realtimeVoice: 'alloy',
        ttsEnabled: true,
        voiceReplyMode: 'audio',
      }),
    )
    await dispatchInboundToAiReply(ARGS)
    expect(h.realtimeTurn).not.toHaveBeenCalled()
    expect(h.generateReply).toHaveBeenCalledWith(
      expect.objectContaining({
        tools: expect.arrayContaining([
          expect.objectContaining({ name: 'search_products' }),
        ]),
      }),
    )
  })

  it('falls back to ElevenLabs TTS when generation needs speech', async () => {
    h.loadAiConfig.mockResolvedValue(
      aiConfig({
        realtimeVoiceEnabled: true,
        ttsEnabled: true,
        elevenlabsApiKey: 'xi-test',
        voiceReplyMode: 'audio',
      }),
    )
    await dispatchInboundToAiReply(ARGS)
    expect(h.generateReply).toHaveBeenCalled()
    expect(h.synthesizeSpeech).toHaveBeenCalled()
    expect(h.engineSendMedia).toHaveBeenCalledWith(
      expect.objectContaining({ voice: true }),
    )
  })

  it('does not pause the thread on Realtime handoff when full-agent is on', async () => {
    h.loadAiConfig.mockResolvedValue(
      aiConfig({
        realtimeVoiceEnabled: true,
        fullAgentEnabled: true,
        ttsEnabled: true,
        voiceReplyMode: 'audio',
      }),
    )
    await dispatchInboundToAiReply(ARGS)
    expect(h.state.updatePayload).toBeNull()
    expect(h.generateReply).toHaveBeenCalled()
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'Hello!' }),
    )
  })

  it('skips Realtime when mode is same and inbound is text', async () => {
    h.loadAiConfig.mockResolvedValue(
      aiConfig({
        realtimeVoiceEnabled: true,
        realtimeVoice: 'alloy',
        ttsEnabled: true,
        voiceReplyMode: 'same',
      }),
    )
    await dispatchInboundToAiReply(ARGS)
    expect(h.realtimeTurn).not.toHaveBeenCalled()
    expect(h.generateReply).toHaveBeenCalled()
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'Hello!' }),
    )
    expect(h.engineSendMedia).not.toHaveBeenCalled()
  })

  it('sends generated audio and text when mode is both', async () => {
    h.loadAiConfig.mockResolvedValue(
      aiConfig({
        realtimeVoiceEnabled: true,
        realtimeVoice: 'alloy',
        ttsEnabled: true,
        elevenlabsApiKey: 'xi-test',
        voiceReplyMode: 'both',
      }),
    )
    await dispatchInboundToAiReply(ARGS)
    expect(h.realtimeTurn).not.toHaveBeenCalled()
    expect(h.generateReply).toHaveBeenCalled()
    expect(h.engineSendMedia).toHaveBeenCalledWith(
      expect.objectContaining({ voice: true }),
    )
    expect(h.engineSendText).toHaveBeenCalled()
  })

  it('skips Realtime and passes Shopify tools when the store is connected', async () => {
    h.loadAiConfig.mockResolvedValue(
      aiConfig({
        realtimeVoiceEnabled: true,
        ttsEnabled: true,
        voiceReplyMode: 'audio',
      }),
    )
    h.loadShopifyConfig.mockResolvedValue({
      accountId: 'acct-1',
      shopDomain: 'acme.myshopify.com',
      accessToken: 'shpat_test',
      isActive: true,
      shopName: 'Acme',
      primaryDomain: 'https://shop.example',
      currency: 'USD',
      metaCatalogId: null,
      lastVerifiedAt: null,
      lastCatalogSyncAt: null,
      catalogProductCount: 0,
    })
    await dispatchInboundToAiReply(ARGS)
    expect(h.realtimeTurn).not.toHaveBeenCalled()
    expect(h.generateReply).toHaveBeenCalledWith(
      expect.objectContaining({
        tools: expect.arrayContaining([
          expect.objectContaining({ name: 'search_products' }),
        ]),
      }),
    )
    expect(h.engineSendText).toHaveBeenCalled()
  })

  it('sends a product image when Shopify tools return a card', async () => {
    h.loadShopifyConfig.mockResolvedValue({
      accountId: 'acct-1',
      shopDomain: 'acme.myshopify.com',
      accessToken: 'shpat_test',
      isActive: true,
      shopName: 'Acme',
      primaryDomain: 'https://shop.example',
      currency: 'USD',
      metaCatalogId: null,
      lastVerifiedAt: null,
      lastCatalogSyncAt: null,
      catalogProductCount: 2,
    })
    h.executeShopifyTool.mockResolvedValue({
      json: JSON.stringify({ products: [] }),
      cards: [
        {
          title: 'Red Bag',
          imageUrl: 'https://cdn.example/bag.jpg',
          productUrl: 'https://shop.example/products/red-bag',
          cartUrl: 'https://shop.example/cart/99:1',
          checkoutUrl: 'https://shop.example/cart/99:1?checkout',
          inStock: true,
          caption:
            'Red Bag\n49 USD\nStock in\nView: https://shop.example/products/red-bag',
        },
      ],
    })
    h.generateReply.mockImplementation(async (args: { executeTool?: (name: string, args: Record<string, unknown>) => unknown }) => {
      if (args.executeTool) {
        await args.executeTool('match_product_from_photo', {
          description: 'red leather bag',
        })
      }
      return {
        text: 'This looks like our Red Bag. Buy now: https://shop.example/cart/99:1?checkout',
        handoff: false,
      }
    })
    await dispatchInboundToAiReply({ ...ARGS, inboundContentType: 'image' })
    expect(
      h.engineSendMedia.mock.calls.filter((c) => c[0].kind === 'image'),
    ).toHaveLength(0)
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({
        text: expect.not.stringContaining(
          'https://shop.example/cart/99:1?checkout',
        ),
      }),
    )
    expect(h.engineSendCtaUrl).toHaveBeenCalledWith(
      expect.objectContaining({
        displayText: 'Checkout NOW',
        url: 'https://shop.example/cart/99:1?checkout',
        headerImageUrl: 'https://cdn.example/bag.jpg',
        bodyText:
          'Red Bag\n49 USD\nStock in\nView: https://shop.example/products/red-bag',
      }),
    )
  })


  it('sends a View product button when the store uses product links', async () => {
    h.loadShopifyConfig.mockResolvedValue({
      accountId: 'acct-1',
      shopDomain: 'acme.myshopify.com',
      accessToken: 'shpat_test',
      isActive: true,
      shopName: 'Acme',
      primaryDomain: 'https://shop.example',
      currency: 'USD',
      metaCatalogId: null,
      lastVerifiedAt: null,
      lastCatalogSyncAt: null,
      catalogProductCount: 2,
      productCardButton: 'product',
    })
    h.executeShopifyTool.mockResolvedValue({
      json: JSON.stringify({ products: [] }),
      cards: [
        {
          title: 'Red Bag',
          imageUrl: 'https://cdn.example/bag.jpg',
          productUrl: 'https://shop.example/products/red-bag',
          cartUrl: 'https://shop.example/cart/99:1',
          checkoutUrl: 'https://shop.example/cart/99:1?checkout',
          inStock: true,
          caption:
            'Red Bag\n49 USD\nStock in\nView: https://shop.example/products/red-bag',
        },
      ],
    })
    h.generateReply.mockImplementation(async (args: { executeTool?: (name: string, args: Record<string, unknown>) => unknown }) => {
      if (args.executeTool) {
        await args.executeTool('match_product_from_photo', {
          description: 'red leather bag',
        })
      }
      return {
        text: 'This looks like our Red Bag.',
        handoff: false,
      }
    })
    await dispatchInboundToAiReply({ ...ARGS, inboundContentType: 'image' })
    expect(h.engineSendCtaUrl).toHaveBeenCalledWith(
      expect.objectContaining({
        displayText: 'View product',
        url: 'https://shop.example/products/red-bag',
        headerImageUrl: 'https://cdn.example/bag.jpg',
      }),
    )
  })

  it('sends a Track order card when Shopify order tools return one', async () => {
    h.loadShopifyConfig.mockResolvedValue({
      accountId: 'acct-1',
      shopDomain: 'acme.myshopify.com',
      accessToken: 'shpat_test',
      isActive: true,
      shopName: 'Acme',
      primaryDomain: 'https://shop.example',
      currency: 'INR',
      metaCatalogId: null,
      lastVerifiedAt: null,
      lastCatalogSyncAt: null,
      catalogProductCount: 2,
    })
    h.executeShopifyTool.mockResolvedValue({
      json: JSON.stringify({ orders: [{ name: '#1001' }] }),
      cards: [],
      orderCards: [
        {
          orderName: '#1001',
          bodyText:
            'Name: Priya\nPhone: +91 88487 72371\nOrder: #1001\n1 × Red Tote — ₹2,499\nTotal: ₹2,499',
          buttonLabel: 'Track order',
          url: 'https://track.example/1Z999',
        },
      ],
    })
    h.generateReply.mockImplementation(async (args: { executeTool?: (name: string, args: Record<string, unknown>) => unknown }) => {
      if (args.executeTool) {
        await args.executeTool('get_order_tracking', { order_name: '#1001' })
      }
      return {
        text: 'Here is order #1001. Track order: https://track.example/1Z999',
        handoff: false,
      }
    })
    await dispatchInboundToAiReply(ARGS)
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({
        text: expect.not.stringContaining('https://track.example/1Z999'),
      }),
    )
    expect(h.engineSendCtaUrl).toHaveBeenCalledWith(
      expect.objectContaining({
        displayText: 'Track order',
        url: 'https://track.example/1Z999',
        bodyText: expect.stringContaining('Order: #1001'),
      }),
    )
  })

  it('sends Checkout after each in-stock product image', async () => {
    h.loadShopifyConfig.mockResolvedValue({
      accountId: 'acct-1',
      shopDomain: 'acme.myshopify.com',
      accessToken: 'shpat_test',
      isActive: true,
      shopName: 'Acme',
      primaryDomain: 'https://shop.example',
      currency: 'USD',
      metaCatalogId: null,
      lastVerifiedAt: null,
      lastCatalogSyncAt: null,
      catalogProductCount: 2,
    })
    h.executeShopifyTool.mockResolvedValue({
      json: JSON.stringify({ products: [] }),
      cards: [
        {
          title: 'Red Bag',
          imageUrl: 'https://cdn.example/bag.jpg',
          productUrl: 'https://shop.example/products/red-bag',
          cartUrl: null,
          checkoutUrl: 'https://shop.example/cart/99:1?checkout',
          inStock: true,
          caption:
            'Red Bag\n49 USD\nStock in\nView: https://shop.example/products/red-bag',
        },
        {
          title: 'Blue Hat',
          imageUrl: 'https://cdn.example/hat.jpg',
          productUrl: 'https://shop.example/products/blue-hat',
          cartUrl: null,
          checkoutUrl: 'https://shop.example/cart/88:1?checkout',
          inStock: true,
          caption:
            'Blue Hat\n19 USD\nStock in\nView: https://shop.example/products/blue-hat',
        },
      ],
    })
    h.generateReply.mockImplementation(async (args: { executeTool?: (name: string, args: Record<string, unknown>) => unknown }) => {
      if (args.executeTool) {
        await args.executeTool('search_products', { query: 'bag hat' })
      }
      return {
        text: 'Here: https://shop.example/cart/99:1?checkout and https://shop.example/cart/88:1?checkout',
        handoff: false,
      }
    })
    await dispatchInboundToAiReply(ARGS)

    expect(
      h.engineSendMedia.mock.calls.filter((c) => c[0].kind === 'image'),
    ).toHaveLength(0)
    expect(h.engineSendCtaUrl).toHaveBeenCalledTimes(2)
    expect(h.engineSendCtaUrl).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        url: 'https://shop.example/cart/99:1?checkout',
        headerImageUrl: 'https://cdn.example/bag.jpg',
        bodyText:
          'Red Bag\n49 USD\nStock in\nView: https://shop.example/products/red-bag',
      }),
    )
    expect(h.engineSendCtaUrl).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        url: 'https://shop.example/cart/88:1?checkout',
        headerImageUrl: 'https://cdn.example/hat.jpg',
        bodyText:
          'Blue Hat\n19 USD\nStock in\nView: https://shop.example/products/blue-hat',
      }),
    )
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({
        text: expect.not.stringContaining(
          'https://shop.example/cart/99:1?checkout',
        ),
      }),
    )
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({
        text: expect.not.stringContaining(
          'https://shop.example/cart/88:1?checkout',
        ),
      }),
    )
  })

  it('sends the photo without Checkout when the item is out of stock', async () => {
    h.loadShopifyConfig.mockResolvedValue({
      accountId: 'acct-1',
      shopDomain: 'acme.myshopify.com',
      accessToken: 'shpat_test',
      isActive: true,
      shopName: 'Acme',
      primaryDomain: 'https://shop.example',
      currency: 'USD',
      metaCatalogId: null,
      lastVerifiedAt: null,
      lastCatalogSyncAt: null,
      catalogProductCount: 2,
    })
    h.executeShopifyTool.mockResolvedValue({
      json: JSON.stringify({ products: [] }),
      cards: [
        {
          title: 'Red Bag',
          imageUrl: 'https://cdn.example/bag.jpg',
          productUrl: 'https://shop.example/products/red-bag',
          cartUrl: null,
          checkoutUrl: 'https://shop.example/cart/99:1?checkout',
          inStock: false,
          caption:
            'Red Bag\n49 USD\nStock out\nView: https://shop.example/products/red-bag',
        },
      ],
    })
    h.generateReply.mockImplementation(async (args: { executeTool?: (name: string, args: Record<string, unknown>) => unknown }) => {
      if (args.executeTool) {
        await args.executeTool('search_products', { query: 'red bag' })
      }
      return {
        text: 'This looks like our Red Bag. Buy now: https://shop.example/cart/99:1?checkout',
        handoff: false,
      }
    })
    await dispatchInboundToAiReply(ARGS)
    expect(h.engineSendMedia).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'image',
        link: 'https://cdn.example/bag.jpg',
        caption: expect.stringContaining('Stock out'),
      }),
    )
    expect(h.engineSendCtaUrl).not.toHaveBeenCalled()
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({
        text: expect.not.stringContaining(
          'https://shop.example/cart/99:1?checkout',
        ),
      }),
    )
  })

  it('does not invent a SKU when the photo does not match', async () => {
    h.loadShopifyConfig.mockResolvedValue({
      accountId: 'acct-1',
      shopDomain: 'acme.myshopify.com',
      accessToken: 'shpat_test',
      isActive: true,
      shopName: 'Acme',
      primaryDomain: 'https://shop.example',
      currency: 'USD',
      metaCatalogId: null,
      lastVerifiedAt: null,
      lastCatalogSyncAt: null,
      catalogProductCount: 2,
    })
    h.executeShopifyTool.mockResolvedValue({
      json: JSON.stringify({
        products: [],
        note: 'No matching products in the Shopify catalog. Do not invent items.',
      }),
      cards: [],
    })
    h.generateReply.mockImplementation(async (args: { executeTool?: (name: string, args: Record<string, unknown>) => unknown }) => {
      if (args.executeTool) {
        await args.executeTool('match_product_from_photo', {
          description: 'blurry unknown object',
        })
      }
      return {
        text: 'I could not find that product. Send a closer photo or the product name.',
        handoff: false,
      }
    })
    await dispatchInboundToAiReply({ ...ARGS, inboundContentType: 'image' })
    expect(h.engineSendMedia).not.toHaveBeenCalled()
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({
        text: expect.stringMatching(/could not find/i),
      }),
    )
    expect(h.engineSendText.mock.calls[0][0].text).not.toMatch(/BAG-RED|SKU-|#1001/)
    expect(h.engineSendCtaUrl).not.toHaveBeenCalled()
  })
})

describe('dispatchInboundToAiReply — product card Show more', () => {
  const shopifyRow = {
    accountId: 'acct-1',
    shopDomain: 'acme.myshopify.com',
    accessToken: 'shpat_test',
    isActive: true,
    shopName: 'Acme',
    primaryDomain: 'https://shop.example',
    currency: 'USD',
    metaCatalogId: null,
    lastVerifiedAt: null,
    lastCatalogSyncAt: null,
    catalogProductCount: 50,
  }

  function recCard(n: number) {
    return {
      title: `Item ${n}`,
      imageUrl: `https://cdn.example/${n}.jpg`,
      productUrl: `https://shop.example/products/item-${n}`,
      cartUrl: null,
      checkoutUrl: `https://shop.example/cart/${n}:1?checkout`,
      inStock: true,
      caption: `Item ${n}\nStock in\nView: https://shop.example/products/item-${n}`,
      handle: `item-${n}`,
    }
  }

  it('sends 10 cards and a Show more button when more than 10 remain', async () => {
    h.loadShopifyConfig.mockResolvedValue(shopifyRow)
    const cards = Array.from({ length: 25 }, (_, i) => recCard(i + 1))
    h.executeShopifyTool.mockResolvedValue({
      json: JSON.stringify({ products: [] }),
      cards,
    })
    h.generateReply.mockImplementation(async (args: { executeTool?: (name: string, args: Record<string, unknown>) => unknown }) => {
      if (args.executeTool) await args.executeTool('search_products', { query: 'saree' })
      return { text: 'Here are some sarees.', handoff: false }
    })

    await dispatchInboundToAiReply(ARGS)

    expect(h.engineSendCtaUrl).toHaveBeenCalledTimes(10)
    expect(h.engineSendCtaUrl.mock.calls[0][0].url).toContain('/1:1')
    expect(h.engineSendCtaUrl.mock.calls[9][0].url).toContain('/10:1')
    expect(h.persistCatalogCardQueue).toHaveBeenCalledWith(
      expect.anything(),
      ARGS.accountId,
      ARGS.contactId,
      ARGS.conversationId,
      expect.arrayContaining([expect.objectContaining({ title: 'Item 11' })]),
    )
    expect(h.state.catalogQueue).toHaveLength(15)
    expect(h.engineSendInteractiveButtons).toHaveBeenCalledWith(
      expect.objectContaining({
        bodyText: 'Here are some sarees.',
        buttons: [{ id: 'wacrm:show_more', title: 'Show more' }],
      }),
    )
    expect(h.state.updatePayload?.ai_product_focus).toBeUndefined()
  })

  it('sends the next 10 on Show more without generateReply or tools', async () => {
    h.loadShopifyConfig.mockResolvedValue(shopifyRow)
    h.state.catalogQueue = Array.from({ length: 15 }, (_, i) => recCard(i + 11))
    h.buildConversationContext.mockResolvedValue([
      {
        role: 'user',
        content: '[Customer tapped "Show more" (action: wacrm:show_more)]',
      },
    ])

    await dispatchInboundToAiReply(ARGS)

    expect(h.generateReply).not.toHaveBeenCalled()
    expect(h.executeShopifyTool).not.toHaveBeenCalled()
    expect(h.engineSendCtaUrl).toHaveBeenCalledTimes(10)
    expect(h.engineSendCtaUrl.mock.calls[0][0].url).toContain('/11:1')
    expect(h.state.catalogQueue).toHaveLength(5)
    expect(h.engineSendInteractiveButtons).toHaveBeenCalledWith(
      expect.objectContaining({
        bodyText: 'Here are more products.',
        buttons: [{ id: 'wacrm:show_more', title: 'Show more' }],
      }),
    )
    expect(h.state.updatePayload).toBeNull()
  })

  it('omits Show more and clears the queue on the last page', async () => {
    h.loadShopifyConfig.mockResolvedValue(shopifyRow)
    h.state.catalogQueue = Array.from({ length: 5 }, (_, i) => recCard(i + 21))
    h.buildConversationContext.mockResolvedValue([
      {
        role: 'user',
        content: '[Customer tapped "Show more" (action: wacrm:show_more)]',
      },
    ])

    await dispatchInboundToAiReply(ARGS)

    expect(h.generateReply).not.toHaveBeenCalled()
    expect(h.engineSendCtaUrl).toHaveBeenCalledTimes(5)
    expect(h.state.catalogQueue).toEqual([])
    expect(h.engineSendInteractiveButtons).not.toHaveBeenCalled()
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'Here are more products.' }),
    )
  })

  it('replaces a leftover queue when a new search returns cards', async () => {
    h.loadShopifyConfig.mockResolvedValue(shopifyRow)
    h.state.catalogQueue = Array.from({ length: 15 }, (_, i) => recCard(i + 11))
    const cards = Array.from({ length: 12 }, (_, i) => recCard(i + 100))
    h.executeShopifyTool.mockResolvedValue({
      json: JSON.stringify({ products: [] }),
      cards,
    })
    h.generateReply.mockImplementation(async (args: { executeTool?: (name: string, args: Record<string, unknown>) => unknown }) => {
      if (args.executeTool) await args.executeTool('search_products', { query: 'bags' })
      return { text: 'Here are bags.', handoff: false }
    })

    await dispatchInboundToAiReply(ARGS)

    expect(h.engineSendCtaUrl).toHaveBeenCalledTimes(10)
    expect(h.state.catalogQueue).toHaveLength(2)
    expect(h.state.catalogQueue[0]).toEqual(expect.objectContaining({ title: 'Item 110' }))
  })

  it('does not call generateReply when Show more is tapped with an empty queue', async () => {
    h.loadShopifyConfig.mockResolvedValue(shopifyRow)
    h.buildConversationContext.mockResolvedValue([
      {
        role: 'user',
        content: '[Customer tapped "Show more" (action: wacrm:show_more)]',
      },
    ])

    await dispatchInboundToAiReply(ARGS)

    expect(h.generateReply).not.toHaveBeenCalled()
    expect(h.engineSendCtaUrl).not.toHaveBeenCalled()
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({ text: "That's all for now." }),
    )
    expect(h.state.updatePayload).toBeNull()
  })
})

describe('dispatchInboundToAiReply — vision photo match', () => {
  const shopifyRow = {
    accountId: 'acct-1',
    shopDomain: 'acme.myshopify.com',
    accessToken: 'shpat_test',
    isActive: true,
    shopName: 'Acme',
    primaryDomain: 'https://shop.example',
    currency: 'USD',
    metaCatalogId: null,
    lastVerifiedAt: null,
    lastCatalogSyncAt: null,
    catalogProductCount: 2,
  }

  it('matches catalog and sends product cards without the LLM calling a tool', async () => {
    h.loadAiConfig.mockResolvedValue(aiConfig({ fullAgentEnabled: true }))
    h.loadShopifyConfig.mockResolvedValue(shopifyRow)
    h.matchProductsFromPhoto.mockResolvedValue([
      {
        id: 'gid://shopify/Product/1',
        handle: 'red-bag',
        title: 'Red Bag',
        description: 'Leather tote',
        imageUrl: 'https://cdn.example/bag.jpg',
        productUrl: 'https://shop.example/products/red-bag',
        cartUrl: 'https://shop.example/cart/99:1',
        checkoutUrl: 'https://shop.example/cart/99:1?checkout',
        priceMin: '49',
        priceMax: '49',
        currency: 'USD',
        variants: [
          {
            id: 'gid://shopify/ProductVariant/9',
            variantId: '99',
            title: 'Small',
            sku: 'BAG-S',
            price: '49',
            compareAtPrice: null,
            available: true,
            options: [
              { name: 'Color', value: 'Red' },
              { name: 'Size', value: 'S' },
            ],
          },
          {
            id: 'gid://shopify/ProductVariant/10',
            variantId: '100',
            title: 'Large',
            sku: 'BAG-L',
            price: '49',
            compareAtPrice: null,
            available: false,
            options: [
              { name: 'Color', value: 'Blue' },
              { name: 'Size', value: 'L' },
            ],
          },
        ],
      },
    ])
    h.generateReply.mockResolvedValue({
      text: 'This looks like our Red Bag. Buy now: https://shop.example/cart/99:1?checkout',
      handoff: false,
    })

    await dispatchInboundToAiReply({ ...ARGS, inboundContentType: 'image' })

    expect(h.matchProductsFromPhoto).toHaveBeenCalled()
    expect(h.executeShopifyTool).not.toHaveBeenCalled()
    expect(h.generateReply.mock.calls[0][0].systemPrompt).toMatch(
      /Vision already matched this photo/,
    )
    expect(
      h.engineSendMedia.mock.calls.filter((c) => c[0].kind === 'image'),
    ).toHaveLength(0)
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({
        text: expect.not.stringContaining(
          'https://shop.example/cart/99:1?checkout',
        ),
      }),
    )
    expect(h.engineSendCtaUrl).toHaveBeenCalledWith(
      expect.objectContaining({
        displayText: 'Checkout NOW',
        url: 'https://shop.example/cart/99:1?checkout',
        headerImageUrl: 'https://cdn.example/bag.jpg',
        bodyText: expect.stringMatching(
          /Red Bag[\s\S]*Stock in[\s\S]*Variants: S[\s\S]*Color: Red[\s\S]*View:/,
        ),
      }),
    )
  })

  it('does not skip photo matching when the LLM would not call a tool', async () => {
    h.loadShopifyConfig.mockResolvedValue(shopifyRow)
    h.matchProductsFromPhoto.mockResolvedValue([])
    h.generateReply.mockResolvedValue({
      text: 'I could not find that product. Send a closer photo.',
      handoff: false,
    })
    await dispatchInboundToAiReply({ ...ARGS, inboundContentType: 'image' })
    expect(h.matchProductsFromPhoto).toHaveBeenCalled()
    expect(h.generateReply.mock.calls[0][0].systemPrompt).toMatch(/found no matching products/)
    expect(h.engineSendMedia).not.toHaveBeenCalled()
  })

  it('does not send extra search_products cards on an image turn', async () => {
    h.loadShopifyConfig.mockResolvedValue(shopifyRow)
    h.matchProductsFromPhoto.mockResolvedValue([
      {
        id: 'gid://shopify/Product/1',
        handle: 'red-bag',
        title: 'Red Bag',
        description: 'Leather tote',
        imageUrl: 'https://cdn.example/bag.jpg',
        productUrl: 'https://shop.example/products/red-bag',
        cartUrl: null,
        checkoutUrl: 'https://shop.example/cart/99:1?checkout',
        priceMin: '49',
        priceMax: '49',
        currency: 'USD',
        variants: [],
      },
    ])
    h.executeShopifyTool.mockResolvedValue({
      json: '{}',
      cards: [
        {
          title: 'Unrelated Mug',
          imageUrl: 'https://cdn.example/mug.jpg',
          productUrl: 'https://shop.example/products/mug',
          cartUrl: null,
          checkoutUrl: null,
          inStock: false,
          caption: 'Unrelated Mug\nStock out',
        },
      ],
    })
    h.generateReply.mockImplementation(async (args: { executeTool?: (name: string, args: Record<string, unknown>) => unknown }) => {
      if (args.executeTool) {
        await args.executeTool('search_products', { query: 'new arrivals' })
      }
      return { text: 'This looks like our Red Bag.', handoff: false }
    })

    await dispatchInboundToAiReply({ ...ARGS, inboundContentType: 'image' })

    const imageSends = h.engineSendMedia.mock.calls.filter(
      (c) => c[0].kind === 'image',
    )
    expect(imageSends).toHaveLength(0)
    expect(h.engineSendCtaUrl).toHaveBeenCalledTimes(1)
    expect(h.engineSendCtaUrl).toHaveBeenCalledWith(
      expect.objectContaining({
        headerImageUrl: 'https://cdn.example/bag.jpg',
      }),
    )
  })

  it('live-fetches a catalog image when the snapshot hit has none', async () => {
    h.loadShopifyConfig.mockResolvedValue(shopifyRow)
    h.matchProductsFromPhoto.mockResolvedValue([
      {
        id: 'gid://shopify/Product/1',
        handle: 'red-bag',
        title: 'Red Bag',
        description: 'Leather tote',
        imageUrl: null,
        productUrl: 'https://shop.example/products/red-bag',
        cartUrl: null,
        checkoutUrl: 'https://shop.example/cart/99:1?checkout',
        priceMin: '49',
        priceMax: '49',
        currency: 'USD',
        variants: [],
      },
    ])
    h.getProductLive.mockResolvedValue({
      id: 'gid://shopify/Product/1',
      handle: 'red-bag',
      title: 'Red Bag',
      description: 'Leather tote',
      imageUrl: 'https://cdn.example/live-bag.jpg',
      productUrl: 'https://shop.example/products/red-bag',
      cartUrl: null,
      checkoutUrl: null,
      priceMin: '49',
      priceMax: '49',
      currency: 'USD',
      variants: [],
    })
    h.generateReply.mockResolvedValue({
      text: 'This looks like our Red Bag.',
      handoff: false,
    })

    await dispatchInboundToAiReply({ ...ARGS, inboundContentType: 'image' })

    expect(h.getProductLive).toHaveBeenCalledWith(shopifyRow, 'gid://shopify/Product/1')
    expect(h.engineSendCtaUrl).toHaveBeenCalledWith(
      expect.objectContaining({
        headerImageUrl: 'https://cdn.example/live-bag.jpg',
        displayText: 'Checkout NOW',
      }),
    )
  })

  it('rehosts the catalog image when Meta rejects the CDN link', async () => {
    h.loadShopifyConfig.mockResolvedValue(shopifyRow)
    h.matchProductsFromPhoto.mockResolvedValue([
      {
        id: 'gid://shopify/Product/1',
        handle: 'red-bag',
        title: 'Red Bag',
        description: 'Leather tote',
        imageUrl: 'https://cdn.shopify.com/bag.jpg',
        productUrl: 'https://shop.example/products/red-bag',
        cartUrl: null,
        checkoutUrl: null,
        priceMin: '49',
        priceMax: '49',
        currency: 'USD',
        variants: [],
      },
    ])
    h.engineSendMedia
      .mockRejectedValueOnce(new Error('Meta could not fetch image'))
      .mockResolvedValue({ whatsapp_message_id: 'm-hosted' })
    h.rehostPublicImage.mockResolvedValue('https://cdn.example/hosted-bag.jpg')
    h.generateReply.mockResolvedValue({
      text: 'This looks like our Red Bag.',
      handoff: false,
    })

    await dispatchInboundToAiReply({ ...ARGS, inboundContentType: 'image' })

    expect(h.rehostPublicImage).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceUrl: 'https://cdn.shopify.com/bag.jpg',
      }),
    )
    expect(h.engineSendMedia).toHaveBeenLastCalledWith(
      expect.objectContaining({
        kind: 'image',
        link: 'https://cdn.example/hosted-bag.jpg',
      }),
    )
  })

  it('passes the inbound photo into catalog matching', async () => {
    h.loadShopifyConfig.mockResolvedValue(shopifyRow)
    await dispatchInboundToAiReply({
      ...ARGS,
      inboundContentType: 'image',
      inboundMediaUrl: 'https://cdn.example/customer.jpg',
      inboundMediaId: 'media-1',
      inboundAccessToken: 'wa-token',
    })
    expect(h.matchProductsFromPhoto).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        ...shopifyRow,
        productCardButton: 'checkout',
      }),
      'hi',
      expect.objectContaining({
        customerImageUrl: 'https://cdn.example/customer.jpg',
        customerMediaId: 'media-1',
        accessToken: 'wa-token',
        apiKey: 'sk-test',
      }),
    )
  })
})

describe('dispatchInboundToAiReply — cart offer', () => {
  const shopifyRow = {
    accountId: 'acct-1',
    shopDomain: 'acme.myshopify.com',
    accessToken: 'shpat_test',
    isActive: true,
    shopName: 'Acme',
    primaryDomain: 'https://shop.example',
    currency: 'USD',
    metaCatalogId: null,
    lastVerifiedAt: null,
    lastCatalogSyncAt: null,
    catalogProductCount: 2,
  }

  const POURNAMI = {
    id: 'gid://shopify/Product/1',
    handle: 'pournami-red',
    title: 'Pournami',
    description: '',
    imageUrl: 'https://cdn.example/p.jpg',
    productUrl: 'https://shop.example/products/pournami-red',
    cartUrl: 'https://shop.example/cart/11:1',
    checkoutUrl: 'https://shop.example/cart/11:1?checkout',
    priceMin: '499',
    priceMax: '699',
    currency: 'INR',
    variants: [
      {
        id: 'g11',
        variantId: '11',
        title: 'Red / M',
        sku: 'P-RED-M',
        price: '499',
        compareAtPrice: null,
        available: true,
        options: [
          { name: 'Color', value: 'Red' },
          { name: 'Size', value: 'M' },
        ],
      },
      {
        id: 'g12',
        variantId: '12',
        title: 'Red / L',
        sku: 'P-RED-L',
        price: '499',
        compareAtPrice: null,
        available: true,
        options: [
          { name: 'Color', value: 'Red' },
          { name: 'Size', value: 'L' },
        ],
      },
      {
        id: 'g13',
        variantId: '13',
        title: 'Blue / M',
        sku: 'P-BLU-M',
        price: '499',
        compareAtPrice: null,
        available: true,
        options: [
          { name: 'Color', value: 'Blue' },
          { name: 'Size', value: 'M' },
        ],
      },
      {
        id: 'g14',
        variantId: '14',
        title: 'Blue / L',
        sku: 'P-BLU-L',
        price: '499',
        compareAtPrice: null,
        available: false,
        options: [
          { name: 'Color', value: 'Blue' },
          { name: 'Size', value: 'L' },
        ],
      },
    ],
  }

  const POURNAMI_CARD = {
    title: 'Pournami',
    handle: 'pournami-red',
    imageUrl: 'https://cdn.example/p.jpg',
    productUrl: 'https://shop.example/products/pournami-red',
    cartUrl: 'https://shop.example/cart/11:1',
    checkoutUrl: 'https://shop.example/cart/11:1?checkout',
    inStock: true,
    caption: 'Pournami',
  }

  const offer = {
    items: [
      {
        variantId: '99',
        quantity: 1,
        title: 'Red Bag',
        price: '49 USD',
        imageUrl: 'https://cdn.example/bag.jpg',
      },
    ],
    cartUrl: 'https://shop.example/cart/99:1',
    checkoutUrl: 'https://shop.example/cart/99:1?checkout',
    summaryLines: ['Red Bag — 49 USD'],
  }

  it('sends summary buttons plus View cart and one aggregated Checkout NOW', async () => {
    h.loadAiConfig.mockResolvedValue(aiConfig({ fullAgentEnabled: true }))
    h.loadShopifyConfig.mockResolvedValue(shopifyRow)
    h.executeShopifyTool.mockResolvedValue({
      json: JSON.stringify({
        items: offer.items,
        cart_url: offer.cartUrl,
        checkout_url: offer.checkoutUrl,
      }),
      cards: [],
      cartOffer: offer,
    })
    h.generateReply.mockImplementation(async (args: { executeTool?: (name: string, args: Record<string, unknown>) => unknown }) => {
      if (args.executeTool) await args.executeTool('offer_cart', {})
      return {
        text: 'You asked for the red bag. Here is your cart.',
        handoff: false,
      }
    })

    await dispatchInboundToAiReply(ARGS)

    expect(h.engineSendInteractiveButtons).toHaveBeenCalledWith(
      expect.objectContaining({
        bodyText: 'You asked for the red bag. Here is your cart.',
        buttons: [
          { id: 'wacrm:confirm_order', title: 'Confirm order' },
          { id: 'wacrm:more_options', title: 'Check other options' },
        ],
      }),
    )
    expect(h.engineSendCtaUrl).toHaveBeenCalledTimes(2)
    expect(h.engineSendCtaUrl).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        displayText: 'View cart',
        url: 'https://shop.example/cart/99:1',
      }),
    )
    expect(h.engineSendCtaUrl).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        displayText: 'Checkout NOW',
        url: 'https://shop.example/cart/99:1?checkout',
      }),
    )
    expect(
      h.engineSendCtaUrl.mock.calls.some(
        (c) =>
          c[0].displayText === 'Checkout NOW' &&
          c[0].url === 'https://shop.example/cart/99:1?checkout' &&
          c[0].headerImageUrl === 'https://cdn.example/bag.jpg',
      ),
    ).toBe(true)
  })

  it('sends cart CTAs on Confirm order without a tool call', async () => {
    h.loadAiConfig.mockResolvedValue(aiConfig({ fullAgentEnabled: true }))
    h.loadShopifyConfig.mockResolvedValue(shopifyRow)
    h.buildConversationContext.mockResolvedValue([
      {
        role: 'user',
        content:
          '[Customer tapped "Confirm order" (action: wacrm:confirm_order)]',
      },
    ])
    h.resolveCartOfferItems.mockResolvedValue(offer.items)
    h.buildCartOffer.mockReturnValue(offer)
    h.generateReply.mockResolvedValue({
      text: 'Confirming your red bag.',
      handoff: false,
    })

    await dispatchInboundToAiReply(ARGS)

    expect(h.resolveCartOfferItems).toHaveBeenCalled()
    expect(h.engineSendInteractiveButtons).not.toHaveBeenCalled()
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'Confirming your red bag.' }),
    )
    expect(h.engineSendCtaUrl).toHaveBeenCalledTimes(2)
    expect(h.engineSendCtaUrl.mock.calls.map((c) => c[0].displayText)).toEqual([
      'View cart',
      'Checkout NOW',
    ])
  })

  it('does not send the cart bundle on Check other options', async () => {
    h.loadAiConfig.mockResolvedValue(aiConfig({ fullAgentEnabled: true }))
    h.loadShopifyConfig.mockResolvedValue(shopifyRow)
    h.buildConversationContext.mockResolvedValue([
      {
        role: 'user',
        content:
          '[Customer tapped "Check other options" (action: wacrm:more_options)]',
      },
    ])
    h.executeShopifyTool.mockResolvedValue({
      json: JSON.stringify({ products: [] }),
      cards: [
        {
          title: 'Blue Bag',
          imageUrl: 'https://cdn.example/blue.jpg',
          productUrl: 'https://shop.example/products/blue-bag',
          cartUrl: 'https://shop.example/cart/77:1',
          checkoutUrl: 'https://shop.example/cart/77:1?checkout',
          inStock: true,
          caption: 'Blue Bag\n39 USD\nStock in',
        },
      ],
      cartOffer: offer,
    })
    h.generateReply.mockImplementation(async (args: { executeTool?: (name: string, args: Record<string, unknown>) => unknown }) => {
      if (args.executeTool) await args.executeTool('search_products', { query: 'bag' })
      return { text: 'Here are other bags.', handoff: false }
    })

    await dispatchInboundToAiReply(ARGS)

    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'Here are other bags.' }),
    )
    expect(h.engineSendInteractiveButtons).not.toHaveBeenCalled()
    expect(
      h.engineSendCtaUrl.mock.calls.some((c) => c[0].displayText === 'View cart'),
    ).toBe(false)
    expect(h.engineSendCtaUrl).toHaveBeenCalledWith(
      expect.objectContaining({
        displayText: 'Checkout NOW',
        url: 'https://shop.example/cart/77:1?checkout',
      }),
    )
  })

  it('does not send CTAs when last-shown is empty', async () => {
    h.loadAiConfig.mockResolvedValue(aiConfig({ fullAgentEnabled: true }))
    h.loadShopifyConfig.mockResolvedValue(shopifyRow)
    h.buildConversationContext.mockResolvedValue([
      {
        role: 'user',
        content:
          '[Customer tapped "Confirm order" (action: wacrm:confirm_order)]',
      },
    ])
    h.resolveCartOfferItems.mockResolvedValue([])
    h.buildCartOffer.mockReturnValue(null)
    h.generateReply.mockResolvedValue({
      text: 'Tell me which product you want first.',
      handoff: false,
    })

    await dispatchInboundToAiReply(ARGS)

    expect(h.engineSendCtaUrl).not.toHaveBeenCalled()
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({
        text: 'Tell me which product you want first.',
      }),
    )
  })

  it('sends Shopify checkout cards when catalog id is set and the customer asks for products', async () => {
    h.loadAiConfig.mockResolvedValue(aiConfig({ fullAgentEnabled: true }))
    h.buildConversationContext.mockResolvedValue([
      { role: 'user', content: 'show me red bags' },
    ])
    h.loadShopifyConfig.mockResolvedValue({
      ...shopifyRow,
      metaCatalogId: '1234567890',
    })
    h.loadCommerceSettings.mockResolvedValue({
      metaCatalogId: '1234567890',
      metaCatalogAutoSync: true,
      lastMetaCatalogSyncAt: null,
      metaCatalogItemCount: 1,
      retailerIdSource: 'sku',
      waPaymentConfigurationName: 'razorpay_prod',
      razorpayKeyId: null,
      hasRazorpaySecret: false,
      hasRazorpayWebhookSecret: false,
      shipBeneficiary: null,
    })
    h.executeShopifyTool.mockResolvedValue({
      json: '{}',
      cards: [
        {
          title: 'Red Bag',
          imageUrl: 'https://cdn.example/bag.jpg',
          productUrl: 'https://shop.example/products/red-bag',
          cartUrl: 'https://shop.example/cart/99:1',
          checkoutUrl: 'https://shop.example/cart/99:1?checkout',
          inStock: true,
          caption: 'Red Bag',
          retailerId: 'BAG-RED',
        },
      ],
    })
    h.generateReply.mockImplementation(async (args: { executeTool?: (name: string, args: Record<string, unknown>) => unknown }) => {
      if (args.executeTool) await args.executeTool('search_products', { query: 'bag' })
      return { text: 'Here is the bag.', handoff: false }
    })

    await dispatchInboundToAiReply(ARGS)

    expect(h.engineSendCtaUrl).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://shop.example/cart/99:1?checkout',
        displayText: 'Checkout NOW',
      }),
    )
    expect(h.engineSendProduct).not.toHaveBeenCalled()
    expect(h.engineSendProductList).not.toHaveBeenCalled()
    expect(h.engineSendCatalogMessage).not.toHaveBeenCalled()
  })

  it('sends Shopify product cards and the WhatsApp catalog when the customer asks for catalog', async () => {
    h.loadAiConfig.mockResolvedValue(aiConfig({ fullAgentEnabled: true }))
    h.buildConversationContext.mockResolvedValue([
      { role: 'user', content: 'show catalog' },
    ])
    h.loadShopifyConfig.mockResolvedValue({
      ...shopifyRow,
      metaCatalogId: '1234567890',
    })
    h.loadCommerceSettings.mockResolvedValue({
      metaCatalogId: '1234567890',
      metaCatalogAutoSync: true,
      lastMetaCatalogSyncAt: null,
      metaCatalogItemCount: 1,
      retailerIdSource: 'sku',
      waPaymentConfigurationName: 'razorpay_prod',
      razorpayKeyId: null,
      hasRazorpaySecret: false,
      hasRazorpayWebhookSecret: false,
      shipBeneficiary: null,
    })
    const catalogCard = {
      title: 'Silk Saree',
      imageUrl: 'https://cdn.example/saree.jpg',
      productUrl: 'https://shop.example/products/saree',
      cartUrl: 'https://shop.example/cart/1:1',
      checkoutUrl: 'https://shop.example/cart/1:1?checkout',
      inStock: true,
      caption: 'Silk Saree',
      retailerId: 'SAREE-1',
    }
    h.executeShopifyTool.mockImplementation(async (_ctx: unknown, name: string) => {
      if (name === 'list_new_arrivals') {
        return { json: '{}', cards: [catalogCard] }
      }
      return { json: JSON.stringify({ sent: true }), cards: [], sendCatalog: true }
    })
    h.generateReply.mockImplementation(async (args: { executeTool?: (name: string, args: Record<string, unknown>) => unknown }) => {
      if (args.executeTool) await args.executeTool('send_whatsapp_catalog', {})
      return { text: 'Browse our catalog.', handoff: false }
    })

    await dispatchInboundToAiReply(ARGS)

    expect(h.executeShopifyTool).toHaveBeenCalledWith(
      expect.anything(),
      'list_new_arrivals',
      {},
    )
    expect(h.engineSendCtaUrl).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://shop.example/cart/1:1?checkout',
        displayText: 'Checkout NOW',
      }),
    )
    expect(h.engineSendCatalogMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        bodyText: 'Browse our catalog.',
        aiGenerated: true,
      }),
    )
    expect(h.engineSendProduct).not.toHaveBeenCalled()
    expect(h.engineSendProductList).not.toHaveBeenCalled()
  })

  it('opens WhatsApp Catalogue when the customer asks for the catalog', async () => {
    h.loadAiConfig.mockResolvedValue(aiConfig({ fullAgentEnabled: true }))
    h.buildConversationContext.mockResolvedValue([
      { role: 'user', content: 'show catalog' },
    ])
    h.loadShopifyConfig.mockResolvedValue({
      ...shopifyRow,
      metaCatalogId: '1234567890',
    })
    h.loadCommerceSettings.mockResolvedValue({
      metaCatalogId: '1234567890',
      metaCatalogAutoSync: true,
      lastMetaCatalogSyncAt: null,
      metaCatalogItemCount: 1,
      retailerIdSource: 'sku',
      waPaymentConfigurationName: 'razorpay_prod',
      razorpayKeyId: null,
      hasRazorpaySecret: false,
      hasRazorpayWebhookSecret: false,
      shipBeneficiary: null,
    })
    h.generateReply.mockImplementation(async (args: { executeTool?: (name: string, args: Record<string, unknown>) => unknown }) => {
      if (args.executeTool) await args.executeTool('send_whatsapp_catalog', {})
      return { text: 'Browse our catalog.', handoff: false }
    })

    await dispatchInboundToAiReply(ARGS)

    expect(h.engineSendCatalogMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        bodyText: 'Browse our catalog.',
        aiGenerated: true,
      }),
    )
    expect(h.engineSendProductList).not.toHaveBeenCalled()
  })

  it('sends Shopify product cards when the customer asks what products you have', async () => {
    h.loadAiConfig.mockResolvedValue(aiConfig({ fullAgentEnabled: true }))
    h.buildConversationContext.mockResolvedValue([
      { role: 'user', content: 'Endhokke products?' },
    ])
    h.loadShopifyConfig.mockResolvedValue({
      ...shopifyRow,
      metaCatalogId: '1234567890',
    })
    h.loadCommerceSettings.mockResolvedValue({
      metaCatalogId: '1234567890',
      metaCatalogAutoSync: true,
      lastMetaCatalogSyncAt: null,
      metaCatalogItemCount: 1,
      retailerIdSource: 'sku',
      waPaymentConfigurationName: 'razorpay_prod',
      razorpayKeyId: null,
      hasRazorpaySecret: false,
      hasRazorpayWebhookSecret: false,
      shipBeneficiary: null,
    })
    h.executeShopifyTool.mockResolvedValue({
      json: '{}',
      cards: [
        {
          title: 'Silk Saree',
          imageUrl: 'https://cdn.example/saree.jpg',
          productUrl: 'https://shop.example/products/saree',
          cartUrl: 'https://shop.example/cart/1:1',
          checkoutUrl: 'https://shop.example/cart/1:1?checkout',
          inStock: true,
          caption: 'Silk Saree',
          retailerId: 'SAREE-1',
        },
      ],
    })
    h.generateReply.mockResolvedValue({
      text: 'Catalog sent. Browse it in chat.',
      handoff: false,
    })

    await dispatchInboundToAiReply(ARGS)

    expect(h.executeShopifyTool).toHaveBeenCalledWith(
      expect.anything(),
      'list_new_arrivals',
      {},
    )
    expect(h.engineSendCtaUrl).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://shop.example/cart/1:1?checkout',
        displayText: 'Checkout NOW',
      }),
    )
    expect(h.engineSendCatalogMessage).toHaveBeenCalled()
  })

  it('resends Shopify product cards and the WhatsApp catalog when the customer cannot see it', async () => {
    h.loadAiConfig.mockResolvedValue(aiConfig({ fullAgentEnabled: true }))
    h.buildConversationContext.mockResolvedValue([
      { role: 'assistant', content: 'Catalog sent. Browse it in chat.' },
      { role: 'user', content: 'Kannunilla' },
    ])
    h.loadShopifyConfig.mockResolvedValue({
      ...shopifyRow,
      metaCatalogId: '1234567890',
    })
    h.loadCommerceSettings.mockResolvedValue({
      metaCatalogId: '1234567890',
      metaCatalogAutoSync: true,
      lastMetaCatalogSyncAt: null,
      metaCatalogItemCount: 1,
      retailerIdSource: 'sku',
      waPaymentConfigurationName: null,
      razorpayKeyId: null,
      hasRazorpaySecret: false,
      hasRazorpayWebhookSecret: false,
      shipBeneficiary: null,
    })
    h.executeShopifyTool.mockResolvedValue({
      json: '{}',
      cards: [
        {
          title: 'Silk Saree',
          imageUrl: 'https://cdn.example/saree.jpg',
          productUrl: 'https://shop.example/products/saree',
          cartUrl: 'https://shop.example/cart/1:1',
          checkoutUrl: 'https://shop.example/cart/1:1?checkout',
          inStock: true,
          caption: 'Silk Saree',
          retailerId: 'SAREE-1',
        },
      ],
    })
    h.generateReply.mockResolvedValue({
      text: 'Catalog sent again. Browse it in chat.',
      handoff: false,
    })

    await dispatchInboundToAiReply(ARGS)

    expect(h.executeShopifyTool).toHaveBeenCalledWith(
      expect.anything(),
      'list_new_arrivals',
      {},
    )
    expect(h.engineSendCtaUrl).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://shop.example/cart/1:1?checkout',
        displayText: 'Checkout NOW',
      }),
    )
    expect(h.engineSendCatalogMessage).toHaveBeenCalled()
  })

  it('sends a color list picker for a specific product with in-stock variants', async () => {
    h.loadAiConfig.mockResolvedValue(aiConfig({ fullAgentEnabled: true }))
    h.buildConversationContext.mockResolvedValue([
      { role: 'user', content: 'Pournami' },
    ])
    h.loadShopifyConfig.mockResolvedValue(shopifyRow)
    h.getProductLive.mockResolvedValue(POURNAMI)
    h.executeShopifyTool.mockResolvedValue({
      json: '{}',
      cards: [POURNAMI_CARD],
    })
    h.generateReply.mockImplementation(async (args: { executeTool?: (name: string, args: Record<string, unknown>) => unknown }) => {
      if (args.executeTool) await args.executeTool('search_products', { query: 'Pournami' })
      return { text: 'Choose a color for Pournami.', handoff: false }
    })

    await dispatchInboundToAiReply(ARGS)

    expect(h.engineSendInteractiveList).toHaveBeenCalledWith(
      expect.objectContaining({
        buttonLabel: 'Choose color',
        sections: [
          {
            title: 'In stock',
            rows: [
              { id: 'wacrm:color:pournami-red:Red', title: 'Red' },
              { id: 'wacrm:color:pournami-red:Blue', title: 'Blue' },
            ],
          },
        ],
      }),
    )
    expect(h.engineSendCtaUrl).not.toHaveBeenCalled()
  })

  it('sends a size list after the customer picks a color', async () => {
    h.loadAiConfig.mockResolvedValue(aiConfig({ fullAgentEnabled: true }))
    h.buildConversationContext.mockResolvedValue([
      {
        role: 'user',
        content: '[Customer tapped "Red" (action: wacrm:color:pournami-red:Red)]',
      },
    ])
    h.loadShopifyConfig.mockResolvedValue(shopifyRow)
    h.getProductLive.mockResolvedValue(POURNAMI)
    h.generateReply.mockResolvedValue({
      text: 'Choose a size for Pournami.',
      handoff: false,
    })

    await dispatchInboundToAiReply(ARGS)

    expect(h.engineSendInteractiveList).toHaveBeenCalledWith(
      expect.objectContaining({
        buttonLabel: 'Choose size',
        sections: [
          expect.objectContaining({
            title: 'In stock',
            rows: expect.arrayContaining([
              expect.objectContaining({
                id: 'wacrm:size:pournami-red:Red:M',
                title: 'M',
              }),
              expect.objectContaining({
                id: 'wacrm:size:pournami-red:Red:L',
                title: 'L',
              }),
            ]),
          }),
        ],
      }),
    )
    expect(h.engineSendCtaUrl).not.toHaveBeenCalled()
  })

  it('sends the exact Shopify checkout card after the customer picks a size', async () => {
    h.loadAiConfig.mockResolvedValue(aiConfig({ fullAgentEnabled: true }))
    h.buildConversationContext.mockResolvedValue([
      {
        role: 'user',
        content: '[Customer tapped "L" (action: wacrm:size:pournami-red:Red:L)]',
      },
    ])
    h.loadShopifyConfig.mockResolvedValue(shopifyRow)
    h.getProductLive.mockResolvedValue(POURNAMI)
    h.generateReply.mockResolvedValue({
      text: 'Here is Pournami Red / L.',
      handoff: false,
    })

    await dispatchInboundToAiReply(ARGS)

    expect(h.engineSendInteractiveList).not.toHaveBeenCalled()
    expect(h.engineSendCtaUrl).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://shop.example/cart/12:1?checkout',
        displayText: 'Checkout NOW',
      }),
    )
  })

  it('skips the color list when the customer already named a color', async () => {
    h.loadAiConfig.mockResolvedValue(aiConfig({ fullAgentEnabled: true }))
    h.buildConversationContext.mockResolvedValue([
      { role: 'user', content: 'Pournami red' },
    ])
    h.loadShopifyConfig.mockResolvedValue(shopifyRow)
    h.getProductLive.mockResolvedValue(POURNAMI)
    h.executeShopifyTool.mockResolvedValue({
      json: '{}',
      cards: [POURNAMI_CARD],
    })
    h.generateReply.mockImplementation(async (args: { executeTool?: (name: string, args: Record<string, unknown>) => unknown }) => {
      if (args.executeTool) await args.executeTool('search_products', { query: 'Pournami red' })
      return { text: 'Choose a size for Pournami.', handoff: false }
    })

    await dispatchInboundToAiReply(ARGS)

    expect(h.engineSendInteractiveList).toHaveBeenCalledWith(
      expect.objectContaining({ buttonLabel: 'Choose size' }),
    )
    expect(h.engineSendCtaUrl).not.toHaveBeenCalled()
  })

  it('sends all 10 Shopify cards for interest-based recommendations', async () => {
    h.loadAiConfig.mockResolvedValue(aiConfig({ fullAgentEnabled: true }))
    h.buildConversationContext.mockResolvedValue([
      { role: 'user', content: 'recommend something for me' },
    ])
    h.loadShopifyConfig.mockResolvedValue(shopifyRow)
    h.loadContactMemory.mockResolvedValue({
      profileSummary: '',
      lastSessionSummary: '',
      facts: {
        intent: 'buy saree',
        products: ['Pournami Red'],
        preferences: ['size M'],
        language: 'English',
        language_code: 'en',
        language_script: 'latin',
        language_locked: true,
        open_questions: [],
      },
      notes: [],
      summarizedThroughAt: null,
      messageCountAtSummary: 0,
      conversationId: null,
    })
    h.executeShopifyTool.mockResolvedValue({
      json: '{}',
      cards: Array.from({ length: 10 }, (_, i) => ({
        title: `Rec ${i + 1}`,
        imageUrl: `https://cdn.example/rec-${i + 1}.jpg`,
        productUrl: `https://shop.example/products/rec-${i + 1}`,
        cartUrl: `https://shop.example/cart/${i + 1}:1`,
        checkoutUrl: `https://shop.example/cart/${i + 1}:1?checkout`,
        inStock: true,
        caption: `Rec ${i + 1}`,
      })),
    })
    h.generateReply.mockImplementation(async (args: { executeTool?: (name: string, args: Record<string, unknown>) => unknown }) => {
      if (args.executeTool) await args.executeTool('recommend_products', {})
      return { text: 'Here are picks for you.', handoff: false }
    })

    await dispatchInboundToAiReply(ARGS)

    expect(h.executeShopifyTool).toHaveBeenCalledWith(
      expect.objectContaining({
        customerInterest: expect.objectContaining({
          products: ['Pournami Red'],
          preferences: ['size M'],
          intent: 'buy saree',
        }),
        customerText: 'recommend something for me',
      }),
      'recommend_products',
      {},
    )
    expect(h.engineSendCtaUrl).toHaveBeenCalledTimes(10)
  })

  it('sends all 10 Shopify cards for a browse list', async () => {
    h.loadAiConfig.mockResolvedValue(aiConfig({ fullAgentEnabled: true }))
    h.buildConversationContext.mockResolvedValue([
      { role: 'user', content: 'best selling' },
    ])
    h.loadShopifyConfig.mockResolvedValue(shopifyRow)
    h.executeShopifyTool.mockResolvedValue({
      json: '{}',
      cards: Array.from({ length: 10 }, (_, i) => ({
        title: `Bag ${i + 1}`,
        imageUrl: `https://cdn.example/bag-${i + 1}.jpg`,
        productUrl: `https://shop.example/products/bag-${i + 1}`,
        cartUrl: `https://shop.example/cart/${i + 1}:1`,
        checkoutUrl: `https://shop.example/cart/${i + 1}:1?checkout`,
        inStock: true,
        caption: `Bag ${i + 1}`,
      })),
    })
    h.generateReply.mockImplementation(async (args: { executeTool?: (name: string, args: Record<string, unknown>) => unknown }) => {
      if (args.executeTool) await args.executeTool('list_best_selling', {})
      return { text: 'Here are our bestsellers.', handoff: false }
    })

    await dispatchInboundToAiReply(ARGS)

    expect(h.engineSendCtaUrl).toHaveBeenCalledTimes(10)
    expect(h.engineSendCtaUrl).toHaveBeenLastCalledWith(
      expect.objectContaining({
        url: 'https://shop.example/cart/10:1?checkout',
        displayText: 'Checkout NOW',
      }),
    )
  })

  it('sends Shopify cards and a voice note when the customer asks by voice', async () => {
    h.loadAiConfig.mockResolvedValue(
      aiConfig({
        fullAgentEnabled: true,
        elevenlabsApiKey: 'xi-test',
        voiceReplyMode: 'same',
      }),
    )
    h.buildConversationContext.mockResolvedValue([
      { role: 'user', content: 'green color dress' },
    ])
    h.loadShopifyConfig.mockResolvedValue(shopifyRow)
    h.executeShopifyTool.mockResolvedValue({
      json: '{}',
      cards: [
        {
          title: 'Rayon Coord',
          imageUrl: 'https://cdn.example/coord.jpg',
          productUrl: 'https://shop.example/products/coord',
          cartUrl: 'https://shop.example/cart/1:1',
          checkoutUrl: 'https://shop.example/cart/1:1?checkout',
          inStock: true,
          caption: 'Rayon Coord',
        },
      ],
    })
    h.generateReply.mockImplementation(async (args: { executeTool?: (name: string, args: Record<string, unknown>) => unknown }) => {
      if (args.executeTool) {
        await args.executeTool('search_products', { query: 'green dress' })
      }
      return {
        text: 'Closest options are on the cards.\n\nVOICE_MESSAGE:\nGreen dress match illa, ithu nokku.',
        handoff: false,
      }
    })

    await dispatchInboundToAiReply({ ...ARGS, inboundContentType: 'audio' })

    expect(h.engineSendCtaUrl).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://shop.example/cart/1:1?checkout',
      }),
    )
    expect(h.engineSendText).toHaveBeenCalled()
    expect(h.synthesizeSpeech).toHaveBeenCalledWith(
      expect.objectContaining({
        text: expect.stringMatching(/Green dress match illa/),
        whatsapp: true,
      }),
    )
    expect(h.engineSendMedia).toHaveBeenCalledWith(
      expect.objectContaining({ voice: true }),
    )
  })

  it('searches Shopify on a voice product ask when the model skipped tools', async () => {
    h.loadAiConfig.mockResolvedValue(
      aiConfig({
        fullAgentEnabled: true,
        elevenlabsApiKey: 'xi-test',
        voiceReplyMode: 'same',
      }),
    )
    h.buildConversationContext.mockResolvedValue([
      { role: 'user', content: 'rani pink product undo?' },
    ])
    h.loadShopifyConfig.mockResolvedValue(shopifyRow)
    h.executeShopifyTool.mockResolvedValue({
      json: '{}',
      cards: [
        {
          title: 'Vatican Silk',
          imageUrl: 'https://cdn.example/silk.jpg',
          productUrl: 'https://shop.example/products/silk',
          cartUrl: 'https://shop.example/cart/2:1',
          checkoutUrl: 'https://shop.example/cart/2:1?checkout',
          inStock: true,
          caption: 'Vatican Silk',
        },
      ],
    })
    h.generateReply.mockResolvedValue({
      text: 'Pink match illa.',
      handoff: false,
    })

    await dispatchInboundToAiReply({ ...ARGS, inboundContentType: 'audio' })

    expect(h.executeShopifyTool).toHaveBeenCalledWith(
      expect.anything(),
      'search_products',
      { query: 'rani pink product undo?' },
    )
    expect(h.engineSendCtaUrl).toHaveBeenCalled()
    expect(h.engineSendMedia).toHaveBeenCalledWith(
      expect.objectContaining({ voice: true }),
    )
  })

  it('sends cards then summary then voice on a shopping turn', async () => {
    h.loadAiConfig.mockResolvedValue(
      aiConfig({
        fullAgentEnabled: true,
        elevenlabsApiKey: 'xi-test',
        voiceReplyMode: 'both',
      }),
    )
    h.buildConversationContext.mockResolvedValue([
      { role: 'user', content: 'show me red bags' },
    ])
    h.loadShopifyConfig.mockResolvedValue(shopifyRow)
    h.executeShopifyTool.mockResolvedValue({
      json: '{}',
      cards: [
        {
          title: 'Red Bag',
          imageUrl: 'https://cdn.example/bag.jpg',
          productUrl: 'https://shop.example/products/red-bag',
          cartUrl: 'https://shop.example/cart/99:1',
          checkoutUrl: 'https://shop.example/cart/99:1?checkout',
          inStock: true,
          caption: 'Red Bag',
        },
      ],
    })
    h.generateReply.mockImplementation(async (args: { executeTool?: (name: string, args: Record<string, unknown>) => unknown }) => {
      if (args.executeTool) await args.executeTool('search_products', { query: 'red bags' })
      return {
        text: 'First one is the best match.\n\nVOICE_MESSAGE:\nFirst bag is my pick. Forty nine dollars.',
        handoff: false,
      }
    })

    await dispatchInboundToAiReply(ARGS)

    const ctaOrder = h.engineSendCtaUrl.mock.invocationCallOrder[0]
    const textOrder = h.engineSendText.mock.invocationCallOrder[0]
    const voiceOrder = h.engineSendMedia.mock.invocationCallOrder.find((_, i) => {
      const call = h.engineSendMedia.mock.calls[i]
      return call?.[0]?.kind === 'audio' || call?.[0]?.voice === true
    })
    expect(ctaOrder).toBeLessThan(textOrder)
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({
        text: 'First one is the best match.',
      }),
    )
    expect(h.synthesizeSpeech).toHaveBeenCalledWith(
      expect.objectContaining({
        text: expect.stringMatching(/First bag is my pick/),
      }),
    )
    expect(h.engineSendMedia).toHaveBeenCalledWith(
      expect.objectContaining({ voice: true }),
    )
    expect(voiceOrder).toBeGreaterThan(textOrder)
  })

  it('sends a voice note when GPT includes VOICE_MESSAGE on a text turn', async () => {
    h.loadAiConfig.mockResolvedValue(
      aiConfig({ elevenlabsApiKey: 'xi-test', voiceReplyMode: 'same' }),
    )
    h.generateReply.mockResolvedValue({
      text: 'Shipping is two days.\n\nVOICE_MESSAGE:\nShipping takes about two days.',
      handoff: false,
    })

    await dispatchInboundToAiReply(ARGS)

    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'Shipping is two days.' }),
    )
    expect(h.engineSendText.mock.calls[0][0].text).not.toMatch(/VOICE_MESSAGE/)
    expect(h.synthesizeSpeech).toHaveBeenCalledWith(
      expect.objectContaining({
        text: expect.stringMatching(/Shipping takes about two days/),
        whatsapp: true,
      }),
    )
    expect(h.engineSendMedia).toHaveBeenCalledWith(
      expect.objectContaining({ voice: true }),
    )
  })

  it('sends a voice note when GPT uses Voice message: on a text turn', async () => {
    h.loadAiConfig.mockResolvedValue(
      aiConfig({ elevenlabsApiKey: 'xi-test', voiceReplyMode: 'same' }),
    )
    h.generateReply.mockResolvedValue({
      text: 'Yes, that size is in stock.\n\nVoice message:\nYes, that size is available.',
      handoff: false,
    })

    await dispatchInboundToAiReply(ARGS)

    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'Yes, that size is in stock.' }),
    )
    expect(h.synthesizeSpeech).toHaveBeenCalledWith(
      expect.objectContaining({
        text: expect.stringMatching(/that size is available/),
      }),
    )
  })

  it('does not send a shopping voice note when reply mode is text', async () => {
    h.loadAiConfig.mockResolvedValue(
      aiConfig({
        fullAgentEnabled: true,
        elevenlabsApiKey: 'xi-test',
        voiceReplyMode: 'text',
      }),
    )
    h.buildConversationContext.mockResolvedValue([
      { role: 'user', content: 'show me red bags' },
    ])
    h.loadShopifyConfig.mockResolvedValue(shopifyRow)
    h.executeShopifyTool.mockResolvedValue({
      json: '{}',
      cards: [
        {
          title: 'Red Bag',
          imageUrl: 'https://cdn.example/bag.jpg',
          productUrl: 'https://shop.example/products/red-bag',
          cartUrl: 'https://shop.example/cart/99:1',
          checkoutUrl: 'https://shop.example/cart/99:1?checkout',
          inStock: true,
          caption: 'Red Bag',
        },
      ],
    })
    h.generateReply.mockImplementation(async (args: { executeTool?: (name: string, args: Record<string, unknown>) => unknown }) => {
      if (args.executeTool) await args.executeTool('search_products', { query: 'red bags' })
      return { text: 'This red bag matches.', handoff: false }
    })

    await dispatchInboundToAiReply(ARGS)

    expect(h.engineSendCtaUrl).toHaveBeenCalled()
    expect(h.synthesizeSpeech).not.toHaveBeenCalled()
    expect(
      h.engineSendMedia.mock.calls.some((c) => c[0].voice === true),
    ).toBe(false)
  })

  it('still sends the text reply when product cards fail', async () => {
    h.loadAiConfig.mockResolvedValue(aiConfig({ fullAgentEnabled: true }))
    h.buildConversationContext.mockResolvedValue([
      { role: 'user', content: 'show me red bags' },
    ])
    h.loadShopifyConfig.mockResolvedValue(shopifyRow)
    h.engineSendCtaUrl.mockRejectedValue(new Error('meta down'))
    h.executeShopifyTool.mockResolvedValue({
      json: '{}',
      cards: [
        {
          title: 'Red Bag',
          imageUrl: 'https://cdn.example/bag.jpg',
          productUrl: 'https://shop.example/products/red-bag',
          cartUrl: 'https://shop.example/cart/99:1',
          checkoutUrl: 'https://shop.example/cart/99:1?checkout',
          inStock: true,
          caption: 'Red Bag',
        },
      ],
    })
    h.generateReply.mockImplementation(async (args: { executeTool?: (name: string, args: Record<string, unknown>) => unknown }) => {
      if (args.executeTool) await args.executeTool('search_products', { query: 'red bags' })
      return { text: 'This red bag matches.', handoff: false }
    })

    await dispatchInboundToAiReply(ARGS)

    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'This red bag matches.' }),
    )
  })
})

describe('dispatchInboundToAiReply — agent product focus', () => {
  const shopifyRow = {
    accountId: 'acct-1',
    shopDomain: 'acme.myshopify.com',
    accessToken: 'shpat_test',
    isActive: true,
    shopName: 'Acme',
    primaryDomain: 'https://shop.example',
    currency: 'INR',
    metaCatalogId: null,
    lastVerifiedAt: null,
    lastCatalogSyncAt: null,
    catalogProductCount: 2,
  }

  const POURNAMI = {
    id: 'gid://shopify/Product/1',
    handle: 'pournami-red',
    title: 'Pournami',
    description: '',
    imageUrl: 'https://cdn.example/p.jpg',
    productUrl: 'https://shop.example/products/pournami-red',
    cartUrl: 'https://shop.example/cart/11:1',
    checkoutUrl: 'https://shop.example/cart/11:1?checkout',
    priceMin: '499',
    priceMax: '699',
    currency: 'INR',
    variants: [
      {
        id: 'g11',
        variantId: '11',
        title: 'Red / M',
        sku: 'P-RED-M',
        price: '499',
        compareAtPrice: null,
        available: true,
        options: [
          { name: 'Color', value: 'Red' },
          { name: 'Size', value: 'M' },
        ],
      },
      {
        id: 'g12',
        variantId: '12',
        title: 'Red / L',
        sku: 'P-RED-L',
        price: '499',
        compareAtPrice: null,
        available: true,
        options: [
          { name: 'Color', value: 'Red' },
          { name: 'Size', value: 'L' },
        ],
      },
    ],
  }

  function focusedConv(overrides: Record<string, unknown> = {}) {
    return {
      handle: 'pournami-red',
      title: 'Pournami',
      sourceMessageId: 'msg-card-1',
      stage: 'focused',
      setBy: 'send',
      ...overrides,
    }
  }

  beforeEach(() => {
    h.state.conv = {
      assigned_agent_id: null,
      ai_autoreply_disabled: false,
      ai_reply_count: 0,
      ai_product_focus: focusedConv(),
    }
    h.loadShopifyConfig.mockResolvedValue(shopifyRow)
    h.getProductLive.mockResolvedValue(POURNAMI)
    h.getProductFromCatalog.mockResolvedValue(POURNAMI)
    h.loadAiConfig.mockResolvedValue(aiConfig({ fullAgentEnabled: true }))
  })

  it('does not send other catalog cards when a product is pinned', async () => {
    h.generateReply.mockImplementation(async (args: {
      executeTool?: (name: string, toolArgs: Record<string, unknown>) => Promise<string>
    }) => {
      if (args.executeTool) {
        await args.executeTool('search_products', { query: 'saree' })
      }
      return { text: 'Pournami is the selected saree.', handoff: false }
    })
    h.executeShopifyTool.mockResolvedValue({
      json: '{}',
      cards: [
        {
          title: 'Silk Saree',
          handle: 'silk-saree',
          imageUrl: 'https://cdn.example/s.jpg',
          productUrl: 'https://shop.example/products/silk-saree',
          cartUrl: 'https://shop.example/cart/99:1',
          checkoutUrl: 'https://shop.example/cart/99:1?checkout',
          inStock: true,
          caption: 'Silk Saree\nView: https://shop.example/products/silk-saree',
        },
        {
          title: 'Pournami',
          handle: 'pournami-red',
          imageUrl: 'https://cdn.example/p.jpg',
          productUrl: 'https://shop.example/products/pournami-red',
          cartUrl: 'https://shop.example/cart/11:1',
          checkoutUrl: 'https://shop.example/cart/11:1?checkout',
          inStock: true,
          caption: 'Pournami\nView: https://shop.example/products/pournami-red',
        },
      ],
    })
    h.buildConversationContext.mockResolvedValue([
      {
        role: 'assistant',
        content:
          'Silk Saree\n1499 INR\nStock in\nView: https://shop.example/products/silk-saree',
      },
      { role: 'user', content: 'tell me more about this' },
    ])

    await dispatchInboundToAiReply(ARGS)

    const captions = h.engineSendMedia.mock.calls.map(
      (call) => (call[0] as { caption?: string }).caption ?? '',
    )
    expect(captions.some((c) => c.includes('Pournami'))).toBe(true)
    expect(captions.some((c) => c.includes('Silk Saree'))).toBe(false)
    expect(h.engineSendCtaUrl).not.toHaveBeenCalled()
  })

  it('sends only the focused product card without checkout', async () => {
    h.buildConversationContext.mockResolvedValue([
      { role: 'user', content: 'tell me more about this' },
    ])
    h.generateReply.mockResolvedValue({
      text: 'Pournami is a silk saree in stock.',
      handoff: false,
    })

    await dispatchInboundToAiReply(ARGS)

    expect(h.retrieveShopifyStoreContent).not.toHaveBeenCalled()
    expect(h.engineSendCtaUrl).not.toHaveBeenCalled()
    expect(h.engineSendMedia).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'image',
        caption: expect.stringContaining('Pournami'),
      }),
    )
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'Pournami is a silk saree in stock.' }),
    )
    expect(h.engineSendInteractiveButtons).not.toHaveBeenCalled()
  })

  it('sends variant lists for a Malayalam buy line instead of a WhatsApp cart summary', async () => {
    h.loadCommerceSettings.mockResolvedValue({
      metaCatalogId: 'cat-1',
      metaCatalogAutoSync: false,
      lastMetaCatalogSyncAt: null,
      metaCatalogItemCount: 3,
      retailerIdSource: 'sku',
      waPaymentConfigurationName: 'razorpay_prod',
      razorpayKeyId: null,
      hasRazorpaySecret: false,
      hasRazorpayWebhookSecret: false,
      shipBeneficiary: null,
    })
    h.buildConversationContext.mockResolvedValue([
      {
        role: 'assistant',
        content: 'There are now 3 items in your cart. Add to cart, then Send order.',
      },
      { role: 'user', content: 'Enikk ithu purchase cheyanam' },
    ])
    h.generateReply.mockResolvedValue({
      text: 'There are now 3 items in your cart. Add this in the WhatsApp catalog, then Send order. Review and Pay will appear here.',
      handoff: false,
    })

    await dispatchInboundToAiReply(ARGS)

    expect(h.engineSendInteractiveList).toHaveBeenCalledWith(
      expect.objectContaining({
        buttonLabel: 'Choose color',
        bodyText: 'Choose a color for Pournami.',
      }),
    )
    expect(h.engineSendText).not.toHaveBeenCalledWith(
      expect.objectContaining({ text: expect.stringMatching(/3 items/i) }),
    )
    expect(h.generateReply).not.toHaveBeenCalled()
    expect(h.engineSendCtaUrl).not.toHaveBeenCalled()
    expect(h.handleInboundWhatsAppOrder).not.toHaveBeenCalled()
  })

  it('sends variant lists then Confirm order / Continue chat on order intent', async () => {
    h.buildConversationContext.mockResolvedValue([
      { role: 'user', content: 'I want to order this' },
    ])
    h.generateReply.mockResolvedValue({
      text: 'Choose a color for Pournami.',
      handoff: false,
    })

    await dispatchInboundToAiReply(ARGS)

    expect(h.engineSendInteractiveList).toHaveBeenCalledWith(
      expect.objectContaining({ buttonLabel: 'Choose color' }),
    )
    expect(h.generateReply).not.toHaveBeenCalled()
    expect(h.engineSendCtaUrl).not.toHaveBeenCalled()
    expect(h.handleInboundWhatsAppOrder).not.toHaveBeenCalled()
  })

  it('sends variant lists for എടുക്കാം when color and size are still missing', async () => {
    h.buildConversationContext.mockResolvedValue([
      { role: 'user', content: 'എടുക്കാം' },
    ])
    h.generateReply.mockResolvedValue({
      text: 'Choose a color for Pournami.',
      handoff: false,
    })

    await dispatchInboundToAiReply(ARGS)

    expect(h.engineSendInteractiveList).toHaveBeenCalledWith(
      expect.objectContaining({ buttonLabel: 'Choose color' }),
    )
    expect(h.generateReply).not.toHaveBeenCalled()
    expect(h.handleInboundWhatsAppOrder).not.toHaveBeenCalled()
    expect(h.engineSendCtaUrl).not.toHaveBeenCalled()
  })

  it('sends confirm buttons after the customer picks a size while focused', async () => {
    h.state.conv = {
      assigned_agent_id: null,
      ai_autoreply_disabled: false,
      ai_reply_count: 0,
      ai_product_focus: focusedConv({
        stage: 'collecting_variants',
        color: 'Red',
      }),
    }
    h.buildConversationContext.mockResolvedValue([
      {
        role: 'user',
        content:
          '[Customer tapped "L" (action: wacrm:size:pournami-red:Red:L)]',
      },
    ])
    h.generateReply.mockResolvedValue({
      text: 'Ready to confirm Pournami Red L.',
      handoff: false,
    })

    await dispatchInboundToAiReply(ARGS)

    expect(h.engineSendCtaUrl).not.toHaveBeenCalled()
    expect(h.engineSendInteractiveButtons).toHaveBeenCalledWith(
      expect.objectContaining({
        buttons: [
          { id: 'wacrm:confirm_order', title: 'Confirm order' },
          { id: 'wacrm:continue_chat', title: 'Continue chat' },
        ],
      }),
    )
  })

  it('hands Confirm order to native checkout without a product card or Checkout NOW', async () => {
    h.loadShopifyConfig.mockResolvedValue({
      accountId: 'acc-1',
      shopDomain: '',
      accessToken: '',
      isActive: false,
      shopName: null,
      primaryDomain: null,
      currency: null,
      metaCatalogId: 'cat-1',
      lastVerifiedAt: null,
      lastCatalogSyncAt: null,
      catalogProductCount: 0,
    })
    h.loadCommerceSettings.mockResolvedValue({
      metaCatalogId: 'cat-1',
      metaCatalogAutoSync: false,
      lastMetaCatalogSyncAt: null,
      metaCatalogItemCount: 3,
      retailerIdSource: 'sku',
      waPaymentConfigurationName: 'razorpay_prod',
      razorpayKeyId: null,
      hasRazorpaySecret: false,
      hasRazorpayWebhookSecret: false,
      shipBeneficiary: null,
    })
    h.state.conv = {
      assigned_agent_id: null,
      ai_autoreply_disabled: false,
      ai_reply_count: 0,
      ai_product_focus: focusedConv({
        stage: 'ready_to_confirm',
        variantId: '12',
        color: 'Red',
        size: 'L',
      }),
    }
    h.buildConversationContext.mockResolvedValue([
      {
        role: 'user',
        content:
          '[Customer tapped "Confirm order" (action: wacrm:confirm_order)]',
      },
    ])
    h.generateReply.mockResolvedValue({
      text: 'Here is checkout for Pournami Red L.',
      handoff: false,
    })

    await dispatchInboundToAiReply(ARGS)

    expect(h.generateReply).not.toHaveBeenCalled()
    expect(h.handleInboundWhatsAppOrder).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationId: 'conv-1',
        message: expect.objectContaining({
          order: expect.objectContaining({
            product_items: [
              expect.objectContaining({ product_retailer_id: 'P-RED-L' }),
            ],
          }),
        }),
      }),
    )
    expect(h.engineSendCtaUrl).not.toHaveBeenCalled()
    expect(h.engineSendMedia).not.toHaveBeenCalled()
    expect(h.engineSendProduct).not.toHaveBeenCalled()
  })

  it('sends one Shopify Checkout NOW on Confirm order when native commerce is off', async () => {
    h.loadCommerceSettings.mockResolvedValue({
      metaCatalogId: null,
      metaCatalogAutoSync: false,
      lastMetaCatalogSyncAt: null,
      metaCatalogItemCount: 0,
      retailerIdSource: 'sku',
      waPaymentConfigurationName: null,
      razorpayKeyId: null,
      hasRazorpaySecret: false,
      hasRazorpayWebhookSecret: false,
      shipBeneficiary: null,
    })
    h.state.conv = {
      assigned_agent_id: null,
      ai_autoreply_disabled: false,
      ai_reply_count: 0,
      ai_product_focus: focusedConv({
        stage: 'ready_to_confirm',
        variantId: '12',
        color: 'Red',
        size: 'L',
      }),
    }
    h.buildConversationContext.mockResolvedValue([
      {
        role: 'user',
        content:
          '[Customer tapped "Confirm order" (action: wacrm:confirm_order)]',
      },
    ])
    h.generateReply.mockResolvedValue({
      text: 'Here is checkout for Pournami Red L.',
      handoff: false,
    })

    await dispatchInboundToAiReply(ARGS)

    expect(h.generateReply).not.toHaveBeenCalled()
    expect(h.handleInboundWhatsAppOrder).not.toHaveBeenCalled()
    expect(h.engineSendCtaUrl).toHaveBeenCalledTimes(1)
    expect(h.engineSendCtaUrl).toHaveBeenCalledWith(
      expect.objectContaining({
        displayText: 'Checkout NOW',
      }),
    )
    expect(h.engineSendMedia).not.toHaveBeenCalled()
    expect(h.engineSendProduct).not.toHaveBeenCalled()
  })


  it('sends View product on Confirm order when the store uses product links', async () => {
    h.loadShopifyConfig.mockResolvedValue({
      ...shopifyRow,
      productCardButton: 'product',
    })
    h.state.conv = {
      assigned_agent_id: null,
      ai_autoreply_disabled: false,
      ai_reply_count: 0,
      ai_product_focus: focusedConv({
        stage: 'ready_to_confirm',
        variantId: '12',
        color: 'Red',
        size: 'L',
      }),
    }
    h.buildConversationContext.mockResolvedValue([
      {
        role: 'user',
        content:
          '[Customer tapped "Confirm order" (action: wacrm:confirm_order)]',
      },
    ])

    await dispatchInboundToAiReply(ARGS)

    expect(h.engineSendCtaUrl).toHaveBeenCalledWith(
      expect.objectContaining({
        displayText: 'View product',
        url: 'https://shop.example/products/pournami-red',
      }),
    )
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({
        text: 'Product link: https://shop.example/products/pournami-red',
      }),
    )
  })

  it('sends one Shopify Checkout NOW when native cart mapping is skipped', async () => {
    h.loadShopifyConfig.mockResolvedValue({
      accountId: 'acc-1',
      shopDomain: '',
      accessToken: '',
      isActive: false,
      shopName: null,
      primaryDomain: null,
      currency: null,
      metaCatalogId: 'cat-1',
      lastVerifiedAt: null,
      lastCatalogSyncAt: null,
      catalogProductCount: 0,
    })
    h.loadCommerceSettings.mockResolvedValue({
      metaCatalogId: 'cat-1',
      metaCatalogAutoSync: false,
      lastMetaCatalogSyncAt: null,
      metaCatalogItemCount: 3,
      retailerIdSource: 'sku',
      waPaymentConfigurationName: 'razorpay_prod',
      razorpayKeyId: null,
      hasRazorpaySecret: false,
      hasRazorpayWebhookSecret: false,
      shipBeneficiary: null,
    })
    h.handleInboundWhatsAppOrder.mockResolvedValue('skipped')
    h.state.conv = {
      assigned_agent_id: null,
      ai_autoreply_disabled: false,
      ai_reply_count: 0,
      ai_product_focus: focusedConv({
        stage: 'ready_to_confirm',
        variantId: '12',
        color: 'Red',
        size: 'L',
      }),
    }
    h.buildConversationContext.mockResolvedValue([
      {
        role: 'user',
        content:
          '[Customer tapped "Confirm order" (action: wacrm:confirm_order)]',
      },
    ])
    h.generateReply.mockResolvedValue({
      text: 'Here is checkout for Pournami Red L.',
      handoff: false,
    })

    await dispatchInboundToAiReply(ARGS)

    expect(h.generateReply).not.toHaveBeenCalled()
    expect(h.handleInboundWhatsAppOrder).toHaveBeenCalled()
    expect(h.engineSendCtaUrl).toHaveBeenCalledTimes(1)
    expect(h.engineSendCtaUrl).toHaveBeenCalledWith(
      expect.objectContaining({ displayText: 'Checkout NOW' }),
    )
  })

  it('keeps Confirm order on the focused handle and variant, not a previously shown product', async () => {
    h.loadShopifyConfig.mockResolvedValue({
      accountId: 'acc-1',
      shopDomain: '',
      accessToken: '',
      isActive: false,
      shopName: null,
      primaryDomain: null,
      currency: null,
      metaCatalogId: 'cat-1',
      lastVerifiedAt: null,
      lastCatalogSyncAt: null,
      catalogProductCount: 0,
    })
    h.loadCommerceSettings.mockResolvedValue({
      metaCatalogId: 'cat-1',
      metaCatalogAutoSync: false,
      lastMetaCatalogSyncAt: null,
      metaCatalogItemCount: 3,
      retailerIdSource: 'sku',
      waPaymentConfigurationName: 'razorpay_prod',
      razorpayKeyId: null,
      hasRazorpaySecret: false,
      hasRazorpayWebhookSecret: false,
      shipBeneficiary: null,
    })
    const ag2664 = {
      ...POURNAMI,
      id: 'gid://shopify/Product/2664',
      handle: 'ag2664',
      title: 'AG2664 Coord',
      variants: [
        {
          id: 'g-pink',
          variantId: '2664-3xl',
          title: 'Light Pink / 3XL',
          sku: 'AG2664-LP-3XL',
          price: '2499',
          compareAtPrice: null,
          available: true,
          options: [
            { name: 'Color', value: 'Light Pink' },
            { name: 'Size', value: '3XL' },
          ],
        },
      ],
    }
    h.getProductLive.mockResolvedValue(ag2664)
    h.getProductFromCatalog.mockResolvedValue(ag2664)
    h.state.conv = {
      assigned_agent_id: null,
      ai_autoreply_disabled: false,
      ai_reply_count: 0,
      ai_product_focus: focusedConv({
        handle: 'ag2664',
        title: 'AG2664 Coord',
        stage: 'ready_to_confirm',
        variantId: '2664-3xl',
        color: 'Light Pink',
        size: '3XL',
      }),
    }
    h.buildConversationContext.mockResolvedValue([
      {
        role: 'user',
        content:
          '[Customer tapped "Confirm order" (action: wacrm:confirm_order)]',
      },
    ])

    await dispatchInboundToAiReply(ARGS)

    expect(h.getProductLive).toHaveBeenCalledWith(
      expect.anything(),
      'ag2664',
    )
    expect(h.handleInboundWhatsAppOrder).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.objectContaining({
          order: expect.objectContaining({
            product_items: [
              expect.objectContaining({
                product_retailer_id: 'AG2664-LP-3XL',
              }),
            ],
          }),
        }),
      }),
    )
    expect(h.engineSendCtaUrl).not.toHaveBeenCalled()
  })

  it('does not run sales AI while a native checkout is pending', async () => {
    h.conversationHasPendingCommerceOrder.mockResolvedValue(true)
    h.buildConversationContext.mockResolvedValue([
      { role: 'user', content: 'വേറെ kurti കാണിക്കൂ' },
    ])
    h.generateReply.mockResolvedValue({
      text: 'Here are more kurtis.',
      handoff: false,
    })

    await dispatchInboundToAiReply(ARGS)

    expect(h.generateReply).not.toHaveBeenCalled()
    expect(h.engineSendCtaUrl).not.toHaveBeenCalled()
    expect(h.engineSendInteractiveList).not.toHaveBeenCalled()
    expect(h.handleInboundWhatsAppOrder).not.toHaveBeenCalled()
  })

  it('does not start purchase from നല്ലതാണ്', async () => {
    h.buildConversationContext.mockResolvedValue([
      { role: 'user', content: 'നല്ലതാണ്' },
    ])
    h.generateReply.mockResolvedValue({
      text: 'Glad you like it.',
      handoff: false,
    })

    await dispatchInboundToAiReply(ARGS)

    expect(h.handleInboundWhatsAppOrder).not.toHaveBeenCalled()
    expect(h.engineSendCtaUrl).not.toHaveBeenCalled()
    expect(h.generateReply).toHaveBeenCalled()
  })

  it('keeps the focused product on Continue chat without checkout', async () => {
    h.buildConversationContext.mockResolvedValue([
      {
        role: 'user',
        content:
          '[Customer tapped "Continue chat" (action: wacrm:continue_chat)]',
      },
    ])
    h.generateReply.mockResolvedValue({
      text: 'What else would you like to know?',
      handoff: false,
    })

    await dispatchInboundToAiReply(ARGS)

    expect(h.engineSendCtaUrl).not.toHaveBeenCalled()
    expect(h.engineSendInteractiveList).not.toHaveBeenCalled()
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'What else would you like to know?' }),
    )
    expect(h.state.updatePayload).toMatchObject({
      ai_product_focus: expect.objectContaining({
        handle: 'pournami-red',
        stage: 'focused',
      }),
    })
  })

  it('starts the order lists when a human is assigned and the customer says I want to buy', async () => {
    h.state.conv = {
      assigned_agent_id: 'agent-9',
      ai_autoreply_disabled: false,
      ai_reply_count: 0,
      ai_product_focus: focusedConv(),
    }
    h.buildConversationContext.mockResolvedValue([
      { role: 'user', content: 'I want to buy' },
    ])
    h.generateReply.mockResolvedValue({
      text: 'Choose a color for Pournami.',
      handoff: false,
    })

    await dispatchInboundToAiReply(ARGS)

    expect(h.engineSendInteractiveList).toHaveBeenCalledWith(
      expect.objectContaining({ buttonLabel: 'Choose color' }),
    )
    expect(h.engineSendCtaUrl).not.toHaveBeenCalled()
  })

  it('starts the order lists from a voice-note transcript that says they want to buy', async () => {
    h.state.conv = {
      assigned_agent_id: 'agent-9',
      ai_autoreply_disabled: false,
      ai_reply_count: 0,
      ai_product_focus: focusedConv(),
    }
    h.buildConversationContext.mockResolvedValue([
      { role: 'user', content: 'I wanna buy this one' },
    ])
    h.generateReply.mockResolvedValue({
      text: 'Choose a color for Pournami.',
      handoff: false,
    })

    await dispatchInboundToAiReply({ ...ARGS, inboundContentType: 'audio' })

    expect(h.engineSendInteractiveList).toHaveBeenCalledWith(
      expect.objectContaining({ buttonLabel: 'Choose color' }),
    )
    expect(h.engineSendCtaUrl).not.toHaveBeenCalled()
  })

  it('does not send the language picker when a product is pinned', async () => {
    h.loadContactMemory.mockResolvedValue({
      profileSummary: '',
      lastSessionSummary: '',
      facts: {
        intent: null,
        products: [],
        preferences: [],
        language: null,
        language_code: null,
        language_script: null,
        language_locked: false,
        open_questions: [],
      },
      notes: [],
      summarizedThroughAt: null,
      messageCountAtSummary: 0,
      conversationId: null,
    })
    h.buildConversationContext.mockResolvedValue([
      { role: 'user', content: 'I want to buy' },
    ])
    h.generateReply.mockResolvedValue({
      text: 'Choose a color for Pournami.',
      handoff: false,
    })

    await dispatchInboundToAiReply(ARGS)

    expect(h.engineSendInteractiveList).toHaveBeenCalledWith(
      expect.objectContaining({ buttonLabel: 'Choose color' }),
    )
    expect(h.engineSendInteractiveList).not.toHaveBeenCalledWith(
      expect.objectContaining({ buttonLabel: 'Language' }),
    )
  })

  it('does not stand down for automations when a product is pinned', async () => {
    h.state.autoResponders = [{ id: 'auto-1' }]
    h.loadAiConfig.mockResolvedValue(aiConfig({ fullAgentEnabled: false }))
    h.buildConversationContext.mockResolvedValue([
      { role: 'user', content: 'I want to buy' },
    ])
    h.generateReply.mockResolvedValue({
      text: 'Choose a color for Pournami.',
      handoff: false,
    })

    await dispatchInboundToAiReply(ARGS)

    expect(h.engineSendInteractiveList).toHaveBeenCalledWith(
      expect.objectContaining({ buttonLabel: 'Choose color' }),
    )
  })

  it('starts the order lists when this chat is paused but a product is pinned', async () => {
    h.state.conv = {
      assigned_agent_id: 'agent-9',
      ai_autoreply_disabled: true,
      ai_reply_count: 0,
      ai_product_focus: focusedConv(),
    }
    h.buildConversationContext.mockResolvedValue([
      { role: 'user', content: 'I want to buy' },
    ])
    h.generateReply.mockResolvedValue({
      text: 'Choose a color for Pournami.',
      handoff: false,
    })

    await dispatchInboundToAiReply(ARGS)

    expect(h.engineSendInteractiveList).toHaveBeenCalledWith(
      expect.objectContaining({ buttonLabel: 'Choose color' }),
    )
  })

  it('starts variant lists when the inbox agent quotes the card and types I want to buy', async () => {
    h.state.conv = {
      assigned_agent_id: 'agent-9',
      ai_autoreply_disabled: true,
      ai_reply_count: 0,
      ai_product_focus: focusedConv(),
    }

    const started = await startFocusedOrderForConversation({
      db: (
        await import('./admin-client')
      ).supabaseAdmin(),
      accountId: 'acct-1',
      userId: 'user-1',
      conversationId: 'conv-1',
      contactId: 'contact-1',
      focus: focusedConv() as import('@/lib/shopify/product-focus').ProductFocus,
      queryText: 'I want to buy',
    })

    expect(started).toBe(true)
    expect(h.engineSendInteractiveList).toHaveBeenCalledWith(
      expect.objectContaining({ buttonLabel: 'Choose color' }),
    )
    expect(h.state.updatePayload).toMatchObject({
      ai_product_focus: expect.objectContaining({
        handle: 'pournami-red',
        stage: 'collecting_variants',
      }),
    })
  })

  it('clears product focus and unlocks catalog search on a product switch', async () => {
    h.buildConversationContext.mockResolvedValue([
      { role: 'user', content: 'വേറെ saree' },
    ])
    h.generateReply.mockResolvedValue({
      text: 'Here are other sarees.',
      handoff: false,
    })

    await dispatchInboundToAiReply(ARGS)

    expect(h.state.updatePayload).toMatchObject({ ai_product_focus: null })
    expect(h.generateReply).toHaveBeenCalledWith(
      expect.objectContaining({
        tools: expect.arrayContaining([
          expect.objectContaining({ name: 'search_products' }),
        ]),
      }),
    )
    expect(h.generateReply.mock.calls[0][0].systemPrompt).toMatch(
      /latest customer message overrides/i,
    )
  })

  it('clears stale focus and skips the variant picker on new products kanik', async () => {
    h.state.conv = {
      assigned_agent_id: null,
      ai_autoreply_disabled: false,
      ai_reply_count: 0,
      ai_product_focus: focusedConv({
        handle: 'ag2664',
        title: 'AG2664 Coord',
        stage: 'collecting_variants',
      }),
    }
    h.getProductLive.mockResolvedValue({
      ...POURNAMI,
      id: 'gid://shopify/Product/2664',
      handle: 'ag2664',
      title: 'AG2664 Coord',
    })
    h.getProductFromCatalog.mockResolvedValue({
      ...POURNAMI,
      id: 'gid://shopify/Product/2664',
      handle: 'ag2664',
      title: 'AG2664 Coord',
    })
    h.buildConversationContext.mockResolvedValue([
      { role: 'user', content: 'new products kanik' },
    ])
    h.generateReply.mockResolvedValue({
      text: 'Here are some other options.',
      handoff: false,
    })

    await dispatchInboundToAiReply(ARGS)

    expect(h.state.updatePayload).toMatchObject({ ai_product_focus: null })
    expect(h.engineSendInteractiveList).not.toHaveBeenCalled()
    expect(h.handleInboundWhatsAppOrder).not.toHaveBeenCalled()
    expect(h.engineSendCtaUrl).not.toHaveBeenCalled()
    expect(h.generateReply).toHaveBeenCalledWith(
      expect.objectContaining({
        tools: expect.arrayContaining([
          expect.objectContaining({ name: 'search_products' }),
          expect.objectContaining({ name: 'list_new_arrivals' }),
        ]),
      }),
    )
    expect(h.generateReply.mock.calls[0][0].tools).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'get_product' }),
      ]),
    )
    expect(h.executeShopifyTool).toHaveBeenCalledWith(
      expect.anything(),
      'list_new_arrivals',
      {},
    )
  })

  it('clears stale focus and sends Shopify cards for catlog / list-all-products asks', async () => {
    h.state.conv = {
      assigned_agent_id: null,
      ai_autoreply_disabled: false,
      ai_reply_count: 0,
      ai_product_focus: focusedConv({
        handle: 'baby-electric-nail-trimmer-with-6-grinding-heads-safe-nail-care-kit',
        title: 'Baby Electric Nail Trimmer',
        stage: 'ready_to_confirm',
      }),
    }
    h.buildConversationContext.mockResolvedValue([
      { role: 'user', content: 'catlog pls' },
    ])
    h.generateReply.mockResolvedValue({
      text: 'Here are products from the store.',
      handoff: false,
    })

    await dispatchInboundToAiReply(ARGS)

    expect(h.state.updatePayload).toMatchObject({ ai_product_focus: null })
    expect(h.generateReply).toHaveBeenCalledWith(
      expect.objectContaining({
        tools: expect.arrayContaining([
          expect.objectContaining({ name: 'search_products' }),
          expect.objectContaining({ name: 'list_new_arrivals' }),
        ]),
      }),
    )
    expect(h.executeShopifyTool).toHaveBeenCalledWith(
      expect.anything(),
      'list_new_arrivals',
      {},
    )
  })

  it('keeps the focused product and picker on a variant change', async () => {
    h.buildConversationContext.mockResolvedValue([
      { role: 'user', content: 'same one in red, M' },
    ])

    await dispatchInboundToAiReply(ARGS)

    expect(h.generateReply).not.toHaveBeenCalled()
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({
        text: expect.stringMatching(/Red \/ M/),
      }),
    )
    expect(h.state.updatePayload?.ai_product_focus).not.toBeNull()
  })

  it('keeps focus on a Malayalam availability question and injects catalog facts', async () => {
    h.buildConversationContext.mockResolvedValue([
      { role: 'user', content: 'ഇത് available ആണോ?' },
    ])

    await dispatchInboundToAiReply(ARGS)

    expect(h.generateReply).not.toHaveBeenCalled()
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({
        text: expect.stringMatching(/സ്റ്റോക്ക്|available|in stock/i),
      }),
    )
    expect(h.state.updatePayload?.ai_product_focus).not.toBeNull()
  })

  it('skips the LLM for a complete material answer from catalog fabric', async () => {
    h.loadContactMemory.mockResolvedValue({
      profileSummary: '',
      lastSessionSummary: '',
      facts: {
        language: 'Malayalam',
        language_code: 'ml',
        language_script: 'native',
        language_locked: true,
      },
      notes: [],
      summarizedThroughAt: null,
      messageCountAtSummary: 0,
      conversationId: null,
    })
    h.getProductFromCatalog.mockResolvedValue({
      ...POURNAMI,
      attributes: [{ key: 'fabric', label: 'Fabric', value: 'Rayon' }],
    })
    h.buildConversationContext.mockResolvedValue([
      { role: 'user', content: 'ഇത് ഏത് material ആണ്?' },
    ])

    await dispatchInboundToAiReply(ARGS)

    expect(h.generateReply).not.toHaveBeenCalled()
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({
        text: 'ഇത് Rayon material ആണ്.',
      }),
    )
  })

  it('still uses generateReply for an open product question and passes a reply directive', async () => {
    h.buildConversationContext.mockResolvedValue([
      { role: 'user', content: 'how does this fit?' },
    ])
    h.generateReply.mockResolvedValue({
      text: 'It is a regular fit.',
      handoff: false,
    })

    await dispatchInboundToAiReply(ARGS)

    expect(h.generateReply).toHaveBeenCalled()
    const prompt = h.generateReply.mock.calls[0][0].systemPrompt as string
    expect(prompt).toMatch(/This-turn reply: Answer this other question only/)
    expect(prompt).toMatch(/Do not recap the product card/)
    expect(prompt).toMatch(/Current product facts/)
  })
})

const CORD_SET_CARD = {
  title: 'Aline Cord Set',
  imageUrl: 'https://cdn.example/cord.jpg',
  productUrl: 'https://shop.example/products/aline-cord-set',
  cartUrl: null,
  checkoutUrl: 'https://shop.example/cart/1:1?checkout',
  inStock: true,
  caption: 'Aline Cord Set\n500 INR\nStock in',
  handle: 'aline-cord-set',
}

describe('dispatchInboundToAiReply — commerce pending offers', () => {
  beforeEach(() => {
    h.loadShopifyConfig.mockResolvedValue({
      accountId: 'acct-1',
      shopDomain: 'acme.myshopify.com',
      accessToken: 'shpat_test',
      isActive: true,
      shopName: 'Acme',
      primaryDomain: 'https://shop.example',
      currency: 'INR',
      metaCatalogId: null,
      lastVerifiedAt: null,
      lastCatalogSyncAt: null,
      catalogProductCount: 2,
    })
  })

  it('holds inexact alternative cards and asks before sending', async () => {
    h.buildConversationContext.mockResolvedValue([
      { role: 'user', content: '499 cord set വേണം' },
    ])
    h.executeShopifyTool.mockResolvedValue({
      json: JSON.stringify({
        products: [{ title: 'Aline Cord Set', price: '500' }],
        note: 'No exact ₹499 match. Closest is ₹500. Offer once.',
      }),
      cards: [CORD_SET_CARD],
      exact: false,
    })
    h.generateReply.mockImplementation(async (args: { executeTool?: (name: string, args: Record<string, unknown>) => unknown }) => {
      if (args.executeTool) {
        await args.executeTool('search_products', { query: 'cord set', max_price: 499 })
      }
      return {
        text: '₹499-ന് exact Cord Set ഇല്ല. ₹500 option ഉണ്ട്. കാണിക്കട്ടെ?',
        handoff: false,
      }
    })

    await dispatchInboundToAiReply(ARGS)

    expect(h.engineSendCtaUrl).not.toHaveBeenCalled()
    expect(h.engineSendMedia).not.toHaveBeenCalled()
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({
        text: expect.stringMatching(/₹500|500/),
      }),
    )
    expect(h.persistCommerceTurn).toHaveBeenCalled()
    expect(h.state.commerceTurn).toMatchObject({
      pendingAction: 'SHOW_PRODUCT',
      requestedPrice: 499,
    })
  })

  it('replays the held alternative on ok without searching again', async () => {
    h.state.commerceTurn = {
      conversationId: 'conv-1',
      currentProduct: 'Aline Cord Set',
      requestedPrice: 499,
      alternativePrice: 500,
      lastOfferedCards: [CORD_SET_CARD],
      pendingAction: 'SHOW_PRODUCT',
      pendingQuestion: 'show_alternative',
      acceptedAlternative: false,
      unavailabilityTold: true,
    }
    h.buildConversationContext.mockResolvedValue([
      { role: 'assistant', content: '₹499 exact ഇല്ല. ₹500 option ഉണ്ട്. കാണിക്കട്ടെ?' },
      { role: 'user', content: 'ok' },
    ])
    h.generateReply.mockImplementation(async (args: { executeTool?: (name: string, args: Record<string, unknown>) => unknown }) => {
      if (args.executeTool) {
        await args.executeTool('search_products', { query: 'ok' })
      }
      return { text: 'Sure, ഇതാ ₹500 Cord Set', handoff: false }
    })

    await dispatchInboundToAiReply(ARGS)

    expect(h.executeShopifyTool).not.toHaveBeenCalled()
    expect(h.engineSendCtaUrl).toHaveBeenCalledWith(
      expect.objectContaining({
        headerImageUrl: 'https://cdn.example/cord.jpg',
        url: 'https://shop.example/cart/1:1?checkout',
      }),
    )
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({
        text: expect.not.stringMatching(/₹499-ന് exact|499 exact/),
      }),
    )
  })

  it('resends the known product photo without repeating unavailability', async () => {
    h.state.commerceTurn = {
      conversationId: 'conv-1',
      currentProduct: 'Aline Cord Set',
      requestedPrice: 499,
      alternativePrice: 500,
      lastOfferedCards: [CORD_SET_CARD],
      pendingAction: null,
      acceptedAlternative: true,
      unavailabilityTold: true,
    }
    h.buildConversationContext.mockResolvedValue([
      { role: 'user', content: 'photo please' },
    ])
    h.generateReply.mockResolvedValue({
      text: 'Sure, ഇതാ product photo',
      handoff: false,
    })

    await dispatchInboundToAiReply(ARGS)

    expect(h.executeShopifyTool).not.toHaveBeenCalled()
    expect(h.engineSendCtaUrl).toHaveBeenCalledWith(
      expect.objectContaining({
        headerImageUrl: 'https://cdn.example/cord.jpg',
      }),
    )
  })
})

