import type { SupabaseClient } from '@supabase/supabase-js'

import { cancelConversationFollowUp } from '@/lib/ai/follow-up'
import { resolveAuditUserId } from '@/lib/api/v1/contacts'
import { findExistingContact, isUniqueViolation } from '@/lib/contacts/dedupe'
import { sanitizePhoneForMeta } from '@/lib/whatsapp/phone-utils'
import { resolveConversationByPhone } from '@/lib/whatsapp/resolve-conversation'
import {
  digitsOnly,
  isoFromUnix,
  mapCoexistenceMessage,
  mapHistoryStatus,
  type CoexistenceMessage,
} from '@/lib/whatsapp/coexistence/message-content'

export interface CoexistenceConfig {
  account_id: string
  phone_number_id: string
}

/** Load the account bound to a phone_number_id (exactly one, or null). */
export async function loadConfigByPhoneNumberId(
  db: SupabaseClient,
  phoneNumberId: string,
): Promise<CoexistenceConfig | null> {
  const { data, error } = await db
    .from('whatsapp_config')
    .select('account_id, phone_number_id')
    .eq('phone_number_id', phoneNumberId)
  if (error) {
    console.error('[coexistence] config lookup failed:', phoneNumberId, error)
    return null
  }
  if (!data || data.length !== 1) {
    if (data && data.length > 1) {
      console.error('[coexistence] multiple configs for', phoneNumberId)
    }
    return null
  }
  return data[0] as CoexistenceConfig
}

/**
 * Move the conversation preview forward only — an imported message
 * from three months ago must not replace today's preview.
 */
async function bumpConversationPreview(
  db: SupabaseClient,
  conversationId: string,
  text: string,
  at: string,
): Promise<void> {
  const { data: conv } = await db
    .from('conversations')
    .select('last_message_at')
    .eq('id', conversationId)
    .maybeSingle()
  const current = conv?.last_message_at ? Date.parse(conv.last_message_at) : 0
  if (current && current >= Date.parse(at)) return
  await db
    .from('conversations')
    .update({
      last_message_text: text,
      last_message_at: at,
      updated_at: new Date().toISOString(),
    })
    .eq('id', conversationId)
}

function previewText(contentText: string | null, contentType: string): string {
  return contentText?.trim() || `[${contentType}]`
}

// ------------------------------------------------------------------
// smb_message_echoes — merchant sent a message from the phone app
// ------------------------------------------------------------------

/**
 * Mirror a message the merchant sent from the WhatsApp Business app
 * into the inbox as an agent message. Stored as `sender_type='agent'`
 * so every "a human replied" check (AI follow-up, takeover) treats it
 * the same as a reply typed in Vachat.
 */
export async function persistMessageEcho(args: {
  db: SupabaseClient
  config: CoexistenceConfig
  echo: CoexistenceMessage
}): Promise<'inserted' | 'duplicate' | 'skipped'> {
  const { db, config, echo } = args
  const to = sanitizePhoneForMeta(echo.to)
  if (!echo.id || !to) return 'skipped'

  const mapped = mapCoexistenceMessage(echo)
  if (!mapped) return 'skipped'

  const resolved = await resolveConversationByPhone(db, config.account_id, to)
  const createdAt = isoFromUnix(echo.timestamp)

  const { data: inserted, error } = await db
    .from('messages')
    .upsert(
      {
        conversation_id: resolved.conversationId,
        sender_type: 'agent',
        content_type: mapped.contentType,
        content_text: mapped.contentText,
        media_url: mapped.mediaUrl,
        media_type: mapped.mediaType,
        template_name: mapped.templateName,
        message_id: echo.id,
        status: 'sent',
        sent_via: 'business_app',
        created_at: createdAt,
      },
      { onConflict: 'conversation_id,message_id', ignoreDuplicates: true },
    )
    .select('id')
  if (error) throw new Error(`echo insert failed: ${error.message}`)
  if (!inserted || inserted.length === 0) return 'duplicate'

  await bumpConversationPreview(
    db,
    resolved.conversationId,
    previewText(mapped.contentText, mapped.contentType),
    createdAt,
  )
  await cancelConversationFollowUp({
    db,
    accountId: config.account_id,
    conversationId: resolved.conversationId,
  }).catch((err) => console.warn('[coexistence] follow-up cancel failed:', err))

  return 'inserted'
}

// ------------------------------------------------------------------
// smb_app_state_sync — address book contacts
// ------------------------------------------------------------------

export interface StateSyncItem {
  type?: string
  action?: string
  contact?: {
    full_name?: string
    first_name?: string
    phone_number?: string
  }
}

/**
 * Upsert address-book contacts. Never creates conversations, never
 * deletes CRM contacts on `remove`, and never overwrites a name a
 * teammate already set — only fills names that are empty or still
 * just the phone number.
 */
export async function persistStateSyncContact(args: {
  db: SupabaseClient
  config: CoexistenceConfig
  item: StateSyncItem
}): Promise<'created' | 'updated' | 'unchanged' | 'skipped'> {
  const { db, config, item } = args
  if (item.type !== 'contact' || item.action !== 'add') return 'skipped'
  const phone = sanitizePhoneForMeta(item.contact?.phone_number)
  if (!phone) return 'skipped'
  const name =
    item.contact?.full_name?.trim() || item.contact?.first_name?.trim() || ''

  const existing = await findExistingContact(db, config.account_id, phone)
  if (existing) {
    const current = (existing.name ?? '').trim()
    const placeholder = !current || digitsOnly(current) === digitsOnly(phone)
    if (!name || !placeholder || current === name) return 'unchanged'
    await db
      .from('contacts')
      .update({ name, updated_at: new Date().toISOString() })
      .eq('id', existing.id)
    return 'updated'
  }

  const ownerUserId = await resolveAuditUserId(db, config.account_id)
  const { error } = await db.from('contacts').insert({
    account_id: config.account_id,
    user_id: ownerUserId,
    phone,
    name: name || phone,
  })
  if (error) {
    if (isUniqueViolation(error)) return 'unchanged'
    throw new Error(`contact insert failed: ${error.message}`)
  }
  return 'created'
}

// ------------------------------------------------------------------
// history — shared chat history (up to 180 days)
// ------------------------------------------------------------------

export interface HistoryThread {
  id?: string
  context?: { wa_id?: string }
  messages?: CoexistenceMessage[]
}

export interface HistoryImportStats {
  threads: number
  inserted: number
  updated: number
  skipped: number
}

/**
 * Import one history thread. Customer messages are stored without
 * touching unread counts or the 24h service window — they predate
 * onboarding, and Meta opens no Cloud API window for them.
 */
export async function importHistoryThread(args: {
  db: SupabaseClient
  config: CoexistenceConfig
  businessPhone: string
  thread: HistoryThread
  stats: HistoryImportStats
}): Promise<void> {
  const { db, config, thread, stats } = args
  const customerPhone = sanitizePhoneForMeta(thread.context?.wa_id ?? thread.id)
  const messages = thread.messages ?? []
  if (!customerPhone || messages.length === 0) {
    stats.skipped += messages.length
    return
  }
  stats.threads += 1

  const resolved = await resolveConversationByPhone(
    db,
    config.account_id,
    customerPhone,
  )
  const business = digitsOnly(args.businessPhone)

  const rows: Record<string, unknown>[] = []
  let latest: { at: string; text: string } | null = null
  for (const message of messages) {
    const mapped = mapCoexistenceMessage(message)
    if (!message.id || !mapped) {
      stats.skipped += 1
      continue
    }
    const fromBusiness =
      Boolean(message.to) ||
      (business.length > 0 && digitsOnly(message.from) === business)
    const createdAt = isoFromUnix(message.timestamp)
    rows.push({
      conversation_id: resolved.conversationId,
      sender_type: fromBusiness ? 'agent' : 'customer',
      content_type: mapped.contentType,
      content_text: mapped.contentText,
      media_url: mapped.mediaUrl,
      media_type: mapped.mediaType,
      template_name: mapped.templateName,
      message_id: message.id,
      status: mapHistoryStatus(message.history_context?.status, fromBusiness),
      sent_via: 'history_import',
      created_at: createdAt,
    })
    if (!latest || Date.parse(createdAt) > Date.parse(latest.at)) {
      latest = {
        at: createdAt,
        text: previewText(mapped.contentText, mapped.contentType),
      }
    }
  }

  for (let i = 0; i < rows.length; i += 200) {
    const batch = rows.slice(i, i + 200)
    const { data, error } = await db
      .from('messages')
      .upsert(batch, {
        onConflict: 'conversation_id,message_id',
        ignoreDuplicates: true,
      })
      .select('id')
    if (error) throw new Error(`history insert failed: ${error.message}`)
    const inserted = data?.length ?? 0
    stats.inserted += inserted
    stats.skipped += batch.length - inserted
  }

  if (latest) {
    await bumpConversationPreview(db, resolved.conversationId, latest.text, latest.at)
  }
}

/**
 * Follow-up history webhook carrying the real content of a message
 * first sent as `media_placeholder`. Fill in the existing row; if the
 * placeholder never arrived, import it as a new message.
 */
export async function applyHistoryMediaMessage(args: {
  db: SupabaseClient
  config: CoexistenceConfig
  businessPhone: string
  message: CoexistenceMessage
  stats: HistoryImportStats
}): Promise<void> {
  const { db, config, message, stats } = args
  const mapped = mapCoexistenceMessage(message)
  if (!message.id || !mapped) {
    stats.skipped += 1
    return
  }

  // wamids are globally unique, but confirm the row belongs to this
  // account before rewriting it.
  const { data: candidates } = await db
    .from('messages')
    .select('id, conversation_id')
    .eq('message_id', message.id)
    .limit(5)
  let rows: Array<{ id: string }> = []
  if (candidates && candidates.length > 0) {
    const { data: owned } = await db
      .from('conversations')
      .select('id')
      .eq('account_id', config.account_id)
      .in(
        'id',
        candidates.map((c) => c.conversation_id as string),
      )
    const ownedIds = new Set((owned ?? []).map((c) => c.id as string))
    rows = candidates.filter((c) => ownedIds.has(c.conversation_id as string))
  }

  if (rows.length > 0) {
    const { error } = await db
      .from('messages')
      .update({
        content_type: mapped.contentType,
        content_text: mapped.contentText,
        media_url: mapped.mediaUrl,
        media_type: mapped.mediaType,
      })
      .eq('id', rows[0].id)
    if (error) throw new Error(`history media update failed: ${error.message}`)
    stats.updated += 1
    return
  }

  const business = digitsOnly(args.businessPhone)
  const fromBusiness = digitsOnly(message.from) === business
  const counterpart = fromBusiness ? message.to : message.from
  await importHistoryThread({
    db,
    config,
    businessPhone: args.businessPhone,
    thread: { id: counterpart, messages: [message] },
    stats,
  })
}
