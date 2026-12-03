/**
 * Address-confirmation reminders (default 30 min / 6 h / 24 h).
 *
 * Drained by the existing minute cron (`/api/automations/cron`) and
 * `/api/orders/reminders/cron`. Each reminder is claimed with a
 * conditional update so two workers can never send it twice. A
 * reminder only re-sends the SAME confirmation (same token) — it never
 * confirms, books or changes the order.
 */

import type { SupabaseClient } from '@supabase/supabase-js'

import { orderAddressFromRow, ADDRESS_FIELDS } from './address'
import {
  addressConfirmationMessage,
  confirmationCopy,
  confirmationTemplateParams,
  customerLanguage,
  isReminderOptOut,
} from './confirm-message'
import {
  loadAutomationOrder,
  recordOrderEvent,
  templateLanguageFor,
  type OrderMessenger,
} from './confirm'
import { parseOrderAutomationSettings, type OrderAutomationSettings } from './settings'

type Db = SupabaseClient

export async function loadOrderAutomationSettings(
  db: Db,
  accountId: string,
): Promise<OrderAutomationSettings> {
  const { data, error } = await db
    .from('postbus_integrations')
    .select('order_automation')
    .eq('account_id', accountId)
    .maybeSingle()
  if (error) throw error
  return parseOrderAutomationSettings(data?.order_automation)
}

interface ReminderRow {
  id: string
  account_id: string
  order_id: string
  address_id: string
  step: number
  due_at: string
}

export interface DrainResult {
  due: number
  sent: number
  cancelled: number
  failed: number
}

async function cancel(db: Db, row: ReminderRow, reason: string, now: Date) {
  await db
    .from('commerce_order_reminders')
    .update({ cancelled_at: now.toISOString(), cancel_reason: reason })
    .eq('account_id', row.account_id)
    .eq('id', row.id)
    .is('sent_at', null)
}

export async function drainDueAddressReminders(
  db: Db,
  messengerFor: (accountId: string) => OrderMessenger,
  opts: { now?: Date; limit?: number } = {},
): Promise<DrainResult> {
  const now = opts.now ?? new Date()
  const { data, error } = await db
    .from('commerce_order_reminders')
    .select('id, account_id, order_id, address_id, step, due_at')
    .is('sent_at', null)
    .is('cancelled_at', null)
    .lte('due_at', now.toISOString())
    .order('due_at', { ascending: true })
    .limit(opts.limit ?? 50)
  if (error) throw error
  const rows = (data ?? []) as ReminderRow[]
  const result: DrainResult = { due: rows.length, sent: 0, cancelled: 0, failed: 0 }
  const settingsCache = new Map<string, OrderAutomationSettings>()

  for (const row of rows) {
    try {
      let settings = settingsCache.get(row.account_id)
      if (!settings) {
        settings = await loadOrderAutomationSettings(db, row.account_id)
        settingsCache.set(row.account_id, settings)
      }
      if (!settings.toggles.pending_confirmation_reminders) {
        await cancel(db, row, 'disabled', now)
        result.cancelled++
        continue
      }

      const order = await loadAutomationOrder(db, row.account_id, row.order_id)
      const { data: addr } = await db
        .from('commerce_order_addresses')
        .select(`id, status, confirm_token, version, ${ADDRESS_FIELDS.join(', ')}`)
        .eq('account_id', row.account_id)
        .eq('id', row.address_id)
        .maybeSingle()
      const address = addr as (Record<string, unknown> & { status: string; confirm_token: string | null; version: number }) | null
      if (
        !order ||
        !order.conversation_id ||
        order.confirmation_status === 'cancelled' ||
        order.current_address_id !== row.address_id ||
        !address ||
        address.status !== 'awaiting_confirmation' ||
        !address.confirm_token
      ) {
        await cancel(db, row, 'no_longer_pending', now)
        result.cancelled++
        continue
      }

      const { data: conv } = await db
        .from('conversations')
        .select('customer_service_expires_at')
        .eq('account_id', row.account_id)
        .eq('id', order.conversation_id)
        .maybeSingle()
      const expires = conv?.customer_service_expires_at as string | null | undefined
      const inWindow = Boolean(expires && Date.parse(expires) > now.getTime())
      const templateName = settings.reminder_template_name ?? settings.confirmation_template_name
      if (!inWindow && !templateName) {
        await cancel(db, row, 'outside_window_no_template', now)
        result.cancelled++
        continue
      }

      // Claim before sending: only one worker wins.
      const { data: claimed } = await db
        .from('commerce_order_reminders')
        .update({ sent_at: now.toISOString() })
        .eq('account_id', row.account_id)
        .eq('id', row.id)
        .is('sent_at', null)
        .is('cancelled_at', null)
        .select('id')
      if (!claimed?.length) continue

      const lang = customerLanguage(order.customer_language)
      const parsed = orderAddressFromRow(address as Parameters<typeof orderAddressFromRow>[0])
      const messenger = messengerFor(row.account_id)
      if (inWindow) {
        const message = addressConfirmationMessage({
          orderRef: order.reference_id,
          address: parsed,
          token: address.confirm_token,
          lang,
        })
        await messenger.sendInteractive(order.conversation_id, {
          ...message,
          body: `${confirmationCopy(lang).reminder}\n\n${message.body}`.slice(0, 1024),
        })
      } else {
        await messenger.sendTemplate(
          order.conversation_id,
          templateName!,
          await templateLanguageFor(db, row.account_id, templateName!, lang),
          confirmationTemplateParams({ orderRef: order.reference_id, address: parsed, token: address.confirm_token }),
        )
      }
      await recordOrderEvent(db, {
        accountId: row.account_id,
        orderId: row.order_id,
        eventType: 'address_reminder_sent',
        actorType: 'system',
        payload: { step: row.step, version: address.version, channel: inWindow ? 'interactive' : 'template' },
      })
      result.sent++
    } catch (err) {
      result.failed++
      console.error('[orders] reminder failed:', row.id, err instanceof Error ? err.name : 'error')
    }
  }
  return result
}

/**
 * Customer said STOP: cancel every pending reminder for their orders.
 * Returns true when the message was an opt-out (caller may still let
 * the AI/flows see it).
 */
export async function handleReminderOptOut(
  db: Db,
  args: { accountId: string; contactId: string; text: string | null | undefined; now?: Date },
): Promise<boolean> {
  if (!isReminderOptOut(args.text)) return false
  const now = args.now ?? new Date()
  const { data: orders } = await db
    .from('whatsapp_commerce_orders')
    .select('id')
    .eq('account_id', args.accountId)
    .eq('contact_id', args.contactId)
    .not('confirmation_status', 'is', null)
  const ids = ((orders ?? []) as Array<{ id: string }>).map((o) => o.id)
  if (!ids.length) return true
  const { data: cancelled } = await db
    .from('commerce_order_reminders')
    .update({ cancelled_at: now.toISOString(), cancel_reason: 'opt_out' })
    .eq('account_id', args.accountId)
    .in('order_id', ids)
    .is('sent_at', null)
    .is('cancelled_at', null)
    .select('order_id')
  const touched = new Set(((cancelled ?? []) as Array<{ order_id: string }>).map((r) => r.order_id))
  for (const orderId of touched) {
    await recordOrderEvent(db, {
      accountId: args.accountId,
      orderId,
      eventType: 'reminders_opt_out',
      actorType: 'customer',
    })
  }
  return true
}
