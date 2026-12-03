import { supabaseAdmin } from './admin-client'
import { bindOrderTools, type BoundOrderTools, type OrderToolContext } from '@/lib/orders/ai-tools'
import { whatsappOrderMessenger } from '@/lib/orders/confirm'
import { loadOrderAutomationSettings } from '@/lib/orders/reminders'
import { defaultOrderAutomationSettings } from '@/lib/orders/settings'
import { loadAiConfig } from './config'
import {
  applySwipeReplyContext,
  buildConversationContext,
  formatSwipeReplyNote,
  resolveInboundSwipeReply,
  SWIPE_REPLY_NOTE_PREFIX,
} from './context'
import {
  emptyContactMemory,
  formatCustomerMemoryBlock,
  loadContactMemory,
  persistLanguageLock,
} from './chat-memory'
import {
  applyLanguageLockToFacts,
  isLanguageChoiceOnly,
  resolveLanguageLock,
  type ChatLanguageLock,
} from './language-lock'
import {
  alreadySentLanguagePicker,
  buildLanguagePickerList,
  languageHelpAsk,
  languageLockConfirmation,
  languageWelcomeHi,
  priorCustomerQuestion,
} from './language-picker'
import { mergeKnowledgeSources, retrieveKnowledge } from './knowledge'
import { generateReply } from './generate'
import { buildSystemPrompt, FULL_AGENT_FALLBACK_REPLY } from './defaults'
import { speakableFirstName } from './customer-name'
import { buildHandoffSummary } from './handoff'
import { logAiUsage } from './usage'
import { latestUserMessage } from './query'
import { engineSendText, engineSendMedia, engineSendTypingIndicator, engineSendInteractiveButtons, engineSendInteractiveList, engineSendCtaUrl, engineSendCatalogMessage } from '@/lib/flows/meta-send'
import { scheduleConversationFollowUp } from './follow-up'
import { checkRateLimit, RATE_LIMITS } from '@/lib/rate-limit'
import {
  INBOUND_VOICE_PLACEHOLDER,
  resolveReplyChannels,
  type InboundModality,
} from './voice'
import { canSpeak as ttsReady, synthesizeSpeech } from './speech'
import { prepareIndicSpeechText, stripUrlsForSpeech } from './speech-text'
import { splitShoppingReply } from './shopping-voice'
import { isNewArrivalsAsk, isShopifyProductAsk, MAX_PRODUCT_CARDS } from '@/lib/ai/product-card-limit'
import {
  CHECKOUT_BUTTON_LABEL,
  VIEW_CART_BUTTON_LABEL,
  ctaBodyFromCard,
  parseProductCardButton,
  productCardCta,
  stripCheckoutUrlsFromReply,
} from './checkout-cta'
import type { ProductCardButtonMode } from '@/lib/shopify/types'
import { stripOrderUrlsFromReply } from './order-card'
import { detectSpokenIndicTarget } from './indic-language'
import { uploadGeneratedAudio } from '@/lib/elevenlabs/storage'
import {
  loadShopifyConfig,
  shopifyLlmTools,
  executeShopifyTool,
  retrieveShopifyStoreContent,
  matchProductsFromPhoto,
  toCard,
  getProductLive,
  getProductFromCatalog,
  catalogOnlyStoreConfig,
  isShopifyStoreConnected,
  buildCartOffer,
  resolveCartOfferItems,
  cartOfferFallbackText,
} from '@/lib/shopify'
import {
  resolveVariantPicker,
  parseVariantPickerAction,
  buildColorPickerRows,
  buildSizePickerRows,
  sizeRowsFromProduct,
  handleFromProductUrl,
  findVariant,
} from '@/lib/shopify/match-variant'
import {
  cardMatchesProductFocus,
  clearProductFocus,
  formatProductFocusNote,
  looksLikeNativeCartTalk,
  parseProductFocus,
  productFocusFromMessage,
  saveProductFocus,
  scopeMessagesToProductFocus,
  wantsProductOrder,
  type ProductFocus,
} from '@/lib/shopify/product-focus'
import { loadCommerceSettings } from '@/lib/shopify/commerce-config'
import { nativeCommerceEnabled } from '@/lib/commerce/types'
import {
  conversationHasPendingCommerceOrder,
  handleInboundWhatsAppOrder,
  tryCompleteCommerceAddress,
  tryCompleteCommerceDiscount,
  tryCompleteCommerceEmail,
} from '@/lib/commerce/checkout'
import { webhookMessageFromInboundCart } from '@/lib/commerce/inbound-order'
import { retailerIdForVariant } from '@/lib/shopify/retailer-id'
import type { CartOffer, ShopifyOrderCard, ShopifyProductCard, ShopifyProductHit, ShopifyStoreConfig, ShopifyVariantHit } from '@/lib/shopify'
import { rehostPublicImage } from '@/lib/storage/generated-media'
import type { ExecuteLlmTool, LlmToolDef } from './providers/shared'
import type { AiConfig, ChatMessage } from './types'
import type { SupabaseClient } from '@supabase/supabase-js'
import { INTERACTIVE_LIMITS } from '@/lib/whatsapp/meta-api'
import type { InteractiveListRow } from '@/lib/whatsapp/interactive'
import type { RetailerIdSource } from '@/lib/shopify/retailer-id'
import {
  buildCartOfferButtons,
  buildProductOrderButtons,
  buildShowMoreButtons,
  lastMessageHasAction,
  WACRM_CHAT_BUTTON_IDS,
} from './chat-buttons'
import {
  loadCatalogCardQueue,
  persistCatalogCardQueue,
} from './catalog-card-queue'
import { isShowMoreAsk, splitProductCardPage } from './product-card-page'
import { isWhatsAppCatalogRequest, wantsWhatsAppCatalog } from './catalog-intent'
import {
  loadCatalogSalesMode,
  recordShownRecommendationEvents,
} from '@/lib/catalog/intelligence/recommend'
import { mergeAndPersistShoppingContext, loadShoppingContext, emptyShoppingContext, formatSalesSnapshot } from '@/lib/catalog/intelligence/shopping-context'
import {
  classifySalesTurn,
  shouldPersistSalesContext,
  unlocksCatalogBrowse,
  STORE_POLICY_TOPIC,
  CHECKOUT_LINK_INTENT,
  BROWSE_CATALOG_INTENT,
} from '@/lib/shopify/sales-turn'
import {
  resolveSalesPatternGuidance,
  type SalesPatternRetrievalMode,
  type RetrievedSalesPattern,
} from '@/lib/ai/intelligence/retrieve-sales-patterns'
import { recordSalesPatternUsage } from '@/lib/ai/intelligence/record-sales-pattern-usage'
import {
  recordAiBehaviorAssignment,
  resolveAiBehaviorForReply,
} from '@/lib/ai/intelligence/assign-ai-behavior'
import { parseRequestedPrice } from '@/lib/shopify/rank'
import {
  acceptedOfferReplyDirective,
  clearCommerceTurn,
  commerceTurnFromHeldOffer,
  isImmediateShowAsk,
  loadCommerceTurn,
  offeredCardsToReplay,
  persistCommerceTurn,
  photoReuseReplyDirective,
  resolveCommerceFollowUp,
  type CommerceTurn,
} from './commerce-turn'
import { formatCurrentProductFacts } from '@/lib/shopify/product-facts'
import { buildFocusedFactReply, focusedReplyDirective } from '@/lib/shopify/sales-reply'
import { recordCatalogProductEvents } from '@/lib/catalog/analytics/events'

interface DispatchArgs {
  /** Tenancy key — drives config, contact, and whatsapp_config lookups. */
  accountId: string
  conversationId: string
  contactId: string
  /** The account's WhatsApp config owner, used for the outbound send's
   *  audit columns (mirrors how the flow runner passes it through). */
  configOwnerUserId: string
  /** Inbound modality after STT. Voice notes that produced a transcript
   *  still count as `audio` so `voice_reply_mode=same` speaks back. */
  inboundContentType?: InboundModality
  /** Meta `messages.id` from the inbound webhook. Used to show WhatsApp
   *  typing before the reply is generated. */
  inboundMetaMessageId?: string
  /** Inbound image URL (mirrored or Meta CDN) for catalog photo confirm. */
  inboundMediaUrl?: string | null
  /** Meta media id when the URL is not a public HTTPS link. */
  inboundMediaId?: string | null
  /** WhatsApp Cloud API token for downloading inbound media. */
  inboundAccessToken?: string | null
  /** True when this is the contact's first customer-sent message in the thread. */
  isFirstInbound?: boolean
}

/**
 * AI auto-reply for a freshly-arrived inbound message.
 *
 * Invoked from the WhatsApp webhook's `after()` block, only when no
 * deterministic flow consumed the message (flows win). Mirrors the flow
 * runner's contract: it owns its try/catch and NEVER throws — a failing
 * or slow LLM call must not affect the webhook's 200 to Meta.
 *
 * Eligibility gates (any → silent no-op):
 *   - AI off / auto-reply disabled for the account
 *   - a human agent is assigned (they own the thread)
 *   - auto-reply was disabled for this conversation (prior handoff)
 *     unless full-agent mode is on
 *   - the per-conversation reply cap is reached, unless full-agent
 *     mode is on or the account is set to unlimited
 *   - there's nothing to reply to
 *
 * The 24h WhatsApp session window is inherently open here — we're
 * reacting to a customer message that just landed — so no separate
 * window check is needed.
 */
export async function dispatchInboundToAiReply(
  args: DispatchArgs,
): Promise<void> {
  const {
    accountId,
    conversationId,
    contactId,
    configOwnerUserId,
    inboundContentType = 'text',
    inboundMetaMessageId,
    inboundMediaUrl,
    inboundMediaId,
    inboundAccessToken,
    isFirstInbound = false,
  } = args

  const db = supabaseAdmin()
  const turnStartedAt = new Date()
  try {

    const config = await loadAiConfig(db, accountId)
    if (!config || !config.autoReplyEnabled) return

    const { data: conv, error: convErr } = await db
      .from('conversations')
      .select('assigned_agent_id, ai_autoreply_disabled, ai_reply_count, ai_product_focus')
      .eq('id', conversationId)
      .maybeSingle()
    if (convErr || !conv) return
    const pinnedFocus = parseProductFocus(
      (conv as { ai_product_focus?: unknown }).ai_product_focus,
    )
    // A human assignee owns free-form chat — but an agent-pinned Shopify
    // product is an explicit handoff to the shopper bot (text or voice buy).
    if (conv.assigned_agent_id && !pinnedFocus) return
    // Per-chat pause (header AI off / Take over) wins for free-form chat.
    // Pinning a product card ("Focusing AI") is the agent handing that SKU
    // to the order bot, so buy / variant turns still run.
    if (conv.ai_autoreply_disabled && !pinnedFocus) return

    const { data: liveCalls } = await db
      .from('calls')
      .select('id')
      .eq('conversation_id', conversationId)
      .in('status', ['connecting', 'in_progress'])
      .limit(1)
    if (liveCalls && liveCalls.length > 0) return

    // Cheap early-out; the authoritative cap check is the atomic claim
    // below (this read can race a concurrent inbound). Full-agent owns
    // the thread — a silent cap looks like a dead bot.
    if (
      !config.fullAgentEnabled &&
      !config.autoReplyUnlimited &&
      conv.ai_reply_count >= config.autoReplyMaxPerConversation
    )
      return

    const swipeReply = await resolveInboundSwipeReply(
      db,
      conversationId,
      inboundMetaMessageId,
    )
    let messages = await buildConversationContext(db, conversationId)
    if (messages.length === 0) {
      if (inboundContentType !== 'audio') return
      messages.push({ role: 'user', content: INBOUND_VOICE_PLACEHOLDER })
    }
    messages = applySwipeReplyContext(messages, swipeReply.quotedParent)

    // Account-wide throttle on the shared BYO key. The per-conversation
    // cap bounds one thread; this bounds a burst across many threads.
    // Going over the budget logs a warning but still replies — dropping
    // the turn was how overlapping voice notes never got an answer.
    const acctLimit = checkRateLimit(
      `ai-autoreply:${accountId}`,
      RATE_LIMITS.aiAutoReplyAccount,
    )
    if (!acctLimit.success) {
      console.warn(
        `[ai auto-reply] account ${accountId} is above the per-account budget — still replying so overlapping customers are not dropped.`,
      )
    }

    // Show typing before the slow retrieve/generate/TTS work so the
    // customer sees the WhatsApp animation instead of a silent wait.
    if (config.typingIndicatorEnabled && inboundMetaMessageId) {
      await engineSendTypingIndicator({
        accountId,
        inboundMessageId: inboundMetaMessageId,
      })
    }

    const shopify = await loadShopifyConfig(db, accountId).catch((err) => {
      console.error('[ai auto-reply] loadShopifyConfig failed:', err)
      return null
    })
    const commerce = await loadCommerceSettings(db, accountId).catch((err) => {
      console.warn('[ai auto-reply] loadCommerceSettings failed:', err)
      return null
    })
    const isShopifyActive = isShopifyStoreConnected(shopify)
    const nativeCommerce =
      !isShopifyActive &&
      nativeCommerceEnabled({
        metaCatalogId: commerce?.metaCatalogId ?? shopify?.metaCatalogId,
        waPaymentConfigurationName: commerce?.waPaymentConfigurationName,
      })
    const catalogConfig = shopify
      ? {
          ...shopify,
          productCardButton:
            shopify.productCardButton ?? commerce?.productCardButton ?? 'checkout',
        }
      : catalogOnlyStoreConfig(accountId, {
          metaCatalogId: commerce?.metaCatalogId ?? null,
          productCardButton: commerce?.productCardButton ?? 'checkout',
        })

    const queryText = latestUserMessage(messages)
    const contactMemory = await loadContactMemory(db, accountId, contactId).catch(
      (err) => {
        console.warn('[ai auto-reply] loadContactMemory failed:', err)
        return emptyContactMemory()
      },
    )
    const resolvedLanguage = resolveLanguageLock({
      customerText: queryText,
      stored: contactMemory.facts,
    })
    let memoryForPrompt = contactMemory
    if (resolvedLanguage.lock && resolvedLanguage.changed) {
      try {
        memoryForPrompt = await persistLanguageLock({
          db,
          accountId,
          contactId,
          conversationId,
          lock: resolvedLanguage.lock,
          existing: contactMemory,
        })
      } catch (err) {
        console.warn('[ai auto-reply] persistLanguageLock failed:', err)
        memoryForPrompt = {
          ...contactMemory,
          facts: applyLanguageLockToFacts(contactMemory.facts, resolvedLanguage.lock),
        }
      }
    }
    const replyLanguage = resolvedLanguage.lock
    const customerMemory = formatCustomerMemoryBlock(memoryForPrompt) || null

    const { data: contactRow } = await db
      .from('contacts')
      .select('name, phone')
      .eq('id', contactId)
      .eq('account_id', accountId)
      .maybeSingle()

    const sendArgsBase = {
      accountId,
      userId: configOwnerUserId,
      conversationId,
      contactId,
    }
    const customerName = speakableFirstName(contactRow?.name)
    const languageChoiceOnly = isLanguageChoiceOnly(queryText)

    if (
      isFirstInbound &&
      !replyLanguage?.locked &&
      !languageChoiceOnly &&
      !pinnedFocus &&
      !alreadySentLanguagePicker(messages)
    ) {
      await sendWelcomeLanguagePicker({
        sendArgs: sendArgsBase,
        firstName: customerName,
      })
      return
    }

    if (languageChoiceOnly && replyLanguage?.locked) {
      await engineSendText({
        ...sendArgsBase,
        text: languageLockConfirmation(replyLanguage),
        aiGenerated: true,
      })
      if (!priorCustomerQuestion(messages)) {
        await engineSendText({
          ...sendArgsBase,
          text: languageHelpAsk(replyLanguage),
          aiGenerated: true,
        })
        return
      }
    }

    const sendArgs: SendArgs =
      swipeReply.quotedParent && inboundMetaMessageId
        ? {
            ...sendArgsBase,
            contextMessageId: inboundMetaMessageId,
            replyToMessageId: swipeReply.inboundId ?? undefined,
          }
        : sendArgsBase

    const showMoreTap = lastMessageHasAction(
      messages,
      WACRM_CHAT_BUTTON_IDS.showMore,
    )
    const showMoreAsk = showMoreTap || isShowMoreAsk(queryText)
    if (showMoreAsk && shopify) {
      let queued: ShopifyProductCard[] = []
      try {
        queued = await loadCatalogCardQueue(
          db,
          accountId,
          contactId,
          conversationId,
        )
      } catch (err) {
        console.warn('[ai auto-reply] catalog card queue load failed:', err)
      }
      if (queued.length > 0) {
        if (!(await claimReplySlot(db, conversationId, config))) return
        await sendProductRecPage({
          db,
          config,
          conv,
          conversationId,
          contactId,
          accountId,
          sendArgs,
          cards: queued,
          shopify: catalogConfig,
          text: SHOW_MORE_PAGE_TEXT,
          messages,
          wantsText: true,
          wantsAudio: false,
          audioSent: false,
        })
        return
      }
      if (showMoreTap) {
        if (!(await claimReplySlot(db, conversationId, config))) return
        await engineSendText({
          ...sendArgs,
          text: SHOW_MORE_EMPTY_TEXT,
          aiGenerated: true,
        })
        return
      }
    }

    // Deterministic, user-configured responders win over the LLM for
    // typed messages — unless full-agent mode is on. Voice notes and
    // images skip that stand-down: they are the agent's job. Language
    // picker taps also skip it so the lock can persist.
    if (
      !config.fullAgentEnabled &&
      inboundContentType === 'text' &&
      !languageChoiceOnly &&
      !pinnedFocus
    ) {
      const { data: autoResponders } = await db
        .from('automations')
        .select('id')
        .eq('account_id', accountId)
        .eq('is_active', true)
        .in('trigger_type', ['new_message_received', 'keyword_match'])
        .limit(1)
      if (autoResponders && autoResponders.length > 0) return
    }

    const retrieveText = priorCustomerQuestion(messages) || queryText
    const browsingOtherProducts = lastMessageHasAction(
      messages,
      WACRM_CHAT_BUTTON_IDS.products,
    )
    const isStorePolicyAsk = STORE_POLICY_TOPIC.test(retrieveText)
    const [manualKnowledge, storeContent] = await Promise.all([
      retrieveKnowledge(db, accountId, config, retrieveText),
      shopify && (!pinnedFocus || browsingOtherProducts || isStorePolicyAsk)
        ? retrieveShopifyStoreContent(db, accountId, retrieveText, 5)
        : Promise.resolve([] as string[]),
    ])
    const knowledge = mergeKnowledgeSources(retrieveText, storeContent, manualKnowledge)

    if (nativeCommerce && queryText.trim()) {
      const handledEmail = await tryCompleteCommerceEmail({
        db,
        accountId,
        userId: configOwnerUserId,
        conversationId,
        contactId,
        contactPhone: contactRow?.phone ?? null,
        text: queryText,
      })
      if (handledEmail) return
      const handledDiscount = await tryCompleteCommerceDiscount({
        db,
        accountId,
        userId: configOwnerUserId,
        conversationId,
        contactId,
        text: queryText,
      })
      if (handledDiscount) return
      const handledAddress = await tryCompleteCommerceAddress({
        db,
        accountId,
        userId: configOwnerUserId,
        conversationId,
        contactId,
        contactName: contactRow?.name ?? null,
        text: queryText,
      })
      if (handledAddress) return
    }

    if (await conversationHasPendingCommerceOrder(db, accountId, conversationId)) {
      return
    }

    const productCards: ShopifyProductCard[] = []
    const orderCards: ShopifyOrderCard[] = []
    const cartOfferHolder: { value: CartOffer | null } = { value: null }
    const catalogHolder: { value: boolean } = { value: false }
    const metaCatalogId = (
      commerce?.metaCatalogId ?? shopify?.metaCatalogId
    )?.trim()
    const whatsappCatalog = Boolean(metaCatalogId)
    const imageTurn = inboundContentType === 'image'
    const productsTap = lastMessageHasAction(
      messages,
      WACRM_CHAT_BUTTON_IDS.products,
    )
    const continueChatTap = lastMessageHasAction(
      messages,
      WACRM_CHAT_BUTTON_IDS.continueChat,
    )
    const moreOptionsTap = lastMessageHasAction(
      messages,
      WACRM_CHAT_BUTTON_IDS.moreOptions,
    )
    const confirmTap = lastMessageHasAction(
      messages,
      WACRM_CHAT_BUTTON_IDS.confirmOrder,
    )
    let productFocus = productsTap
      ? null
      : parseProductFocus(
          (conv as { ai_product_focus?: unknown }).ai_product_focus,
        )
    if (
      !productFocus &&
      !productsTap &&
      swipeReply.quotedParent
    ) {
      const fromQuote = productFocusFromMessage(swipeReply.quotedParent)
      if (fromQuote) {
        productFocus = {
          ...fromQuote,
          stage: 'focused',
          setBy: 'reply_draft',
        }
      }
    }
    if (productsTap && parseProductFocus(
      (conv as { ai_product_focus?: unknown }).ai_product_focus,
    )) {
      await clearProductFocus(db, conversationId)
    }
    if (continueChatTap && productFocus) {
      productFocus = {
        ...productFocus,
        stage: 'focused',
      }
      await saveProductFocus(db, conversationId, productFocus)
    }
    let shopping = emptyShoppingContext()
    try {
      shopping = await loadShoppingContext(db, accountId, contactId)
    } catch (err) {
      console.warn('[ai auto-reply] loadShoppingContext failed:', err)
    }
    let commerceTurn: CommerceTurn | null = null
    try {
      commerceTurn = await loadCommerceTurn(db, accountId, contactId, conversationId)
    } catch (err) {
      console.warn('[ai auto-reply] loadCommerceTurn failed:', err)
    }
    const salesTurn = classifySalesTurn(queryText, {
      hasFocus: Boolean(productFocus),
      moreOptions: moreOptionsTap || productsTap,
    })
    if (
      commerceTurn &&
      (productsTap ||
        moreOptionsTap ||
        salesTurn.kind === 'product_switch' ||
        salesTurn.kind === 'budget_change' ||
        unlocksCatalogBrowse(salesTurn.kind))
    ) {
      try {
        await clearCommerceTurn(db, accountId, contactId, conversationId)
      } catch (err) {
        console.warn('[ai auto-reply] clearCommerceTurn failed:', err)
      }
      commerceTurn = null
    }
    const commerceFollow = resolveCommerceFollowUp(queryText, commerceTurn)
    const replayHeldCards =
      commerceFollow === 'accept_show' || commerceFollow === 'request_image'
    const immediateShow = isImmediateShowAsk(queryText)
    if (replayHeldCards) {
      productCards.push(...offeredCardsToReplay(commerceTurn))
    }
    const heldOffer: { cards: ShopifyProductCard[] } = { cards: [] }
    const catalogSeed =
      productFocus?.handle ?? shopping.selectedIds[0] ?? null
    if (productFocus && unlocksCatalogBrowse(salesTurn.kind)) {
      if (salesTurn.kind === 'product_switch') {
        shopping = {
          ...shopping,
          rejectedIds: [
            productFocus.handle,
            ...shopping.selectedIds,
            ...shopping.rejectedIds,
          ],
        }
      }
      await clearProductFocus(db, conversationId)
      productFocus = null
    }
    if (shouldPersistSalesContext(salesTurn.kind)) {
      try {
        shopping = await mergeAndPersistShoppingContext(db, {
          accountId,
          contactId,
          conversationId,
          previous: shopping,
          text: queryText,
          rejectedIds:
            salesTurn.kind === 'product_switch' ? shopping.rejectedIds : undefined,
          seedId:
            salesTurn.kind === 'substitution' || salesTurn.kind === 'variant_change'
              ? catalogSeed
              : undefined,
          nextAction: salesTurn.nextAction,
          unresolvedQuestion:
            salesTurn.kind === 'product_question'
              ? queryText.trim().slice(0, 240)
              : null,
        })
      } catch (err) {
        console.warn('[ai auto-reply] shopping merge failed:', err)
      }
    }
    if (
      productFocus &&
      shopify &&
      !continueChatTap &&
      (confirmTap || salesTurn.kind === 'purchase')
    ) {
      if (!(await claimReplySlot(db, conversationId, config))) return
      const handed = await handoffFocusedPurchase({
        db,
        shopify: catalogConfig,
        sendArgs,
        conversationId,
        focus: productFocus,
        queryText,
        confirmTap,
        nativeCommerce,
        retailerIdSource: commerce?.retailerIdSource,
        catalogId: commerce?.metaCatalogId ?? shopify.metaCatalogId,
        contactPhone: contactRow?.phone ?? null,
        contactName: contactRow?.name ?? null,
      })
      if (handed) return
    }
    if (productFocus) {
      const scoped = scopeMessagesToProductFocus(messages, productFocus)
      messages.splice(0, messages.length, ...scoped)
      if (!messages.some((m) => m.content.startsWith('Replying to product:'))) {
        messages.unshift({
          role: 'assistant',
          content: formatProductFocusNote(productFocus),
        })
      }
    }
    const swipeNote = formatSwipeReplyNote(swipeReply.quotedParent)
    if (
      swipeNote &&
      !messages.some((m) => m.content.startsWith(SWIPE_REPLY_NOTE_PREFIX))
    ) {
      messages.unshift({ role: 'assistant', content: swipeNote })
    }
    let focusedHit: ShopifyProductHit | null = null
    if (productFocus) {
      try {
        const focusedLive = await getProductFromCatalog(
          db,
          catalogConfig,
          productFocus.handle,
        )
        if (focusedLive) {
          focusedHit = focusedLive
          const selected = variantFromFocus(focusedLive, productFocus)
          productCards.push(
            toCard(focusedLive, commerce?.retailerIdSource ?? 'sku', selected),
          )
        }
      } catch (err) {
        console.warn('[ai auto-reply] focused product load failed:', err)
      }
    }
    const shopifyTools = bindShopifyTools(
      db,
      shopify,
      contactRow?.phone ?? null,
      productCards,
      {
        accountId,
        metaCatalogId: commerce?.metaCatalogId ?? shopify?.metaCatalogId ?? null,
        imageTurn,
        customerImageUrl: inboundMediaUrl,
        customerMediaId: inboundMediaId,
        accessToken: inboundAccessToken,
        apiKey: config.provider === 'openai' ? config.apiKey : null,
        conversationId,
        contactId,
        cartOffer: cartOfferHolder,
        retailerIdSource: commerce?.retailerIdSource,
        whatsappCatalog,
        sendCatalog: catalogHolder,
        orderCards,
        customerInterest: {
          products: memoryForPrompt.facts.products,
          preferences: memoryForPrompt.facts.preferences,
          intent: memoryForPrompt.facts.intent,
        },
        customerText: queryText,
        focusedHandle: productFocus?.handle ?? null,
        nativeCommerce: nativeCommerce && !productFocus,
        replayHeldCards,
        immediateShow,
        heldOffer,
        shopping: {
          maxPrice: shopping.maxPrice,
          minPrice: shopping.minPrice,
          seedId: shopping.selectedIds[0] ?? catalogSeed,
          optionValue: shopping.option?.value ?? shopping.colors[0] ?? null,
          rejectedIds: shopping.rejectedIds,
        },
      },
    )

    const orderTools = await bindOrderToolsForTurn(db, {
      accountId,
      conversationId,
      contactId,
      contactPhone: contactRow?.phone ?? null,
      customerText: queryText,
      inboundMessageId: inboundMetaMessageId ?? null,
      turnStartedAt,
      language: replyLanguage?.code ?? null,
    })
    const turnTools = mergeToolSets(shopifyTools, orderTools)

    let photoMatches: Awaited<ReturnType<typeof matchProductsFromPhoto>> | undefined
    if (imageTurn) {
      try {
        photoMatches = await matchProductsFromPhoto(
          db,
          catalogConfig,
          latestUserMessage(messages),
          {
            customerImageUrl: inboundMediaUrl,
            customerMediaId: inboundMediaId,
            accessToken: inboundAccessToken,
            apiKey: config.provider === 'openai' ? config.apiKey : null,
          },
        )
        if (!productFocus) {
          for (const hit of await hydrateCardImages(shopify, photoMatches)) {
            productCards.push(hit)
          }
        }
      } catch (err) {
        console.error('[ai auto-reply] matchProductsFromPhoto failed:', err)
        photoMatches = []
      }
    }

    const salesSnapshot = formatSalesSnapshot(shopping, productFocus, commerceTurn)
    const productFacts = focusedHit
      ? formatCurrentProductFacts(focusedHit, productFocus)
      : ''
    let salesGuidance: string | null = null
    let salesPatternMatches: RetrievedSalesPattern[] = []
    let salesPatternMode: SalesPatternRetrievalMode = 'off'
    try {
      const resolved = await resolveSalesPatternGuidance(db, {
        accountId,
        salesTurn,
        queryText,
        shopping,
        productId: productFocus?.handle ?? shopping.selectedIds[0] ?? null,
      })
      salesPatternMode = resolved.mode
      salesGuidance = resolved.salesGuidance
      salesPatternMatches = resolved.matches
    } catch (err) {
      console.warn('[ai auto-reply] sales pattern retrieval failed')
      void err
    }
    let behaviorGuidance: string | null = null
    let pendingBehaviorAssignment: Awaited<
      ReturnType<typeof resolveAiBehaviorForReply>
    >['pendingAssignment'] = null
    const commerceDirective =
      commerceFollow === 'accept_show'
        ? acceptedOfferReplyDirective()
        : commerceFollow === 'request_image'
          ? photoReuseReplyDirective()
          : null
    const replyDirective = commerceDirective ?? focusedReplyDirective(salesTurn)
    const factReply =
      focusedHit && productFocus
        ? buildFocusedFactReply({
            topic: salesTurn.topic,
            kind: salesTurn.kind,
            ask: queryText,
            hit: focusedHit,
            focus: productFocus,
            language: replyLanguage,
          })
        : null
    if (factReply && shouldPersistSalesContext(salesTurn.kind)) {
      try {
        shopping = await mergeAndPersistShoppingContext(db, {
          accountId,
          contactId,
          conversationId,
          previous: shopping,
          nextAction: factReply.nextAction,
          unresolvedQuestion:
            factReply.nextAction === 'wait_for_customer'
              ? null
              : (shopping.unresolvedQuestion ?? queryText.trim().slice(0, 240)),
        })
      } catch (err) {
        console.warn('[ai auto-reply] fact-reply shopping persist failed:', err)
      }
    }
    if (!factReply && salesPatternMode !== 'shadow') {
      try {
        const resolvedBehavior = await resolveAiBehaviorForReply(db, {
          accountId,
          conversationId,
          salesTurn,
          queryText,
          salesGuidance,
          factReply: false,
        })
        salesGuidance = resolvedBehavior.salesGuidance
        behaviorGuidance = resolvedBehavior.behaviorGuidance
        pendingBehaviorAssignment = resolvedBehavior.pendingAssignment
      } catch (err) {
        console.warn('[ai auto-reply] ai behavior resolve failed')
        void err
      }
    }
    const systemPrompt = withExtraRules(buildSystemPrompt({
      userPrompt: config.systemPrompt,
      mode: 'auto_reply',
      knowledge,
      catalog: true,
      shopify: Boolean(shopify),
      nativeCommerce,
      whatsappCatalog,
      photoMatches,
      customerName,
      firstInbound: isFirstInbound,
      shopName: shopify?.shopName,
      customerMemory,
      replyLanguage,
      productFocus,
      salesSnapshot,
      salesGuidance,
      behaviorGuidance,
      productFacts,
      replyDirective,
    }), orderTools.promptRules)

    const channels = resolveReplyChannels(
      config.voiceReplyMode,
      inboundContentType,
    )
    const fullAgentInboundVoice =
      config.fullAgentEnabled &&
      inboundContentType === 'audio' &&
      ttsReady(config)
    const wantsAudio = channels.includes('audio') || fullAgentInboundVoice
    const wantsText = channels.includes('text')

    // Realtime has no tool loop. Catalog product tools are always bound,
    // so voice replies go through generateCustomerFacingReply.

    let text: string
    let handoff: boolean
    if (factReply) {
      text = factReply.text
      handoff = false
    } else {
      const generated = await generateCustomerFacingReply({
        db,
        config,
        accountId,
        conversationId,
        systemPrompt,
        messages,
        knowledge,
        catalog: true,
        shopify: Boolean(shopify),
        nativeCommerce: nativeCommerce && !productFocus,
        whatsappCatalog,
        photoMatches,
        customerName,
        firstInbound: isFirstInbound,
        shopName: shopify?.shopName,
        customerMemory,
        replyLanguage,
        productFocus,
        salesSnapshot,
        salesGuidance,
        behaviorGuidance,
        productFacts,
        replyDirective,
        tools: turnTools.tools,
        executeTool: turnTools.executeTool,
        extraSystemRules: orderTools.promptRules,
      })
      text = generated.text
      handoff = generated.handoff
      if (salesGuidance && salesPatternMatches.length > 0) {
        void recordSalesPatternUsage(db, {
          accountId,
          conversationId,
          matches: salesPatternMatches,
        })
      }
      if (pendingBehaviorAssignment && generated.text) {
        void recordAiBehaviorAssignment(db, pendingBehaviorAssignment)
      }
    }

    let cartOffer = nativeCommerce || productFocus
      ? null
      : moreOptionsTap
        ? null
        : cartOfferHolder.value
    if (
      !cartOffer &&
      !moreOptionsTap &&
      !productFocus &&
      shopify &&
      confirmTap &&
      !nativeCommerce
    ) {
      const items = await resolveCartOfferItems({
        db,
        conversationId,
        cards: productCards,
      })
      cartOffer = buildCartOffer(shopify.primaryDomain, items)
    }

    if (nativeCommerce && !productFocus && confirmTap && !text?.trim()) {
      await engineSendText({
        ...sendArgs,
        text: 'Add the items to your WhatsApp cart, then tap Send order. I’ll send a Review and Pay bill in this chat.',
        aiGenerated: true,
      })
      await sendProductCards(sendArgs, productCards, catalogConfig, {
        focus: productFocus,
        db,
      })
      await sendOrderCards(sendArgs, orderCards)
      return
    }

    if ((handoff || !text) && !(confirmTap && cartOffer)) {
      await maybeHandoff(db, config, conv, conversationId, messages)
      return
    }

    if (!(await claimReplySlot(db, conversationId, config))) return

    const { chatText, voiceText } = splitShoppingReply(text ?? '')
    const replyText =
      confirmTap && cartOffer && (!(chatText ?? '').trim() || handoff)
        ? cartOfferFallbackText(cartOffer.items)
        : chatText || voiceText || text
    const rawCustomerText = stripReplyLinkUrls(
      replyText,
      productCards,
      orderCards,
      [cartOffer?.cartUrl, cartOffer?.checkoutUrl],
    ).trim()
    const textForCustomer = productFocus && looksLikeNativeCartTalk(rawCustomerText)
      ? ''
      : rawCustomerText || FULL_AGENT_FALLBACK_REPLY

    const catalogBrowseAsk =
      BROWSE_CATALOG_INTENT.test(queryText) ||
      wantsWhatsAppCatalog({
        customerText: queryText,
        replyText: textForCustomer,
        messages,
        toolRequested: catalogHolder.value,
      })
    if (heldOffer.cards.length > 0 && contactId) {
      const altPrice = priceFromCardCaption(heldOffer.cards[0]?.caption)
      commerceTurn = commerceTurnFromHeldOffer({
        conversationId,
        query: queryText,
        requestedPrice: parseRequestedPrice(queryText) ?? undefined,
        alternativePrice: altPrice,
        currentProduct: heldOffer.cards[0]?.title,
        cards: heldOffer.cards,
      })
      try {
        await persistCommerceTurn(
          db,
          accountId,
          contactId,
          conversationId,
          commerceTurn,
        )
      } catch (err) {
        console.warn('[ai auto-reply] persist held commerce turn failed:', err)
      }
    } else if (replayHeldCards && commerceTurn && contactId) {
      commerceTurn = {
        ...commerceTurn,
        pendingAction: null,
        pendingQuestion: null,
        acceptedAlternative:
          commerceFollow === 'accept_show' || commerceTurn.acceptedAlternative,
      }
      try {
        await persistCommerceTurn(
          db,
          accountId,
          contactId,
          conversationId,
          commerceTurn,
        )
      } catch (err) {
        console.warn('[ai auto-reply] persist accepted commerce turn failed:', err)
      }
    }
    if (
      !replayHeldCards &&
      !heldOffer.cards.length &&
      catalogBrowseAsk &&
      shopify &&
      productCards.length === 0 &&
      !cartOffer &&
      !productFocus &&
      shopifyTools.executeTool
    ) {
      try {
        await shopifyTools.executeTool('list_new_arrivals', {})
      } catch (err) {
        console.warn('[ai auto-reply] catalog product cards failed:', err)
      }
    } else if (
      !replayHeldCards &&
      !heldOffer.cards.length &&
      unlocksCatalogBrowse(salesTurn.kind) &&
      shopify &&
      productCards.length === 0 &&
      !cartOffer &&
      !productFocus &&
      shopifyTools.executeTool
    ) {
      try {
        if (shopping.categoryHint) {
          await shopifyTools.executeTool('search_products', {
            query: shopping.categoryHint,
          })
        } else if (
          isShopifyProductAsk(queryText) &&
          !isWhatsAppCatalogRequest(queryText) &&
          !isNewArrivalsAsk(queryText) &&
          !BROWSE_CATALOG_INTENT.test(queryText)
        ) {
          await shopifyTools.executeTool('search_products', {
            query: queryText,
          })
        } else {
          await shopifyTools.executeTool('list_new_arrivals', {})
        }
      } catch (err) {
        console.warn('[ai auto-reply] product switch catalog cards failed:', err)
      }
    } else if (
      !replayHeldCards &&
      !heldOffer.cards.length &&
      inboundContentType === 'audio' &&
      shopify &&
      productCards.length === 0 &&
      !cartOffer &&
      !productFocus &&
      isShopifyProductAsk(queryText) &&
      shopifyTools.executeTool
    ) {
      try {
        await shopifyTools.executeTool('search_products', { query: queryText })
      } catch (err) {
        console.warn('[ai auto-reply] voice product search failed:', err)
      }
    }
    const pickerTap = parseVariantPickerAction(queryText)
    const hasVoiceScript = Boolean(voiceText)
    const compiledVoice =
      ttsReady(config) &&
      (config.voiceReplyMode !== 'text' || fullAgentInboundVoice) &&
      (hasVoiceScript || wantsAudio)

    const languageHint =
      replyLanguage?.code ??
      detectSpokenIndicTarget(latestUserMessage(messages))?.elevenlabs
    const spokenSource = voiceText || (compiledVoice ? textForCustomer : replyText)
    const spokenText = prepareIndicSpeechText(
      stripUrlsForSpeech(spokenSource),
      languageHint,
    )
    const canSpeak = ttsReady(config) && Boolean(spokenText)
    const speakAfterText = hasVoiceScript && compiledVoice

    const sendShoppingAudio = async () => {
      if (!canSpeak) return false
      try {
        const spoken = await synthesizeSpeech({
          config,
          text: spokenText,
          whatsapp: true,
          languageHint,
        })
        const stored = await uploadGeneratedAudio({
          accountId,
          bytes: spoken.bytes,
          mimeType: spoken.mimeType || 'audio/ogg',
          fileName: 'ai-reply.ogg',
        })
        await engineSendMedia({
          ...sendArgs,
          kind: 'audio',
          link: stored.publicUrl,
          mediaType: stored.mimeType,
          contentText: textForCustomer,
          aiGenerated: true,
          voice: true,
        })
        return true
      } catch (err) {
        console.error('[ai auto-reply] TTS/audio send failed:', err)
        return false
      }
    }

    const focusedOrderIntent =
      Boolean(productFocus) &&
      !continueChatTap &&
      (wantsProductOrder(queryText) ||
        confirmTap ||
        Boolean(pickerTap) ||
        productFocus?.stage === 'collecting_variants' ||
        productFocus?.stage === 'ready_to_confirm')

    if (pickerTap && shopify && !cartOffer) {
      try {
        const picked = await getProductLive(shopify, pickerTap.handle)
        if (picked) {
          const pickedResult = await applyVariantPicker({
            sendArgs,
            product: picked,
            ask: queryText,
            bodyText: textForCustomer,
            chosenColor: pickerTap.color,
            chosenSize: pickerTap.kind === 'size' ? pickerTap.size : null,
            fromTap: pickerTap.kind,
            productCards,
            retailerIdSource: commerce?.retailerIdSource,
          })
          if (pickedResult === 'picker') {
            if (productFocus) {
              await saveProductFocus(db, conversationId, {
                ...productFocus,
                handle: pickerTap.handle,
                color: pickerTap.color,
                size: pickerTap.kind === 'size' ? pickerTap.size : productFocus.size,
                stage: 'collecting_variants',
                introSent: true,
              })
            }
            if (compiledVoice) await sendShoppingAudio()
            return
          }
          if (pickedResult === 'oos') {
            await engineSendText({
              ...sendArgs,
              text:
                textForCustomer.trim() ||
                `${picked.title} is out of stock in that option.`,
              aiGenerated: true,
            })
            return
          }
          if (productFocus && pickedResult === 'card') {
            const done = await finishFocusedVariantTurn({
              db,
              conversationId,
              focus: productFocus,
              product: picked,
              sendArgs,
              textForCustomer,
              confirmTap,
              nativeCommerce,
              retailerIdSource: commerce?.retailerIdSource,
              catalogId: commerce?.metaCatalogId ?? shopify.metaCatalogId,
              contactPhone: contactRow?.phone ?? null,
              contactName: contactRow?.name ?? null,
              compiledVoice,
              sendShoppingAudio,
              config,
              conv,
              messages,
              wantsText,
              wantsAudio: compiledVoice || wantsAudio,
              shopify: catalogConfig,
              productCards,
              orderCards,
            })
            if (done) return
          }
        }
      } catch (err) {
        console.warn('[ai auto-reply] variant picker tap failed:', err)
      }
    } else if (
      shopify &&
      !catalogBrowseAsk &&
      !cartOffer &&
      productCards.length === 1 &&
      !productFocus
    ) {
      const handle =
        productCards[0].handle?.trim() ||
        handleFromProductUrl(productCards[0].productUrl)
      if (handle) {
        try {
          const listed = await getProductLive(shopify, handle)
          if (listed) {
            const listedResult = await applyVariantPicker({
              sendArgs,
              product: listed,
              ask: queryText,
              bodyText: textForCustomer,
              productCards,
              retailerIdSource: commerce?.retailerIdSource,
            })
            if (listedResult === 'picker') {
              if (compiledVoice) await sendShoppingAudio()
              return
            }
            if (listedResult === 'oos') {
              await engineSendText({
                ...sendArgs,
                text:
                  textForCustomer.trim() ||
                  `${listed.title} is out of stock in that option.`,
                aiGenerated: true,
              })
              return
            }
          }
        } catch (err) {
          console.warn('[ai auto-reply] variant picker failed:', err)
        }
      }
    }

    if (productFocus && shopify && !cartOffer) {
      const handled = await runFocusedProductTurn({
        db,
        conversationId,
        focus: productFocus,
        shopify: catalogConfig,
        sendArgs,
        queryText,
        textForCustomer,
        confirmTap,
        continueChatTap,
        focusedOrderIntent,
        nativeCommerce,
        retailerIdSource: commerce?.retailerIdSource,
        catalogId: commerce?.metaCatalogId ?? shopify.metaCatalogId,
        contactPhone: contactRow?.phone ?? null,
        contactName: contactRow?.name ?? null,
        compiledVoice,
        sendShoppingAudio,
        config,
        conv,
        messages,
        wantsText,
        wantsAudio: compiledVoice || wantsAudio,
        productCards,
        orderCards,
        inboundContentType,
        canSpeak,
      })
      if (handled) return
    }

    const isProductRec =
      Boolean(shopify) &&
      productCards.length > 0 &&
      !cartOffer &&
      !productFocus

    if (isProductRec) {
      const speakWithCards =
        inboundContentType === 'audio' && compiledVoice && canSpeak
      const voicePending = speakWithCards ? sendShoppingAudio() : null
      const handedOff = await sendProductRecPage({
        db,
        config,
        conv,
        conversationId,
        contactId,
        accountId,
        sendArgs,
        cards: productCards,
        shopify: catalogConfig,
        text: textForCustomer,
        messages,
        wantsText: true,
        wantsAudio: compiledVoice || wantsAudio,
        audioSent: Boolean(voicePending),
        orderCards,
      })
      if (catalogBrowseAsk && metaCatalogId) {
        await sendWhatsAppCatalogMessage(sendArgs, textForCustomer)
      }
      if (handedOff) {
        if (voicePending) await voicePending.catch(() => false)
        return
      }
      if (voicePending) await voicePending
      else if (compiledVoice) await sendShoppingAudio()
      try {
        await sendOrderCards(sendArgs, orderCards)
      } catch (err) {
        console.error('[ai auto-reply] order cards failed:', err)
      }
      return
    }

    if (catalogBrowseAsk && metaCatalogId) {
      await sendWhatsAppCatalogMessage(sendArgs, textForCustomer)
      const handedOff = await sendCustomerFacingText({
        db,
        config,
        conv,
        conversationId,
        sendArgs,
        text: textForCustomer,
        messages,
        shopify: Boolean(shopify),
        wantsText: true,
        wantsAudio: compiledVoice || wantsAudio,
        audioSent: false,
        productCards,
        orderCards,
        chatButtonMode: 'nav',
      })
      if (handedOff) return
      if (productCards.length > 0) {
        await sendProductCards(sendArgs, productCards, catalogConfig, {
          focus: productFocus,
          db,
        })
      }
      try {
        await sendOrderCards(sendArgs, orderCards)
      } catch (err) {
        console.error('[ai auto-reply] order cards failed:', err)
      }
      if (compiledVoice) await sendShoppingAudio()
      return
    }

    let audioSent = false
    if (compiledVoice && canSpeak && !speakAfterText) {
      audioSent = await sendShoppingAudio()
    }

    const handedOff = await sendCustomerFacingText({
      db,
      config,
      conv,
      conversationId,
      sendArgs,
      text: textForCustomer,
      messages,
      shopify: Boolean(shopify),
      wantsText,
      wantsAudio: compiledVoice || wantsAudio,
      audioSent,
      productCards,
      orderCards,
      chatButtonMode: cartOffer ? (confirmTap ? 'none' : 'cart') : 'nav',
    })
    if (handedOff) return

    if (cartOffer) {
      await sendCartOffer(sendArgs, cartOffer)
      await sendOrderCards(sendArgs, orderCards)
      if (speakAfterText) await sendShoppingAudio()
      return
    }

    const explicitCardAsk =
      /\b(?:send|show|give|share)\s+(?:me\s+)?(?:the\s+)?(?:photo|pic|picture|image|card|link)\b|ഫോട്ടോ\s*(?:അയക്കാമോ|കാണിക്കാമോ)|ലിങ്ക്\s*(?:അയക്കാമോ|തരാമോ)/i.test(
        queryText,
      )
    const isBrowseAsk =
      BROWSE_CATALOG_INTENT.test(queryText) ||
      isWhatsAppCatalogRequest(queryText)
    const isFirstFocusIntro = Boolean(productFocus && !productFocus.introSent)
    const shouldSendCards =
      productCards.length > 0 &&
      (!productFocus || isFirstFocusIntro || explicitCardAsk || isBrowseAsk)

    if (shouldSendCards) {
      await sendProductCards(sendArgs, productCards, catalogConfig, {
        focus: productFocus,
        db,
      })
      if (productFocus && !productFocus.introSent) {
        productFocus = { ...productFocus, introSent: true }
        await saveProductFocus(db, conversationId, productFocus).catch((err) =>
          console.warn('[ai auto-reply] update product focus introSent failed:', err),
        )
      }
    }

    if (!productFocus && productCards.length === 1 && shopify) {
      const singleCard = productCards[0]
      const handle =
        singleCard.handle || handleFromProductUrl(singleCard.productUrl)
      if (handle) {
        productFocus = {
          handle,
          title: singleCard.title,
          variantId: singleCard.variantId ?? null,
          sourceMessageId: inboundMetaMessageId || conversationId,
          stage: 'focused',
          setBy: 'reply_draft',
          introSent: true,
        }
        await saveProductFocus(db, conversationId, productFocus).catch((err) =>
          console.warn(
            '[ai auto-reply] auto-pin single product focus failed:',
            err,
          ),
        )
      }
    }

    await sendOrderCards(sendArgs, orderCards)
    if (speakAfterText) await sendShoppingAudio()
  } catch (err) {
    console.error('[ai auto-reply] dispatch failed:', err)
  } finally {
    await scheduleConversationFollowUp({
      db,
      accountId,
      conversationId,
    }).catch((err) => {
      console.warn('[ai auto-reply] follow-up schedule failed:', err)
    })
  }
}

type SendArgs = {
  accountId: string
  userId: string
  conversationId: string
  contactId: string
  contextMessageId?: string
  replyToMessageId?: string
}

async function sendWelcomeLanguagePicker(args: {
  sendArgs: SendArgs
  firstName: string | null
}): Promise<void> {
  const list = buildLanguagePickerList()
  await engineSendText({
    ...args.sendArgs,
    text: languageWelcomeHi(args.firstName),
    aiGenerated: true,
  })
  await engineSendInteractiveList({
    ...args.sendArgs,
    bodyText: list.bodyText,
    buttonLabel: list.buttonLabel,
    sections: list.sections,
    aiGenerated: true,
  })
}

type ConvRow = {
  assigned_agent_id: string | null
  ai_reply_count: number | null
}

const SHOW_MORE_PAGE_TEXT = 'Here are more products.'
const SHOW_MORE_EMPTY_TEXT = "That's all for now."
const SHOW_MORE_FALLBACK_BODY = 'Tap to see more.'

async function sendProductRecPage(args: {
  db: SupabaseClient
  config: AiConfig
  conv: ConvRow
  conversationId: string
  contactId: string
  accountId: string
  sendArgs: SendArgs
  cards: ShopifyProductCard[]
  shopify: ShopifyStoreConfig | null
  text: string
  messages: ChatMessage[]
  wantsText: boolean
  wantsAudio: boolean
  audioSent: boolean
  orderCards?: ShopifyOrderCard[]
}): Promise<boolean> {
  const { page, remaining } = splitProductCardPage(args.cards)
  try {
    await sendProductCards(args.sendArgs, page, args.shopify, { db: args.db })
    if (args.cards.length === 1 && args.shopify) {
      const card = args.cards[0]
      const handle = card.handle || handleFromProductUrl(card.productUrl)
      if (handle) {
        await saveProductFocus(args.db, args.conversationId, {
          handle,
          title: card.title,
          variantId: card.variantId ?? null,
          sourceMessageId: args.conversationId,
          stage: 'focused',
          setBy: 'reply_draft',
          introSent: true,
        }).catch((err) =>
          console.warn('[ai auto-reply] pin single rec product focus failed:', err),
        )
      }
    }
  } catch (err) {
    console.error('[ai auto-reply] product cards failed:', err)
  }
  try {
    await persistCatalogCardQueue(
      args.db,
      args.accountId,
      args.contactId,
      args.conversationId,
      remaining,
    )
  } catch (err) {
    console.warn('[ai auto-reply] catalog card queue persist failed:', err)
  }
  return sendCustomerFacingText({
    db: args.db,
    config: args.config,
    conv: args.conv,
    conversationId: args.conversationId,
    sendArgs: args.sendArgs,
    text: args.text,
    messages: args.messages,
    shopify: Boolean(args.shopify),
    wantsText: args.wantsText,
    wantsAudio: args.wantsAudio,
    audioSent: args.audioSent,
    productCards: page,
    orderCards: args.orderCards,
    chatButtonMode: remaining.length > 0 ? 'show_more' : 'nav',
  })
}

/** Send the text bubble (or full-agent buttons). Returns true when the
 *  last inbound tap asked for a human and the thread was handed off. */
async function sendCustomerFacingText(args: {
  db: SupabaseClient
  config: AiConfig
  conv: ConvRow
  conversationId: string
  sendArgs: SendArgs
  text: string
  messages: ChatMessage[]
  shopify: boolean
  wantsText: boolean
  wantsAudio: boolean
  audioSent: boolean
  productCards: ShopifyProductCard[]
  orderCards?: ShopifyOrderCard[]
  chatButtonMode?: 'nav' | 'cart' | 'product_order' | 'show_more' | 'none'
}): Promise<boolean> {
  const mode = args.chatButtonMode ?? 'nav'
  const chatButtons =
    mode === 'show_more'
      ? buildShowMoreButtons()
      : mode === 'product_order'
        ? buildProductOrderButtons()
        : args.config.fullAgentEnabled && mode === 'cart'
          ? buildCartOfferButtons()
          : []
  const agentTap =
    args.messages.length > 0 &&
    args.messages[args.messages.length - 1]?.content?.includes(
      WACRM_CHAT_BUTTON_IDS.agent,
    )

  if (agentTap) {
    await maybeHandoff(
      args.db,
      args.config,
      args.conv,
      args.conversationId,
      args.messages,
    )
    return true
  }

  const canUseChatButtons =
    args.wantsText &&
    chatButtons.length > 0 &&
    args.text.length <= INTERACTIVE_LIMITS.bodyMaxLength

  if (canUseChatButtons) {
    await engineSendInteractiveButtons({
      ...args.sendArgs,
      bodyText: args.text,
      buttons: chatButtons,
      aiGenerated: true,
    })
    return false
  }

  // Text when the mode asked for it, when audio could not be sent, or
  // when Shopify product links must stay tappable in the thread.
  if (
    args.wantsText ||
    (args.wantsAudio && !args.audioSent) ||
    args.productCards.length > 0 ||
    (args.orderCards?.length ?? 0) > 0 ||
    mode === 'cart' ||
    mode === 'product_order' ||
    mode === 'show_more' ||
    mode === 'none'
  ) {
    await engineSendText({
      ...args.sendArgs,
      text: args.text,
      aiGenerated: true,
    })
  }
  if (
    (mode === 'product_order' || mode === 'show_more') &&
    chatButtons.length > 0 &&
    !canUseChatButtons
  ) {
    await engineSendInteractiveButtons({
      ...args.sendArgs,
      bodyText:
        mode === 'show_more'
          ? SHOW_MORE_FALLBACK_BODY
          : 'Confirm this product or keep chatting.',
      buttons: chatButtons,
      aiGenerated: true,
    })
  }
  return false
}

async function maybeHandoff(
  db: SupabaseClient,
  config: AiConfig,
  conv: { assigned_agent_id: string | null; ai_reply_count: number | null },
  conversationId: string,
  messages: ChatMessage[],
): Promise<void> {
  // Full-agent mode keeps the bot live — model handoffs must not
  // sticky-pause the thread while the inbox toggle is on.
  if (config.fullAgentEnabled) return

  const summary = buildHandoffSummary({
    messages,
    replyCount: conv.ai_reply_count ?? 0,
  })
  const update: Record<string, unknown> = {
    ai_autoreply_disabled: true,
    ai_handoff_summary: summary,
  }
  if (config.handoffAgentId && !conv.assigned_agent_id) {
    update.assigned_agent_id = config.handoffAgentId
  }
  await db.from('conversations').update(update).eq('id', conversationId)
}

async function claimReplySlot(
  db: SupabaseClient,
  conversationId: string,
  config: AiConfig,
): Promise<boolean> {
  const { data: claimed, error: claimErr } = await db.rpc(
    'claim_ai_reply_slot',
    {
      conversation_id: conversationId,
      max_replies:
        config.fullAgentEnabled || config.autoReplyUnlimited
          ? null
          : config.autoReplyMaxPerConversation,
    },
  )
  if (claimErr) {
    console.error('[ai auto-reply] claim_ai_reply_slot failed:', claimErr)
    return false
  }
  return claimed === true
}

export async function generateCustomerFacingReply(args: {
  db: SupabaseClient
  config: AiConfig
  accountId: string
  conversationId: string
  systemPrompt: string
  messages: ChatMessage[]
  knowledge: string[]
  catalog?: boolean
  shopify?: boolean
  nativeCommerce?: boolean
  whatsappCatalog?: boolean
  photoMatches?: Awaited<ReturnType<typeof matchProductsFromPhoto>>
  customerName?: string | null
  firstInbound?: boolean
  shopName?: string | null
  customerMemory?: string | null
  replyLanguage?: ChatLanguageLock | null
  productFocus?: ProductFocus | null
  salesSnapshot?: string | null
  salesGuidance?: string | null
  behaviorGuidance?: string | null
  productFacts?: string | null
  replyDirective?: string | null
  tools?: LlmToolDef[]
  executeTool?: ExecuteLlmTool
  /** Appended to the retry prompt too (e.g. order-automation rules). */
  extraSystemRules?: string | null
}): Promise<{ text: string; handoff: boolean }> {
  try {
    const first = await generateReply({
      config: args.config,
      systemPrompt: args.systemPrompt,
      messages: args.messages,
      customerName: args.customerName,
      replyLanguage: args.replyLanguage,
      tools: args.tools,
      executeTool: args.executeTool,
    })
    void logAiUsage(args.db, {
      accountId: args.accountId,
      conversationId: args.conversationId,
      mode: 'auto_reply',
      provider: args.config.provider,
      model: args.config.model,
      usage: first.usage,
    })

    if (!first.handoff && first.text) {
      return { text: first.text, handoff: false }
    }

    if (!args.config.fullAgentEnabled) {
      return { text: first.text, handoff: first.handoff || !first.text }
    }

    // Inbox toggle says the bot stays live. Retry without the handoff
    // protocol so the customer always gets a spoken/text reply.
    const retry = await generateReply({
      config: args.config,
      systemPrompt: withExtraRules(buildSystemPrompt({
        userPrompt: args.config.systemPrompt,
        mode: 'draft',
        knowledge: args.knowledge,
        catalog: args.catalog ?? true,
        shopify: args.shopify,
        nativeCommerce: args.nativeCommerce,
        whatsappCatalog: args.whatsappCatalog,
        photoMatches: args.photoMatches,
        customerName: args.customerName,
        firstInbound: args.firstInbound,
        shopName: args.shopName,
        customerMemory: args.customerMemory,
        replyLanguage: args.replyLanguage,
        productFocus: args.productFocus,
        salesSnapshot: args.salesSnapshot,
        salesGuidance: args.salesGuidance,
        behaviorGuidance: args.behaviorGuidance,
        productFacts: args.productFacts,
        replyDirective: args.replyDirective,
      }), args.extraSystemRules),
      messages: args.messages,
      customerName: args.customerName,
      replyLanguage: args.replyLanguage,
      tools: args.tools,
      executeTool: args.executeTool,
    })
    void logAiUsage(args.db, {
      accountId: args.accountId,
      conversationId: args.conversationId,
      mode: 'auto_reply',
      provider: args.config.provider,
      model: args.config.model,
      usage: retry.usage,
    })

    return {
      text: retry.text || first.text || FULL_AGENT_FALLBACK_REPLY,
      handoff: false,
    }
  } catch (err) {
    console.error('[ai auto-reply] generate failed:', err)
    if (args.config.fullAgentEnabled) {
      return { text: FULL_AGENT_FALLBACK_REPLY, handoff: false }
    }
    return { text: '', handoff: true }
  }
}

function withExtraRules(prompt: string, rules: string | null | undefined): string {
  return rules ? `${prompt}

${rules}` : prompt
}

function mergeToolSets(
  a: { tools?: LlmToolDef[]; executeTool?: ExecuteLlmTool },
  b: { tools: LlmToolDef[]; executeTool: ExecuteLlmTool; handles: (name: string) => boolean },
): { tools?: LlmToolDef[]; executeTool?: ExecuteLlmTool } {
  if (!b.tools.length) return a
  const base = a.executeTool
  return {
    tools: [...(a.tools ?? []), ...b.tools],
    executeTool: (name, args) =>
      b.handles(name) || !base ? b.executeTool(name, args) : base(name, args),
  }
}

/** Order tools are bound only when the workspace turned the toggles on. */
async function bindOrderToolsForTurn(
  db: SupabaseClient,
  ctx: Omit<OrderToolContext, 'settings' | 'messenger' | 'pinLookup'>,
): Promise<BoundOrderTools> {
  try {
    const settings = await loadOrderAutomationSettings(db, ctx.accountId)
    return bindOrderTools(db, {
      ...ctx,
      settings,
      messenger: whatsappOrderMessenger(db, ctx.accountId),
      // No trusted PIN directory yet: PIN checks stay validation_required.
      pinLookup: null,
    })
  } catch (err) {
    console.warn('[ai auto-reply] order tools unavailable:', err instanceof Error ? err.message : 'error')
    return bindOrderTools(db, {
      ...ctx,
      settings: defaultOrderAutomationSettings(),
      messenger: whatsappOrderMessenger(db, ctx.accountId),
      pinLookup: null,
    })
  }
}

export function bindShopifyTools(
  db: SupabaseClient,
  shopify: ShopifyStoreConfig | null,
  contactPhone: string | null,
  productCards: ShopifyProductCard[],
  opts: {
    accountId?: string
    metaCatalogId?: string | null
    imageTurn: boolean
    customerImageUrl?: string | null
    customerMediaId?: string | null
    accessToken?: string | null
    apiKey?: string | null
    conversationId?: string | null
    contactId?: string | null
    cartOffer?: { value: CartOffer | null }
    nativeCommerce?: boolean
    retailerIdSource?: import('@/lib/shopify/retailer-id').RetailerIdSource
    whatsappCatalog?: boolean
    sendCatalog?: { value: boolean }
    orderCards?: ShopifyOrderCard[]
    customerInterest?: import('@/lib/shopify').CustomerProductInterest
    customerText?: string | null
    focusedHandle?: string | null
    shopping?: {
      maxPrice?: number
      minPrice?: number
      seedId?: string | null
      optionValue?: string | null
      rejectedIds?: string[]
    } | null
    replayHeldCards?: boolean
    immediateShow?: boolean
    heldOffer?: { cards: ShopifyProductCard[] }
  } = { imageTurn: false },
): { tools?: LlmToolDef[]; executeTool?: ExecuteLlmTool } {
  const accountId = opts.accountId ?? shopify?.accountId
  if (!accountId) return {}
  const config = shopify
    ? {
        ...shopify,
        metaCatalogId: shopify.metaCatalogId ?? opts.metaCatalogId ?? null,
      }
    : catalogOnlyStoreConfig(accountId, { metaCatalogId: opts.metaCatalogId ?? null })
  const whatsappCatalog = Boolean(
    opts.whatsappCatalog ?? config.metaCatalogId?.trim(),
  )
  return {
    tools: shopifyLlmTools({
      whatsappCatalog,
      focused: Boolean(opts.focusedHandle),
      shopifyConnected: isShopifyStoreConnected(shopify),
    }),
    executeTool: async (name, args) => {
      if (opts.replayHeldCards && name === 'search_products') {
        return JSON.stringify({
          products: productCards.slice(0, 3).map((card) => ({
            title: card.title,
            url: card.productUrl,
          })),
          note: 'Reuse the already offered products. Do not search again.',
        })
      }
      const result = await executeShopifyTool(
        {
          db,
          config,
          contactPhone,
          photoMatch: {
            customerImageUrl: opts.customerImageUrl,
            customerMediaId: opts.customerMediaId,
            accessToken: opts.accessToken,
            apiKey: opts.apiKey,
          },
          productCards,
          conversationId: opts.conversationId,
          contactId: opts.contactId,
          nativeCommerce: opts.nativeCommerce,
          retailerIdSource: opts.retailerIdSource,
          customerInterest: opts.customerInterest,
          customerText: opts.customerText,
          focusedHandle: opts.focusedHandle,
          shopping: opts.shopping,
        },
        name,
        args,
      )
      const skipCards =
        opts.imageTurn &&
        (name === 'search_products' ||
          name === 'list_new_arrivals' ||
          name === 'list_best_selling' ||
          name === 'recommend_products')
      const incoming = opts.focusedHandle
        ? result.cards.filter((card) =>
            cardMatchesProductFocus(card, { handle: opts.focusedHandle! }),
          )
        : result.cards
      const holdInexact =
        name === 'search_products' &&
        result.exact === false &&
        !opts.replayHeldCards &&
        !opts.immediateShow &&
        !opts.imageTurn &&
        !opts.focusedHandle
      if (holdInexact && opts.heldOffer) {
        for (const card of incoming.slice(0, 3)) {
          if (!opts.heldOffer.cards.some((existing) => existing.productUrl === card.productUrl)) {
            opts.heldOffer.cards.push(card)
          }
        }
      } else if (!skipCards && !result.sendCatalog && !(opts.replayHeldCards && name === 'search_products')) {
        if (opts.focusedHandle) {
          for (const card of incoming) {
            const already = productCards.some((existing) =>
              cardMatchesProductFocus(existing, { handle: opts.focusedHandle! }),
            )
            if (!already) productCards.push(card)
          }
        } else {
          productCards.push(...incoming)
        }
      }
      if (result.orderCards?.length && opts.orderCards) {
        opts.orderCards.push(...result.orderCards)
      }
      if (result.cartOffer && opts.cartOffer) {
        opts.cartOffer.value = result.cartOffer
      }
      if (result.sendCatalog && opts.sendCatalog) {
        opts.sendCatalog.value = true
      }
      return result.json
    },
  }
}

async function hydrateCardImages(
  shopify: ShopifyStoreConfig | null,
  hits: Awaited<ReturnType<typeof matchProductsFromPhoto>>,
): Promise<ShopifyProductCard[]> {
  const cards: ShopifyProductCard[] = []
  for (const hit of hits) {
    if (hit.imageUrl) {
      cards.push(toCard(hit))
      continue
    }
    if (!isShopifyStoreConnected(shopify) || !shopify) {
      cards.push(toCard(hit))
      continue
    }
    try {
      const live = await getProductLive(shopify, hit.id)
      cards.push(toCard(live?.imageUrl ? { ...hit, imageUrl: live.imageUrl } : hit))
    } catch (err) {
      console.warn('[ai auto-reply] live image fetch failed:', err)
      cards.push(toCard(hit))
    }
  }
  return cards
}

const MAX_ORDER_CARDS = 3

function stripReplyLinkUrls(
  text: string,
  productCards: ShopifyProductCard[],
  orderCards: ShopifyOrderCard[],
  extra: (string | null | undefined)[] = [],
): string {
  return stripOrderUrlsFromReply(
    stripCheckoutUrlsFromReply(text, [
      ...productCards.map((c) => c.checkoutUrl),
      ...productCards.map((c) => c.cartUrl),
      ...extra,
    ]),
    orderCards,
  )
}

function variantFromFocus(
  product: ShopifyProductHit,
  focus: ProductFocus,
): ShopifyVariantHit | null {
  if (focus.variantId) {
    return (
      product.variants.find(
        (v) => v.variantId === focus.variantId || v.id === focus.variantId,
      ) ?? null
    )
  }
  return findVariant(product.variants, {
    color: focus.color,
    size: focus.size,
  })
}

async function handoffFocusedPurchase(args: {
  db: SupabaseClient
  shopify: ShopifyStoreConfig
  sendArgs: SendArgs
  conversationId: string
  focus: ProductFocus
  queryText: string
  confirmTap: boolean
  nativeCommerce: boolean
  retailerIdSource?: RetailerIdSource
  catalogId?: string | null
  contactPhone: string | null
  contactName: string | null
}): Promise<boolean> {
  let live: ShopifyProductHit | null = null
  try {
    live = await getProductLive(args.shopify, args.focus.handle)
  } catch (err) {
    console.warn('[ai auto-reply] purchase handoff live load failed:', err)
  }
  if (!live) {
    try {
      live = await getProductFromCatalog(
        args.db,
        args.shopify,
        args.focus.handle,
      )
    } catch (err) {
      console.warn('[ai auto-reply] purchase handoff catalog load failed:', err)
    }
  }
  if (!live) return false

  const already = variantFromFocus(live, args.focus)
  const isDirectCheckoutAsk = CHECKOUT_LINK_INTENT.test(args.queryText)
  const isShopifyActive = isShopifyStoreConnected(args.shopify)
  if (
    already &&
    (args.confirmTap ||
      args.focus.stage === 'ready_to_confirm' ||
      isDirectCheckoutAsk ||
      (isShopifyActive && (live.variants.length <= 1 || args.focus.variantId)))
  ) {
    await saveProductFocus(args.db, args.conversationId, {
      ...args.focus,
      title: live.title,
      handle: live.handle,
      variantId: already.variantId,
      stage: 'ready_to_confirm',
      introSent: true,
    })
    if (
      args.confirmTap ||
      isDirectCheckoutAsk ||
      (isShopifyActive && (live.variants.length <= 1 || args.focus.stage === 'ready_to_confirm' || args.focus.variantId))
    ) {
      return completeFocusedPurchase({
        db: args.db,
        sendArgs: args.sendArgs,
        product: live,
        variant: already,
        nativeCommerce: args.nativeCommerce,
        retailerIdSource: args.retailerIdSource,
        catalogId: args.catalogId,
        contactPhone: args.contactPhone,
        contactName: args.contactName,
        shopifyConnected: isShopifyActive,
        productCardButton: args.shopify.productCardButton,
      })
    }
    await engineSendInteractiveButtons({
      ...args.sendArgs,
      bodyText: `Confirm ${live.title}?`,
      buttons: [
        { id: 'wacrm:confirm_order', title: 'Confirm order' },
        { id: 'wacrm:continue_chat', title: 'Continue chat' },
      ],
      aiGenerated: true,
    })
    return true
  }

  const productCards: ShopifyProductCard[] = []
  const listedResult = await applyVariantPicker({
    sendArgs: args.sendArgs,
    product: live,
    ask: args.queryText,
    bodyText: '',
    chosenColor: args.focus.color,
    chosenSize: args.focus.size,
    productCards,
    retailerIdSource: args.retailerIdSource,
  })
  if (listedResult === 'picker') {
    await saveProductFocus(args.db, args.conversationId, {
      ...args.focus,
      title: live.title,
      stage: 'collecting_variants',
      introSent: true,
    })
    return true
  }
  if (listedResult === 'oos') {
    await engineSendText({
      ...args.sendArgs,
      text: `${live.title} is out of stock in that option.`,
      aiGenerated: true,
    })
    return true
  }

  const selected =
    productCards[0]?.variantId
      ? live.variants.find(
          (v) =>
            v.variantId === productCards[0]?.variantId ||
            v.id === productCards[0]?.variantId,
        ) ?? variantFromFocus(live, args.focus)
      : variantFromFocus(live, args.focus)
  await saveProductFocus(args.db, args.conversationId, {
    ...args.focus,
    title: live.title,
    handle: live.handle,
    variantId: selected?.variantId ?? args.focus.variantId ?? null,
    color: args.focus.color,
    size: args.focus.size,
    stage: selected ? 'ready_to_confirm' : 'collecting_variants',
    introSent: true,
  })

  if (!args.confirmTap) {
    await engineSendInteractiveButtons({
      ...args.sendArgs,
      bodyText: `Confirm ${live.title}?`,
      buttons: [
        { id: 'wacrm:confirm_order', title: 'Confirm order' },
        { id: 'wacrm:continue_chat', title: 'Continue chat' },
      ],
      aiGenerated: true,
    })
    return true
  }

  return completeFocusedPurchase({
    db: args.db,
    sendArgs: args.sendArgs,
    product: live,
    variant: selected,
    nativeCommerce: args.nativeCommerce,
    retailerIdSource: args.retailerIdSource,
    catalogId: args.catalogId,
    contactPhone: args.contactPhone,
    contactName: args.contactName,
  })
}

async function completeFocusedPurchase(args: {
  db: SupabaseClient
  sendArgs: SendArgs
  product: ShopifyProductHit
  variant: ShopifyVariantHit | null
  nativeCommerce: boolean
  retailerIdSource?: RetailerIdSource
  catalogId?: string | null
  contactPhone: string | null
  contactName: string | null
  shopifyConnected?: boolean
  productCardButton?: ProductCardButtonMode
}): Promise<boolean> {
  const variant = args.variant
  if (!variant) return false
  if (!args.shopifyConnected && args.nativeCommerce) {
    const started = await startNativeCheckoutFromVariant({
      db: args.db,
      sendArgs: args.sendArgs,
      product: args.product,
      variant,
      retailerIdSource: args.retailerIdSource,
      catalogId: args.catalogId,
      contactPhone: args.contactPhone,
      contactName: args.contactName,
    })
    if (started) return true
  }
  await sendSingleShopifyCheckoutCta(
    args.sendArgs,
    args.product,
    variant,
    args.retailerIdSource,
    args.productCardButton,
  )
  return true
}

async function startNativeCheckoutFromVariant(args: {
  db: SupabaseClient
  sendArgs: SendArgs
  product: ShopifyProductHit
  variant: ShopifyVariantHit
  retailerIdSource?: RetailerIdSource
  catalogId?: string | null
  contactPhone: string | null
  contactName: string | null
}): Promise<boolean> {
  const retailerId =
    args.variant.retailerId?.trim() ||
    retailerIdForVariant(
      args.variant,
      args.retailerIdSource ?? 'sku',
      args.product.id,
    )
  if (!retailerId) return false
  const price = Number(args.variant.price)
  const result = await handleInboundWhatsAppOrder({
    db: args.db,
    accountId: args.sendArgs.accountId,
    userId: args.sendArgs.userId,
    conversationId: args.sendArgs.conversationId,
    contactId: args.sendArgs.contactId,
    contactPhone: args.contactPhone,
    contactName: args.contactName,
    message: webhookMessageFromInboundCart({
      catalog_id: args.catalogId ?? undefined,
      items: [
        {
          product_retailer_id: retailerId,
          quantity: 1,
          item_price: Number.isFinite(price) ? price : undefined,
          currency: args.product.currency ?? undefined,
          name: args.product.title,
        },
      ],
    }),
  })
  return result !== 'skipped'
}

async function sendSingleShopifyCheckoutCta(
  sendArgs: SendArgs,
  product: ShopifyProductHit,
  variant: ShopifyVariantHit,
  retailerIdSource?: RetailerIdSource,
  productCardButton?: ProductCardButtonMode,
): Promise<void> {
  const mode = parseProductCardButton(productCardButton)
  const card = toCard(product, retailerIdSource ?? 'sku', variant)
  const cta = productCardCta(card, mode)
  let sentCta = false
  if (cta && card.imageUrl) {
    sentCta = await sendCheckoutProductCard(
      sendArgs,
      card,
      card.imageUrl,
      mode,
    )
  }
  if (!sentCta && cta) {
    await sendCheckoutCtaIfInStock(sendArgs, card, mode)
  }
  if (cta) {
    const prefix = mode === 'product' ? 'Product link' : 'Checkout link'
    try {
      await engineSendText({
        ...sendArgs,
        text: `${prefix}: ${cta.url}`,
        aiGenerated: true,
      })
    } catch (err) {
      console.error('[ai auto-reply] fallback checkout text link send failed:', err)
    }
  }
}

async function finishFocusedVariantTurn(args: {
  db: SupabaseClient
  conversationId: string
  focus: ProductFocus
  product: ShopifyProductHit
  sendArgs: SendArgs
  textForCustomer: string
  confirmTap: boolean
  nativeCommerce: boolean
  retailerIdSource?: RetailerIdSource
  catalogId?: string | null
  contactPhone?: string | null
  contactName?: string | null
  compiledVoice: boolean
  sendShoppingAudio: () => Promise<boolean>
  config: AiConfig
  conv: ConvRow
  messages: ChatMessage[]
  wantsText: boolean
  wantsAudio: boolean
  shopify: ShopifyStoreConfig
  productCards: ShopifyProductCard[]
  orderCards: ShopifyOrderCard[]
}): Promise<boolean> {
  const selected =
    args.productCards[0]?.variantId
      ? args.product.variants.find(
          (v) =>
            v.variantId === args.productCards[0]?.variantId ||
            v.id === args.productCards[0]?.variantId,
        ) ?? variantFromFocus(args.product, args.focus)
      : variantFromFocus(args.product, args.focus)
  const next: ProductFocus = {
    ...args.focus,
    title: args.product.title,
    variantId: selected?.variantId ?? args.productCards[0]?.variantId ?? args.focus.variantId,
    stage: selected || args.productCards[0] ? 'ready_to_confirm' : 'collecting_variants',
    introSent: true,
  }
  await saveProductFocus(args.db, args.conversationId, next)

  if (args.confirmTap && (selected || args.productCards[0])) {
    await completeFocusedPurchase({
      db: args.db,
      sendArgs: args.sendArgs,
      product: args.product,
      variant: selected,
      nativeCommerce: args.nativeCommerce,
      retailerIdSource: args.retailerIdSource,
      catalogId: args.catalogId,
      contactPhone: args.contactPhone ?? null,
      contactName: args.contactName ?? null,
      shopifyConnected: isShopifyStoreConnected(args.shopify),
      productCardButton: args.shopify.productCardButton,
    })
    if (args.compiledVoice) await args.sendShoppingAudio()
    return true
  }

  await sendCustomerFacingText({
    db: args.db,
    config: args.config,
    conv: args.conv,
    conversationId: args.conversationId,
    sendArgs: args.sendArgs,
    text: args.textForCustomer,
    messages: args.messages,
    shopify: true,
    wantsText: true,
    wantsAudio: args.wantsAudio,
    audioSent: false,
    productCards: args.productCards,
    orderCards: args.orderCards,
    chatButtonMode: 'product_order',
  })
  if (args.compiledVoice) await args.sendShoppingAudio()
  return true
}

async function runFocusedProductTurn(args: {
  db: SupabaseClient
  conversationId: string
  focus: ProductFocus
  shopify: ShopifyStoreConfig
  sendArgs: SendArgs
  queryText: string
  textForCustomer: string
  confirmTap: boolean
  continueChatTap: boolean
  focusedOrderIntent: boolean
  nativeCommerce: boolean
  retailerIdSource?: RetailerIdSource
  catalogId?: string | null
  contactPhone?: string | null
  contactName?: string | null
  compiledVoice: boolean
  sendShoppingAudio: () => Promise<boolean>
  config: AiConfig
  conv: ConvRow
  messages: ChatMessage[]
  wantsText: boolean
  wantsAudio: boolean
  productCards: ShopifyProductCard[]
  orderCards: ShopifyOrderCard[]
  inboundContentType: InboundModality
  canSpeak: boolean
}): Promise<boolean> {
  if (args.continueChatTap) {
    await sendCustomerFacingText({
      db: args.db,
      config: args.config,
      conv: args.conv,
      conversationId: args.conversationId,
      sendArgs: args.sendArgs,
      text: args.textForCustomer,
      messages: args.messages,
      shopify: true,
      wantsText: args.wantsText,
      wantsAudio: args.wantsAudio,
      audioSent: false,
      productCards: [],
      orderCards: args.orderCards,
      chatButtonMode: 'none',
    })
    if (args.compiledVoice) await args.sendShoppingAudio()
    return true
  }

  let live: ShopifyProductHit | null = null
  try {
    live = await getProductLive(args.shopify, args.focus.handle)
  } catch (err) {
    console.warn('[ai auto-reply] focused product reload failed:', err)
  }
  if (!live) {
    try {
      live = await getProductFromCatalog(
        args.db,
        args.shopify,
        args.focus.handle,
      )
    } catch (err) {
      console.warn('[ai auto-reply] focused product catalog reload failed:', err)
    }
  }

  if (live && args.focusedOrderIntent) {
    if (
      args.confirmTap &&
      (args.focus.variantId || args.productCards[0]?.variantId)
    ) {
      return finishFocusedVariantTurn({
        ...args,
        product: live,
      })
    }
    const listedResult = await applyVariantPicker({
      sendArgs: args.sendArgs,
      product: live,
      ask: args.queryText,
      bodyText: args.textForCustomer,
      chosenColor: args.focus.color,
      chosenSize: args.focus.size,
      productCards: args.productCards,
      retailerIdSource: args.retailerIdSource,
    })
    if (listedResult === 'picker') {
      await saveProductFocus(args.db, args.conversationId, {
        ...args.focus,
        title: live.title,
        stage: 'collecting_variants',
        introSent: true,
      })
      if (args.compiledVoice) await args.sendShoppingAudio()
      return true
    }
    if (listedResult === 'oos') {
      await engineSendText({
        ...args.sendArgs,
        text:
          args.textForCustomer.trim() ||
          `${live.title} is out of stock in that option.`,
        aiGenerated: true,
      })
      return true
    }
    if (listedResult === 'card') {
      return finishFocusedVariantTurn({
        ...args,
        product: live,
      })
    }
  }

  const sendIntroCard = !args.focus.introSent || isShopifyProductAsk(args.queryText)
  const handedOff = await sendCustomerFacingText({
    db: args.db,
    config: args.config,
    conv: args.conv,
    conversationId: args.conversationId,
    sendArgs: args.sendArgs,
    text: args.textForCustomer,
    messages: args.messages,
    shopify: true,
    wantsText: true,
    wantsAudio: args.wantsAudio,
    audioSent: false,
    productCards: sendIntroCard ? args.productCards : [],
    orderCards: args.orderCards,
    chatButtonMode: 'none',
  })
  if (handedOff) return true
  if (sendIntroCard && args.productCards.length > 0) {
    await sendProductCards(args.sendArgs, args.productCards, args.shopify, {
      omitCheckout: true,
      focus: args.focus,
      db: args.db,
    })
  }
  if (!args.focus.introSent) {
    await saveProductFocus(args.db, args.conversationId, {
      ...args.focus,
      introSent: true,
    })
  }
  if (args.compiledVoice) await args.sendShoppingAudio()
  return true
}

/** Agent quoted a product and sent buy-intent text — start variant lists now. */
export async function startFocusedOrderForConversation(args: {
  db: SupabaseClient
  accountId: string
  userId: string
  conversationId: string
  contactId: string
  focus: ProductFocus
  queryText: string
}): Promise<boolean> {
  const shopify = await loadShopifyConfig(args.db, args.accountId).catch((err) => {
    console.warn('[product-focus] start order: shopify config failed:', err)
    return null
  })
  if (!shopify) return false
  const commerce = await loadCommerceSettings(args.db, args.accountId).catch(() => null)
  let live: ShopifyProductHit | null = null
  try {
    live = await getProductLive(shopify, args.focus.handle)
  } catch (err) {
    console.warn('[product-focus] start order: product load failed:', err)
    return false
  }
  if (!live) return false

  const sendArgs: SendArgs = {
    accountId: args.accountId,
    userId: args.userId,
    conversationId: args.conversationId,
    contactId: args.contactId,
  }
  const productCards: ShopifyProductCard[] = []
  const listedResult = await applyVariantPicker({
    sendArgs,
    product: live,
    ask: args.queryText,
    bodyText: args.queryText,
    chosenColor: args.focus.color,
    chosenSize: args.focus.size,
    productCards,
    retailerIdSource: commerce?.retailerIdSource,
  })
  if (listedResult === 'picker') {
    await saveProductFocus(args.db, args.conversationId, {
      ...args.focus,
      title: live.title,
      stage: 'collecting_variants',
      introSent: true,
    })
    return true
  }
  if (listedResult === 'oos') {
    await engineSendText({
      ...sendArgs,
      text: `${live.title} is out of stock in that option.`,
      aiGenerated: true,
    })
    return true
  }
  await saveProductFocus(args.db, args.conversationId, {
    ...args.focus,
    title: live.title,
    variantId:
      productCards[0]?.variantId ??
      live.variants.find((v) => v.available)?.variantId ??
      args.focus.variantId ??
      null,
    stage: 'ready_to_confirm',
    introSent: true,
  })
  await engineSendInteractiveButtons({
    ...sendArgs,
    bodyText: args.queryText.trim() || `Confirm ${live.title}?`,
    buttons: [
      { id: 'wacrm:confirm_order', title: 'Confirm order' },
      { id: 'wacrm:continue_chat', title: 'Continue chat' },
    ],
    aiGenerated: true,
  })
  return true
}

async function applyVariantPicker(args: {
  sendArgs: SendArgs
  product: ShopifyProductHit
  ask: string
  bodyText: string
  chosenColor?: string | null
  chosenSize?: string | null
  fromTap?: 'color' | 'size'
  productCards: ShopifyProductCard[]
  retailerIdSource?: RetailerIdSource
}): Promise<'picker' | 'card' | 'oos'> {
  const next = resolveVariantPicker({
    product: args.product,
    ask: args.ask,
    chosenColor: args.chosenColor,
    chosenSize: args.chosenSize,
  })
  if (next.kind === 'color') {
    const rows = buildColorPickerRows(args.product.handle, next.colors)
    if (rows.length === 0) return 'oos'
    await sendVariantOptionList({
      sendArgs: args.sendArgs,
      kind: 'color',
      title: args.product.title,
      rows,
      bodyText: args.bodyText,
    })
    return 'picker'
  }
  if (next.kind === 'size') {
    const color = next.color ?? args.chosenColor ?? null
    const rows = buildSizePickerRows(
      args.product.handle,
      color,
      sizeRowsFromProduct(args.product, color),
    )
    if (rows.length === 0) return 'oos'
    await sendVariantOptionList({
      sendArgs: args.sendArgs,
      kind: 'size',
      title: args.product.title,
      rows,
      bodyText: args.bodyText,
    })
    return 'picker'
  }
  if (next.kind === 'done' && !next.variant) {
    return 'card'
  }
  if (next.kind === 'done' && next.variant) {
    const needsConfirm =
      Boolean(next.color || next.size) &&
      args.fromTap !== 'size' &&
      !(args.fromTap === 'color' && !next.size)
    if (needsConfirm && next.size) {
      const color = next.color ?? args.chosenColor ?? null
      await sendVariantOptionList({
        sendArgs: args.sendArgs,
        kind: 'size',
        title: args.product.title,
        rows: buildSizePickerRows(args.product.handle, color, [
          {
            size: next.size,
            price: next.variant.price
              ? args.product.currency
                ? `${next.variant.price} ${args.product.currency}`
                : next.variant.price
              : null,
          },
        ]),
        bodyText: args.bodyText,
      })
      return 'picker'
    }
    if (needsConfirm && next.color && !next.size) {
      await sendVariantOptionList({
        sendArgs: args.sendArgs,
        kind: 'color',
        title: args.product.title,
        rows: buildColorPickerRows(args.product.handle, [next.color]),
        bodyText: args.bodyText,
      })
      return 'picker'
    }
    args.productCards.length = 0
    args.productCards.push(
      toCard(args.product, args.retailerIdSource ?? 'sku', next.variant),
    )
    return 'card'
  }
  return 'oos'
}

async function sendVariantOptionList(args: {
  sendArgs: SendArgs
  kind: 'color' | 'size'
  title: string
  rows: InteractiveListRow[]
  bodyText: string
}): Promise<void> {
  const fallback =
    args.kind === 'color'
      ? `Choose a color for ${args.title}.`
      : `Choose a size for ${args.title}.`
  await engineSendInteractiveList({
    ...args.sendArgs,
    bodyText: (args.bodyText.trim() || fallback).slice(0, INTERACTIVE_LIMITS.bodyMaxLength),
    buttonLabel: args.kind === 'color' ? 'Choose color' : 'Choose size',
    sections: [{ title: 'In stock', rows: args.rows }],
    aiGenerated: true,
  })
}

const CATALOG_MESSAGE_FALLBACK = 'Browse our catalog'

export async function sendWhatsAppCatalogMessage(
  sendArgs: {
    accountId: string
    userId: string
    conversationId: string
    contactId: string
  },
  bodyText: string,
): Promise<boolean> {
  const body = (bodyText.trim() || CATALOG_MESSAGE_FALLBACK).slice(0, 1024)
  try {
    await engineSendCatalogMessage({
      ...sendArgs,
      bodyText: body,
      aiGenerated: true,
    })
    return true
  } catch (err) {
    console.error('[ai auto-reply] catalog message send failed:', err)
    return false
  }
}

export async function sendProductCards(
  sendArgs: {
    accountId: string
    userId: string
    conversationId: string
    contactId: string
  },
  cards: ShopifyProductCard[],
  shopify?: ShopifyStoreConfig | null,
  opts?: {
    omitCheckout?: boolean
    focus?: { handle: string; title?: string | null } | null
    db?: SupabaseClient
  },
): Promise<void> {
  const focused = opts?.focus?.handle
    ? cards.filter((card) => cardMatchesProductFocus(card, opts.focus!)).slice(0, 1)
    : cards
  const seen = new Set<string>()
  let sent = 0
  for (const card of focused) {
    if (sent >= MAX_PRODUCT_CARDS) break
    const key = card.productUrl || card.title
    if (!key || seen.has(key)) continue
    seen.add(key)
    let imageUrl = card.imageUrl
    if (!imageUrl && shopify) {
      imageUrl = await liveImageForCard(shopify, card)
    }
    const cta =
      !opts?.omitCheckout
        ? productCardCta(card, parseProductCardButton(shopify?.productCardButton))
        : null
    if (cta && imageUrl) {
      const ok = await sendCheckoutProductCard(
        sendArgs,
        card,
        imageUrl,
        shopify?.productCardButton,
      )
      if (ok) {
        sent += 1
        continue
      }
    }
    if (imageUrl) {
      const ok = await sendCatalogImage(sendArgs, { ...card, imageUrl })
      if (!ok) continue
    } else if (!cta) {
      if (!card.caption.trim()) continue
      try {
        await engineSendText({
          ...sendArgs,
          text: card.caption,
          aiGenerated: true,
        })
      } catch (err) {
        console.error('[ai auto-reply] product caption send failed:', err)
        continue
      }
    }
    if (cta) {
      await sendCheckoutCtaIfInStock(sendArgs, card, shopify?.productCardButton)
    }
    sent += 1
  }
  if (opts?.db && sent > 0) {
    await trackSentProductRecommendations(opts.db, sendArgs, focused)
  }
}

async function trackSentProductRecommendations(
  db: SupabaseClient,
  sendArgs: {
    accountId: string
    conversationId: string
    contactId: string
  },
  cards: ShopifyProductCard[],
): Promise<void> {
  const ids = cards
    .map((card) => card.catalogId || card.handle || '')
    .filter(Boolean)
  try {
    await recordCatalogProductEvents(db, {
      accountId: sendArgs.accountId,
      event: 'shown',
      source: 'card_send',
      productIds: ids,
      contactId: sendArgs.contactId,
      conversationId: sendArgs.conversationId,
    })
  } catch (err) {
    console.warn('[catalog-analytics] shown events failed', err)
  }
  const mode = await loadCatalogSalesMode(db, sendArgs.accountId)
  if (mode === 'off') return
  try {
    await recordShownRecommendationEvents(db, {
      accountId: sendArgs.accountId,
      contactId: sendArgs.contactId,
      conversationId: sendArgs.conversationId,
      productIds: ids,
    })
  } catch (err) {
    console.warn('[catalog-intel] shown events failed', err)
  }
  try {
    await mergeAndPersistShoppingContext(db, {
      accountId: sendArgs.accountId,
      contactId: sendArgs.contactId,
      conversationId: sendArgs.conversationId,
      shownIds: ids,
    })
  } catch (err) {
    console.warn('[catalog-intel] shopping shown merge failed', err)
  }
}

export async function sendOrderCards(
  sendArgs: {
    accountId: string
    userId: string
    conversationId: string
    contactId: string
  },
  cards: ShopifyOrderCard[],
): Promise<void> {
  const seen = new Set<string>()
  let sent = 0
  for (const card of cards) {
    if (sent >= MAX_ORDER_CARDS) break
    const key = card.orderName || card.bodyText
    if (!key || seen.has(key)) continue
    seen.add(key)
    const body = card.bodyText.trim().slice(0, 1024)
    if (!body) continue
    const url = card.url?.trim()
    const label = card.buttonLabel?.trim()
    if (url && label) {
      try {
        await engineSendCtaUrl({
          ...sendArgs,
          bodyText: body,
          displayText: label,
          url,
          aiGenerated: true,
        })
        sent += 1
        continue
      } catch (err) {
        console.error('[ai auto-reply] order tracking card send failed:', err)
      }
    }
    try {
      await engineSendText({
        ...sendArgs,
        text: body,
        aiGenerated: true,
      })
      sent += 1
    } catch (err) {
      console.error('[ai auto-reply] order card text send failed:', err)
    }
  }
}

async function sendCartOffer(
  sendArgs: SendArgs,
  offer: CartOffer,
): Promise<void> {
  const body = (offer.summaryLines.join('\n') || 'Your cart').slice(0, 1024)
  try {
    await engineSendCtaUrl({
      ...sendArgs,
      bodyText: body,
      displayText: VIEW_CART_BUTTON_LABEL,
      url: offer.cartUrl,
      aiGenerated: true,
    })
  } catch (err) {
    console.error('[ai auto-reply] view cart CTA send failed:', err)
  }
  try {
    await engineSendCtaUrl({
      ...sendArgs,
      bodyText: body,
      displayText: CHECKOUT_BUTTON_LABEL,
      url: offer.checkoutUrl,
      headerImageUrl: offer.items.find((item) => item.imageUrl)?.imageUrl ?? undefined,
      aiGenerated: true,
    })
  } catch (err) {
    console.error('[ai auto-reply] cart checkout CTA send failed:', err)
  }
}

async function sendCheckoutProductCard(
  sendArgs: SendArgs,
  card: ShopifyProductCard,
  imageUrl: string,
  productCardButton?: ProductCardButtonMode,
): Promise<boolean> {
  const cta = productCardCta(card, parseProductCardButton(productCardButton))
  if (!cta) return false
  try {
    await engineSendCtaUrl({
      ...sendArgs,
      bodyText: ctaBodyFromCard(card),
      displayText: cta.displayText,
      url: cta.url,
      headerImageUrl: imageUrl,
      shopifyHandle: card.handle,
      shopifyVariantId: card.variantId,
      aiGenerated: true,
    })
    return true
  } catch (err) {
    console.error('[ai auto-reply] checkout product card send failed:', err)
    return false
  }
}

async function sendCheckoutCtaIfInStock(
  sendArgs: SendArgs,
  card: ShopifyProductCard,
  productCardButton?: ProductCardButtonMode,
): Promise<void> {
  const cta = productCardCta(card, parseProductCardButton(productCardButton))
  if (!cta) return
  try {
    await engineSendCtaUrl({
      ...sendArgs,
      bodyText: ctaBodyFromCard(card),
      displayText: cta.displayText,
      url: cta.url,
      aiGenerated: true,
    })
  } catch (err) {
    console.error('[ai auto-reply] checkout CTA send failed:', err)
  }
}

async function liveImageForCard(
  shopify: ShopifyStoreConfig,
  card: ShopifyProductCard,
): Promise<string | null> {
  const handle = handleFromProductUrl(card.productUrl)
  if (!handle) return null
  try {
    const live = await getProductLive(shopify, handle)
    return live?.imageUrl ?? null
  } catch (err) {
    console.warn('[ai auto-reply] live image fetch failed:', err)
    return null
  }
}

async function sendCatalogImage(
  sendArgs: {
    accountId: string
    userId: string
    conversationId: string
    contactId: string
  },
  card: ShopifyProductCard & { imageUrl: string },
): Promise<boolean> {
  try {
    await engineSendMedia({
      ...sendArgs,
      kind: 'image',
      link: card.imageUrl,
      caption: card.caption,
      aiGenerated: true,
    })
    return true
  } catch (err) {
    console.error('[ai auto-reply] product image send failed:', err)
  }
  try {
    const hosted = await rehostPublicImage({
      accountId: sendArgs.accountId,
      sourceUrl: card.imageUrl,
    })
    await engineSendMedia({
      ...sendArgs,
      kind: 'image',
      link: hosted,
      caption: card.caption,
      aiGenerated: true,
    })
    return true
  } catch (err) {
    console.error('[ai auto-reply] catalog image rehost/send failed:', err)
    return false
  }
}

function priceFromCardCaption(caption?: string | null): number | undefined {
  const raw = caption?.trim() ?? ''
  if (!raw) return undefined
  const match = raw.match(/(?:₹|rs\.?|inr)?\s*(\d{2,7}(?:\.\d+)?)/i)
  if (!match) return undefined
  const n = Number(match[1])
  return Number.isFinite(n) ? n : undefined
}
