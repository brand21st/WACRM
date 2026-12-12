/**
 * Messaging accounts linked to a connected WhatsApp number.
 *
 * Under Meta's account model a Messaging account (existing WABA IDs are
 * Messaging account IDs) owns templates, billing and webhook
 * subscriptions, and one phone number can be reachable through several.
 * whatsapp_messaging_accounts (migration 118) holds the set per number;
 * at most one is the default.
 *
 * Derived state kept on whatsapp_config so hot paths need no join:
 *   waba_id                     — the default Messaging account (templates,
 *                                 subscription); unchanged meaning for
 *                                 every existing caller.
 *   send_messaging_account_id   — set only when >1 account is linked, so
 *                                 sends carry `messaging_account_id`.
 *   messaging_account_ambiguous — >1 linked, none default → sends refused.
 */

import type { SupabaseClient } from '@supabase/supabase-js'
import { invalidateSendRoutingCache } from '@/lib/whatsapp/send-routing'

export const MESSAGING_ACCOUNT_ID_RE = /^\d{5,32}$/

export interface MessagingAccountLink {
  messaging_account_id: string
  is_default: boolean
}

export interface MessagingAccountSelection {
  /** Default Messaging account (written to whatsapp_config.waba_id), or null. */
  defaultId: string | null
  /** messaging_account_id to send with, or null to let Meta pick the only one. */
  sendMessagingAccountId: string | null
  ambiguous: boolean
}

/**
 * Pure: derive the config columns from the linked set.
 *   0 links  → nothing known; Meta picks (legacy rows without a WABA ID)
 *   1 link   → that one is the default; no parameter needed on sends
 *   2+ links → the default goes on every send; no default = ambiguous
 */
export function computeMessagingAccountSelection(
  links: readonly MessagingAccountLink[],
): MessagingAccountSelection {
  const unique = new Map<string, MessagingAccountLink>()
  for (const l of links) {
    const id = l.messaging_account_id.trim()
    if (!id) continue
    const prev = unique.get(id)
    unique.set(id, { messaging_account_id: id, is_default: Boolean(prev?.is_default || l.is_default) })
  }
  const list = [...unique.values()]
  if (list.length === 0) {
    return { defaultId: null, sendMessagingAccountId: null, ambiguous: false }
  }
  const defaults = list.filter((l) => l.is_default)
  if (list.length === 1) {
    return { defaultId: list[0].messaging_account_id, sendMessagingAccountId: null, ambiguous: false }
  }
  if (defaults.length !== 1) {
    return { defaultId: null, sendMessagingAccountId: null, ambiguous: true }
  }
  return {
    defaultId: defaults[0].messaging_account_id,
    sendMessagingAccountId: defaults[0].messaging_account_id,
    ambiguous: false,
  }
}

/**
 * Recompute and persist the derived columns for one number. Call after
 * any change to its whatsapp_messaging_accounts rows.
 */
export async function syncMessagingAccountSelection(
  db: SupabaseClient,
  args: { whatsappConfigId: string; phoneNumberId?: string | null },
): Promise<MessagingAccountSelection> {
  const { data, error } = await db
    .from('whatsapp_messaging_accounts')
    .select('messaging_account_id, is_default')
    .eq('whatsapp_config_id', args.whatsappConfigId)
  if (error) throw new Error(`Failed to load Messaging accounts: ${error.message}`)
  const selection = computeMessagingAccountSelection((data ?? []) as MessagingAccountLink[])

  const update: Record<string, unknown> = {
    send_messaging_account_id: selection.sendMessagingAccountId,
    messaging_account_ambiguous: selection.ambiguous,
    updated_at: new Date().toISOString(),
  }
  // Only overwrite waba_id with a concrete default — never blank it,
  // templates and subscriptions keep working off the last known one.
  if (selection.defaultId) update.waba_id = selection.defaultId

  const { error: updErr } = await db
    .from('whatsapp_config')
    .update(update)
    .eq('id', args.whatsappConfigId)
  if (updErr) throw new Error(`Failed to update WhatsApp config: ${updErr.message}`)
  invalidateSendRoutingCache(args.phoneNumberId ?? undefined)
  return selection
}

/**
 * Make sure `messagingAccountId` is linked to the number. When the
 * number has no default yet, it becomes the default. Never demotes an
 * existing default — switching accounts is an explicit admin action.
 */
export async function upsertMessagingAccountLink(
  db: SupabaseClient,
  args: {
    accountId: string
    whatsappConfigId: string
    messagingAccountId: string
    source: 'manual' | 'embedded_signup' | 'waba_backfill'
    subscribedAppsAt?: string | null
    lastSubscriptionError?: string | null
    makeDefault?: boolean
  },
): Promise<void> {
  const id = args.messagingAccountId.trim()
  if (!MESSAGING_ACCOUNT_ID_RE.test(id)) {
    throw new Error('Messaging account ID must be numeric.')
  }
  const { data: existing, error } = await db
    .from('whatsapp_messaging_accounts')
    .select('id, messaging_account_id, is_default')
    .eq('whatsapp_config_id', args.whatsappConfigId)
  if (error) throw new Error(`Failed to load Messaging accounts: ${error.message}`)
  const rows = (existing ?? []) as { id: string; messaging_account_id: string; is_default: boolean }[]
  const current = rows.find((r) => r.messaging_account_id === id)
  const hasDefault = rows.some((r) => r.is_default)

  if (args.makeDefault && hasDefault && !current?.is_default) {
    const { error: clearErr } = await db
      .from('whatsapp_messaging_accounts')
      .update({ is_default: false })
      .eq('whatsapp_config_id', args.whatsappConfigId)
      .eq('is_default', true)
    if (clearErr) throw new Error(`Failed to change default: ${clearErr.message}`)
  }
  const isDefault = Boolean(current?.is_default || args.makeDefault || !hasDefault)

  const patch: Record<string, unknown> = { is_default: isDefault }
  if (args.subscribedAppsAt !== undefined) patch.subscribed_apps_at = args.subscribedAppsAt
  if (args.lastSubscriptionError !== undefined) {
    patch.last_subscription_error = args.lastSubscriptionError
  }

  if (current) {
    const { error: updErr } = await db
      .from('whatsapp_messaging_accounts')
      .update(patch)
      .eq('id', current.id)
    if (updErr) throw new Error(`Failed to update Messaging account: ${updErr.message}`)
  } else {
    const { error: insErr } = await db.from('whatsapp_messaging_accounts').insert({
      account_id: args.accountId,
      whatsapp_config_id: args.whatsappConfigId,
      messaging_account_id: id,
      source: args.source,
      ...patch,
    })
    if (insErr) throw new Error(`Failed to link Messaging account: ${insErr.message}`)
  }
}

/** True when the column/table from migration 118 is missing (not yet applied). */
export function isMissingSchemaError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String((err as { message?: string })?.message ?? err)
  return /does not exist|could not find the .* (column|table)|schema cache/i.test(msg)
}
