/**
 * Versioned delivery-address confirmation for automation orders.
 *
 *  recordAddressVersion      new address version → validate → supersede old
 *  requestAddressConfirmation send Confirm / Edit (interactive or template)
 *  handleOrderAddressReply   customer tapped Confirm / Edit
 *  cancelOrderReminders      stop reminders (confirm / edit / cancel / opt-out)
 *
 * Rules enforced here (not by the AI):
 *  - a confirm token approves exactly one address version, once
 *  - an edit supersedes the version and invalidates its buttons
 *  - addresses are locked once booking starts
 *  - every query is filtered by account_id (service-role callers too)
 *  - audit rows carry ids and codes only — no names, phones or addresses
 */

import type { SupabaseClient } from '@supabase/supabase-js'

import { rememberSavedAddress } from '@/lib/commerce/saved-addresses'
import { isUniqueViolation } from '@/lib/contacts/dedupe'
import type { InteractiveButtonsPayload } from '@/lib/whatsapp/interactive'
import { sendMessageToConversation } from '@/lib/whatsapp/send-message'

import {
  ADDRESS_FIELDS,
  normalizeOrderAddress,
  orderAddressFromRow,
  toCommerceBeneficiary,
  type OrderAddress,
} from './address'
import {
  addressConfirmationMessage,
  confirmationCopy,
  confirmationTemplateParams,
  customerLanguage,
  newConfirmToken,
  parseOrderAddressReply,
  type CustomerLanguage,
} from './confirm-message'
import { validateOrderAddress, type PinLookup } from './pin-validate'
import type { OrderAutomationSettings } from './settings'
import {
  canEditAddress,
  canTransitionAddress,
  snapshotFromRow,
  type AddressStatus,
  type FulfillmentStatus,
} from './state'

type Db = SupabaseClient

export interface SentMessage {
  messageId: string
  whatsappMessageId: string
}

/** Outbound WhatsApp, injectable for tests. */
export interface OrderMessenger {
  sendInteractive(conversationId: string, payload: InteractiveButtonsPayload): Promise<SentMessage>
  sendText(conversationId: string, text: string): Promise<SentMessage>
  sendTemplate(
    conversationId: string,
    templateName: string,
    language: string,
    params: { body: string[]; buttonParams: Record<number, string> },
  ): Promise<SentMessage>
}

export function whatsappOrderMessenger(db: Db, accountId: string): OrderMessenger {
  return {
    sendInteractive: (conversationId, payload) =>
      sendMessageToConversation(db, accountId, {
        conversationId,
        messageType: 'interactive',
        interactivePayload: payload,
      }),
    sendText: (conversationId, text) =>
      sendMessageToConversation(db, accountId, {
        conversationId,
        messageType: 'text',
        contentText: text,
      }),
    sendTemplate: (conversationId, templateName, language, params) =>
      sendMessageToConversation(db, accountId, {
        conversationId,
        messageType: 'template',
        templateName,
        templateLanguage: language,
        templateParams: params.body,
        templateMessageParams: { body: params.body, buttonParams: params.buttonParams },
      }),
  }
}

export const ORDER_COLUMNS =
  'id, account_id, contact_id, conversation_id, reference_id, source, confirmation_status, confirmation_requested_at, address_status, payment_mode, payment_status, postbus_sync_status, fulfillment_status, current_address_id, customer_language, hold_reason'

export interface AutomationOrderRow {
  id: string
  account_id: string
  contact_id: string | null
  conversation_id: string | null
  reference_id: string
  source: string
  confirmation_status: string | null
  confirmation_requested_at?: string | null
  address_status: string | null
  payment_mode: string | null
  payment_status: string | null
  postbus_sync_status: string | null
  fulfillment_status: string | null
  current_address_id: string | null
  customer_language: string | null
  hold_reason: string | null
}

const ADDRESS_COLUMNS = `id, account_id, order_id, contact_id, version, status, confirm_token, confirmed_at, ${ADDRESS_FIELDS.join(', ')}`

interface AddressRow extends Partial<Record<(typeof ADDRESS_FIELDS)[number], string | null>> {
  id: string
  account_id: string
  order_id: string
  contact_id: string | null
  version: number
  status: string
  confirm_token: string | null
  confirmed_at: string | null
}

export async function loadAutomationOrder(
  db: Db,
  accountId: string,
  orderId: string,
): Promise<AutomationOrderRow | null> {
  const { data, error } = await db
    .from('whatsapp_commerce_orders')
    .select(ORDER_COLUMNS)
    .eq('account_id', accountId)
    .eq('id', orderId)
    .maybeSingle()
  if (error) throw error
  const row = data as AutomationOrderRow | null
  // Legacy Meta-cart orders have no automation statuses — never touch them.
  return row && snapshotFromRow(row) ? row : null
}

export async function recordOrderEvent(
  db: Db,
  args: {
    accountId: string
    orderId: string
    eventType: string
    actorType: 'customer' | 'merchant' | 'ai' | 'system' | 'postbus'
    actorUserId?: string | null
    payload?: Record<string, unknown>
  },
): Promise<void> {
  const { error } = await db.from('commerce_order_events').insert({
    account_id: args.accountId,
    order_id: args.orderId,
    event_type: args.eventType,
    actor_type: args.actorType,
    actor_user_id: args.actorUserId ?? null,
    payload: args.payload ?? {},
  })
  if (error) console.error('[orders] audit insert failed:', error.code, args.eventType)
}

export async function cancelOrderReminders(
  db: Db,
  args: { accountId: string; orderId: string; reason: string; now?: Date },
): Promise<void> {
  const { error } = await db
    .from('commerce_order_reminders')
    .update({ cancelled_at: (args.now ?? new Date()).toISOString(), cancel_reason: args.reason })
    .eq('account_id', args.accountId)
    .eq('order_id', args.orderId)
    .is('sent_at', null)
    .is('cancelled_at', null)
  if (error) console.error('[orders] cancel reminders failed:', error.code)
}

export async function resolveLanguage(db: Db, order: AutomationOrderRow): Promise<CustomerLanguage> {
  if (order.customer_language) return customerLanguage(order.customer_language)
  if (!order.contact_id) return 'en'
  const { data } = await db
    .from('contact_ai_memory')
    .select('facts')
    .eq('account_id', order.account_id)
    .eq('contact_id', order.contact_id)
    .maybeSingle()
  const facts = (data?.facts ?? {}) as { language_code?: string | null }
  return customerLanguage(facts.language_code)
}

/**
 * Language code of an approved template: the customer's language when
 * that variant exists, else whichever approved variant there is.
 */
export async function templateLanguageFor(
  db: Db,
  accountId: string,
  templateName: string,
  lang: CustomerLanguage,
): Promise<string> {
  const { data } = await db
    .from('message_templates')
    .select('language, status')
    .eq('account_id', accountId)
    .eq('name', templateName)
  const approved = ((data ?? []) as Array<{ language: string | null; status: string | null }>)
    .filter((r) => String(r.status ?? '').toUpperCase() === 'APPROVED' && r.language)
    .map((r) => r.language as string)
  return approved.find((l) => l.toLowerCase().startsWith(lang)) ?? approved[0] ?? 'en_US'
}

/** Move order.address_status only along allowed transitions. */
function nextAddressStatus(current: string | null, to: AddressStatus): AddressStatus | null {
  const from = (current ?? 'missing') as AddressStatus
  return canTransitionAddress(from, to) ? to : null
}

// ---------------------------------------------------------------------------
// 1. New address version
// ---------------------------------------------------------------------------

export type RecordAddressResult =
  | {
      ok: true
      addressId: string
      version: number
      outcome: 'valid' | 'invalid' | 'validation_required'
      issueFields: string[]
      pinStatus: string
    }
  | { ok: false; reason: 'order_not_found' | 'address_locked' | 'cancelled' }

export async function recordAddressVersion(
  db: Db,
  args: {
    accountId: string
    orderId: string
    address: OrderAddress
    source: 'conversation' | 'saved_address' | 'address_form' | 'merchant'
    actorType: 'customer' | 'merchant' | 'ai' | 'system'
    actorUserId?: string | null
    settings: OrderAutomationSettings
    pinLookup: PinLookup | null
  },
): Promise<RecordAddressResult> {
  const order = await loadAutomationOrder(db, args.accountId, args.orderId)
  if (!order) return { ok: false, reason: 'order_not_found' }
  const snap = snapshotFromRow(order)!
  if (snap.confirmation === 'cancelled') return { ok: false, reason: 'cancelled' }
  if (!canEditAddress(snap.fulfillment)) return { ok: false, reason: 'address_locked' }

  const address = normalizeOrderAddress(args.address)
  const validation = await validateOrderAddress(address, {
    pinValidationEnabled: args.settings.toggles.pin_code_validation,
    lookup: args.pinLookup,
  })
  const rowStatus = validation.outcome === 'valid' ? 'valid' : validation.outcome === 'invalid' ? 'invalid' : 'draft'

  let inserted: { id: string; version: number } | null = null
  for (let attempt = 0; attempt < 3 && !inserted; attempt++) {
    const { data: latest, error: latestErr } = await db
      .from('commerce_order_addresses')
      .select('version')
      .eq('account_id', args.accountId)
      .eq('order_id', order.id)
      .order('version', { ascending: false })
      .limit(1)
      .maybeSingle()
    if (latestErr) throw latestErr
    const version = ((latest?.version as number | undefined) ?? 0) + 1
    const { data, error } = await db
      .from('commerce_order_addresses')
      .insert({
        account_id: args.accountId,
        order_id: order.id,
        contact_id: order.contact_id,
        version,
        ...address,
        source: args.source,
        status: rowStatus,
        validation: {
          outcome: validation.outcome,
          issues: validation.issues,
          pin_status: validation.pin.status,
          pin_mismatched: validation.pin.mismatched,
          pin_offices: validation.pin.offices.slice(0, 10),
          checked_at: validation.checkedAt,
        },
        created_by: args.actorUserId ?? null,
      })
      .select('id, version')
      .single()
    if (error) {
      if (isUniqueViolation(error)) continue // concurrent version — recompute
      throw error
    }
    inserted = data as { id: string; version: number }
  }
  if (!inserted) throw new Error('Could not allocate an address version')

  // Older versions (and their buttons) are dead from here on.
  const { error: supErr } = await db
    .from('commerce_order_addresses')
    .update({ status: 'superseded' })
    .eq('account_id', args.accountId)
    .eq('order_id', order.id)
    .lt('version', inserted.version)
    .neq('status', 'superseded')
  if (supErr) throw supErr
  await cancelOrderReminders(db, { accountId: args.accountId, orderId: order.id, reason: 'superseded' })

  const target: AddressStatus =
    validation.outcome === 'valid'
      ? 'valid'
      : validation.outcome === 'validation_required'
        ? 'validation_required'
        : 'collecting'
  const orderPatch: Record<string, unknown> = { current_address_id: inserted.id }
  // From confirmed/awaiting, an edit must pass through `collecting`.
  orderPatch.address_status =
    nextAddressStatus(order.address_status, target) ??
    nextAddressStatus('collecting', target) ??
    'collecting'
  if (snap.fulfillment === 'ready_to_ship') {
    orderPatch.fulfillment_status = 'on_hold'
    orderPatch.hold_reason = 'address_changed'
  }
  const { error: orderErr } = await db
    .from('whatsapp_commerce_orders')
    .update(orderPatch)
    .eq('account_id', args.accountId)
    .eq('id', order.id)
  if (orderErr) throw orderErr

  const issueFields = [...new Set(validation.issues.map((i) => i.field))]
  await recordOrderEvent(db, {
    accountId: args.accountId,
    orderId: order.id,
    eventType: 'address_version_created',
    actorType: args.actorType,
    actorUserId: args.actorUserId,
    payload: {
      version: inserted.version,
      source: args.source,
      outcome: validation.outcome,
      issue_fields: issueFields,
      pin_status: validation.pin.status,
    },
  })

  return {
    ok: true,
    addressId: inserted.id,
    version: inserted.version,
    outcome: validation.outcome,
    issueFields,
    pinStatus: validation.pin.status,
  }
}

// ---------------------------------------------------------------------------
// 2. Ask the customer to confirm
// ---------------------------------------------------------------------------

export type RequestConfirmationResult =
  | { ok: true; channel: 'interactive' | 'template'; addressId: string; version: number }
  | {
      ok: false
      reason:
        | 'order_not_found'
        | 'no_conversation'
        | 'address_not_ready'
        | 'address_locked'
        | 'template_required'
        | 'send_failed'
    }

export async function requestAddressConfirmation(
  db: Db,
  messenger: OrderMessenger,
  args: {
    accountId: string
    orderId: string
    settings: OrderAutomationSettings
    actorType: 'merchant' | 'ai' | 'system'
    actorUserId?: string | null
    now?: Date
  },
): Promise<RequestConfirmationResult> {
  const now = args.now ?? new Date()
  const order = await loadAutomationOrder(db, args.accountId, args.orderId)
  if (!order) return { ok: false, reason: 'order_not_found' }
  if (!order.conversation_id) return { ok: false, reason: 'no_conversation' }
  const snap = snapshotFromRow(order)!
  if (!canEditAddress(snap.fulfillment) || snap.confirmation === 'cancelled') {
    return { ok: false, reason: 'address_locked' }
  }
  if (!order.current_address_id) return { ok: false, reason: 'address_not_ready' }

  const { data: addrData, error: addrErr } = await db
    .from('commerce_order_addresses')
    .select(ADDRESS_COLUMNS)
    .eq('account_id', args.accountId)
    .eq('id', order.current_address_id)
    .maybeSingle()
  if (addrErr) throw addrErr
  const addressRow = addrData as AddressRow | null
  if (!addressRow || !['valid', 'awaiting_confirmation'].includes(addressRow.status)) {
    return { ok: false, reason: 'address_not_ready' }
  }

  const { data: conv } = await db
    .from('conversations')
    .select('customer_service_expires_at')
    .eq('account_id', args.accountId)
    .eq('id', order.conversation_id)
    .maybeSingle()
  const expires = conv?.customer_service_expires_at as string | null | undefined
  const inWindow = Boolean(expires && Date.parse(expires) > now.getTime())
  if (!inWindow && !args.settings.confirmation_template_name) {
    await db
      .from('whatsapp_commerce_orders')
      .update({ hold_reason: 'confirmation_template_missing' })
      .eq('account_id', args.accountId)
      .eq('id', order.id)
    return { ok: false, reason: 'template_required' }
  }

  // New token per send: a resend invalidates the previous message's buttons.
  const token = newConfirmToken()
  const { data: claimed, error: claimErr } = await db
    .from('commerce_order_addresses')
    .update({ status: 'awaiting_confirmation', confirm_token: token, confirmation_sent_at: null, confirmation_wamid: null })
    .eq('account_id', args.accountId)
    .eq('id', addressRow.id)
    .in('status', ['valid', 'awaiting_confirmation'])
    .select('id')
  if (claimErr) throw claimErr
  if (!claimed?.length) return { ok: false, reason: 'address_not_ready' }

  const address = orderAddressFromRow(addressRow)
  const lang = await resolveLanguage(db, order)
  let sent: SentMessage
  let channel: 'interactive' | 'template'
  try {
    if (inWindow) {
      channel = 'interactive'
      sent = await messenger.sendInteractive(
        order.conversation_id,
        addressConfirmationMessage({ orderRef: order.reference_id, address, token, lang }),
      )
    } else {
      channel = 'template'
      const templateName = args.settings.confirmation_template_name!
      sent = await messenger.sendTemplate(
        order.conversation_id,
        templateName,
        await templateLanguageFor(db, args.accountId, templateName, lang),
        confirmationTemplateParams({ orderRef: order.reference_id, address, token }),
      )
    }
  } catch (err) {
    console.error('[orders] confirmation send failed:', err instanceof Error ? err.name : 'error')
    await recordOrderEvent(db, {
      accountId: args.accountId,
      orderId: order.id,
      eventType: 'address_confirmation_send_failed',
      actorType: args.actorType,
      actorUserId: args.actorUserId,
      payload: { version: addressRow.version },
    })
    return { ok: false, reason: 'send_failed' }
  }

  await db
    .from('commerce_order_addresses')
    .update({ confirmation_sent_at: now.toISOString(), confirmation_wamid: sent.whatsappMessageId })
    .eq('account_id', args.accountId)
    .eq('id', addressRow.id)
    .eq('confirm_token', token)

  const orderPatch: Record<string, unknown> = { hold_reason: null }
  const status = nextAddressStatus(order.address_status, 'awaiting_confirmation')
  if (status) orderPatch.address_status = status
  if (!order.customer_language) orderPatch.customer_language = lang
  await db
    .from('whatsapp_commerce_orders')
    .update(orderPatch)
    .eq('account_id', args.accountId)
    .eq('id', order.id)

  await cancelOrderReminders(db, { accountId: args.accountId, orderId: order.id, reason: 'resent', now })
  if (args.settings.toggles.pending_confirmation_reminders && args.settings.reminder_minutes.length) {
    const rows = args.settings.reminder_minutes.map((minutes, step) => ({
      account_id: args.accountId,
      order_id: order.id,
      address_id: addressRow.id,
      step,
      due_at: new Date(now.getTime() + minutes * 60_000).toISOString(),
    }))
    const { error } = await db
      .from('commerce_order_reminders')
      .upsert(rows, { onConflict: 'address_id,step', ignoreDuplicates: true })
    if (error) console.error('[orders] schedule reminders failed:', error.code)
  }

  await recordOrderEvent(db, {
    accountId: args.accountId,
    orderId: order.id,
    eventType: 'address_confirmation_sent',
    actorType: args.actorType,
    actorUserId: args.actorUserId,
    payload: { version: addressRow.version, channel, message_id: sent.messageId },
  })
  return { ok: true, channel, addressId: addressRow.id, version: addressRow.version }
}

// ---------------------------------------------------------------------------
// 3. Customer tapped Confirm / Edit
// ---------------------------------------------------------------------------

export type AddressReplyOutcome =
  | 'confirmed'
  | 'duplicate'
  | 'stale'
  | 'edit_requested'
  | 'locked'
  | 'ignored'

/**
 * Returns null when `replyId` is not an order-address button, so the
 * caller can fall through to other handlers.
 */
export async function handleOrderAddressReply(
  db: Db,
  messenger: OrderMessenger,
  args: {
    accountId: string
    conversationId: string
    contactId: string
    replyId: string | null | undefined
    inboundWamid?: string | null
    loadSettings: () => Promise<OrderAutomationSettings>
    now?: Date
  },
): Promise<AddressReplyOutcome | null> {
  const reply = parseOrderAddressReply(args.replyId)
  if (!reply) return null
  const now = args.now ?? new Date()

  const { data: addrData, error: addrErr } = await db
    .from('commerce_order_addresses')
    .select(ADDRESS_COLUMNS)
    .eq('account_id', args.accountId)
    .eq('confirm_token', reply.token)
    .maybeSingle()
  if (addrErr) throw addrErr
  const addressRow = addrData as AddressRow | null

  const reply_ = async (order: AutomationOrderRow | null, key: 'stale' | 'locked' | 'confirmed' | 'editAsk') => {
    const lang = order ? await resolveLanguage(db, order) : 'en'
    try {
      await messenger.sendText(args.conversationId, confirmationCopy(lang)[key])
    } catch (err) {
      console.error('[orders] reply send failed:', err instanceof Error ? err.name : 'error')
    }
  }

  // Unknown token: rotated by a resend, or never ours. Never approve anything.
  if (!addressRow) {
    await reply_(null, 'stale')
    return 'stale'
  }

  const order = await loadAutomationOrder(db, args.accountId, addressRow.order_id)
  // Token must belong to this customer's conversation/contact.
  if (
    !order ||
    (order.conversation_id !== args.conversationId && order.contact_id !== args.contactId)
  ) {
    console.warn('[orders] address reply does not match conversation; ignored')
    return 'ignored'
  }

  const audit = (eventType: string, payload: Record<string, unknown> = {}) =>
    recordOrderEvent(db, {
      accountId: args.accountId,
      orderId: order.id,
      eventType,
      actorType: 'customer',
      payload: { version: addressRow.version, wamid: args.inboundWamid ?? null, ...payload },
    })

  if (addressRow.status === 'superseded' || order.current_address_id !== addressRow.id) {
    await audit('address_reply_stale', { action: reply.action })
    await reply_(order, 'stale')
    return 'stale'
  }

  const snap = snapshotFromRow(order)!

  if (reply.action === 'confirm') {
    if (addressRow.status === 'confirmed') {
      await audit('address_confirm_duplicate')
      return 'duplicate'
    }
    const { data: won, error: winErr } = await db
      .from('commerce_order_addresses')
      .update({ status: 'confirmed', confirmed_at: now.toISOString(), confirmed_wamid: args.inboundWamid ?? null })
      .eq('account_id', args.accountId)
      .eq('id', addressRow.id)
      .eq('confirm_token', reply.token)
      .eq('status', 'awaiting_confirmation')
      .select('id')
    if (winErr) throw winErr
    if (!won?.length) {
      // Lost a race with a parallel tap/delivery, or not yet sent.
      await audit('address_confirm_duplicate')
      return 'duplicate'
    }

    const status = nextAddressStatus(order.address_status, 'confirmed')
    await db
      .from('whatsapp_commerce_orders')
      .update({ address_status: status ?? 'confirmed', hold_reason: null })
      .eq('account_id', args.accountId)
      .eq('id', order.id)
      .eq('current_address_id', addressRow.id)

    await cancelOrderReminders(db, { accountId: args.accountId, orderId: order.id, reason: 'confirmed', now })
    const settings = await args.loadSettings()
    if (settings.save_to_address_book && order.contact_id) {
      await rememberSavedAddress({
        db,
        accountId: args.accountId,
        contactId: order.contact_id,
        beneficiary: toCommerceBeneficiary(orderAddressFromRow(addressRow)),
      })
    }
    await audit('address_confirmed')
    await reply_(order, 'confirmed')
    return 'confirmed'
  }

  // Edit
  if (!canEditAddress(snap.fulfillment as FulfillmentStatus)) {
    await audit('address_edit_rejected_locked')
    await reply_(order, 'locked')
    return 'locked'
  }
  const { data: edited, error: editErr } = await db
    .from('commerce_order_addresses')
    .update({ status: 'superseded' })
    .eq('account_id', args.accountId)
    .eq('id', addressRow.id)
    .eq('confirm_token', reply.token)
    .in('status', ['awaiting_confirmation', 'confirmed'])
    .select('id')
  if (editErr) throw editErr
  if (!edited?.length) {
    await audit('address_reply_stale', { action: 'edit' })
    await reply_(order, 'stale')
    return 'stale'
  }

  const orderPatch: Record<string, unknown> = { address_status: 'collecting', hold_reason: 'address_edit_requested' }
  if (snap.fulfillment === 'ready_to_ship' || snap.fulfillment === 'not_ready') {
    orderPatch.fulfillment_status = 'on_hold'
  }
  await db
    .from('whatsapp_commerce_orders')
    .update(orderPatch)
    .eq('account_id', args.accountId)
    .eq('id', order.id)
  await cancelOrderReminders(db, { accountId: args.accountId, orderId: order.id, reason: 'edit', now })
  await audit('address_edit_requested')
  await reply_(order, 'editAsk')
  return 'edit_requested'
}
