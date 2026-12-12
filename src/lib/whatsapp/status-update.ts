/**
 * Apply WhatsApp delivery-status webhooks (sent / delivered / read /
 * failed) to the outgoing message they belong to.
 *
 * Meta: webhooks "can be delayed or arrive out of order", retries are
 * sent for up to 7 days, and duplicates are expected. So:
 *   * statuses only move forward: sending → sent → delivered → read
 *   * `failed` is accepted only before delivery, and a late `sent` never
 *     overwrites `failed`
 *   * replays of the same status are no-ops
 *   * every update is conditional on the status it saw (`.in('status',
 *     …)`), so two concurrent deliveries cannot regress a row
 *
 * Meta message IDs are not unique across numbers (migration 009), so the
 * lookup is scoped to the tenant that owns the receiving number. A
 * status for a number Vachat routes to tenant A can never touch tenant
 * B's messages.
 */

import type { SupabaseClient } from '@supabase/supabase-js'
import { isMissingSchemaError } from '@/lib/whatsapp/messaging-accounts'
import { redactSecrets } from '@/lib/whatsapp/registration-flow'

export const MESSAGE_STATUS_ORDER = ['sending', 'sent', 'delivered', 'read'] as const
export type StoredMessageStatus = (typeof MESSAGE_STATUS_ORDER)[number] | 'failed'

function rank(s: string | null | undefined): number {
  return (MESSAGE_STATUS_ORDER as readonly string[]).indexOf(s ?? '')
}

/** Can a stored message move from `current` to `incoming`? */
export function canApplyMessageStatus(current: string | null | undefined, incoming: string): boolean {
  if (incoming === 'failed') return current == null || current === 'sending' || current === 'sent'
  if (current === 'failed') return false
  const ii = rank(incoming)
  if (ii < 0) return false // played, deleted, warning… — not stored on messages
  const ci = rank(current)
  if (ci < 0) return true
  return ii > ci
}

/** Statuses a row may currently hold for `incoming` to apply. */
export function priorStatusesFor(incoming: string): string[] {
  if (incoming === 'failed') return ['sending', 'sent']
  const ii = rank(incoming)
  if (ii < 0) return []
  return MESSAGE_STATUS_ORDER.slice(0, ii) as unknown as string[]
}

export interface MetaStatusError {
  code?: number
  title?: string
  message?: string
  error_data?: { details?: string }
  href?: string
}

export interface RedactedStatusError {
  code: number | null
  title: string | null
  message: string | null
  details: string | null
}

/** Keep what helps troubleshooting; strip anything token- or PIN-shaped. */
export function redactStatusErrors(
  errors: readonly MetaStatusError[] | undefined,
): RedactedStatusError | null {
  const e = errors?.[0]
  if (!e) return null
  const clip = (v: unknown) =>
    typeof v === 'string' && v.trim() ? redactSecrets(v.trim()).slice(0, 500) : null
  return {
    code: typeof e.code === 'number' ? e.code : null,
    title: clip(e.title),
    message: clip(e.message),
    details: clip(e.error_data?.details),
  }
}

export interface IncomingStatus {
  id: string
  status: string
  timestamp?: string
  errors?: MetaStatusError[]
}

export interface ApplyStatusResult {
  /** Rows in the tenant carrying this Meta message id. */
  matched: { id: string; conversation_id: string; status: string }[]
  /** Rows whose status actually changed. */
  updatedIds: string[]
}

/**
 * Update `messages` rows for one status event, scoped to `accountId`.
 */
export async function applyMessageStatus(
  db: SupabaseClient,
  args: { accountId: string; status: IncomingStatus },
): Promise<ApplyStatusResult> {
  const { accountId, status } = args
  const { data, error } = await db
    .from('messages')
    .select('id, status, conversation_id, conversations!inner(account_id)')
    .eq('message_id', status.id)
    .eq('conversations.account_id', accountId)
  if (error) {
    console.error('[status] message lookup failed:', error.message)
    return { matched: [], updatedIds: [] }
  }
  const matched = ((data ?? []) as { id: string; status: string; conversation_id: string }[]).map(
    (r) => ({ id: r.id, status: r.status, conversation_id: r.conversation_id }),
  )
  const prior = priorStatusesFor(status.status)
  const updatedIds: string[] = []
  const statusError = status.status === 'failed' ? redactStatusErrors(status.errors) : null

  for (const row of matched) {
    if (!canApplyMessageStatus(row.status, status.status)) continue
    const patch: Record<string, unknown> = {
      status: status.status,
      status_updated_at: new Date().toISOString(),
    }
    if (statusError) patch.status_error = statusError
    let res = await db
      .from('messages')
      .update(patch)
      .eq('id', row.id)
      .in('status', prior)
      .select('id')
    if (res.error && isMissingSchemaError(res.error)) {
      // Migration 118 not applied yet: fall back to the status column only.
      res = await db
        .from('messages')
        .update({ status: status.status })
        .eq('id', row.id)
        .in('status', prior)
        .select('id')
    }
    if (res.error) {
      console.error('[status] message update failed:', res.error.message)
      continue
    }
    if (res.data && res.data.length > 0) updatedIds.push(row.id)
  }
  return { matched, updatedIds }
}

// Broadcast recipients carry their own ladder that also includes
// `pending` and `replied`.
const RECIPIENT_LADDER = ['pending', 'sent', 'delivered', 'read', 'replied'] as const

export function canApplyRecipientStatus(current: string, incoming: string): boolean {
  if (incoming === 'failed') return current === 'pending' || current === 'sent'
  if (current === 'failed') return false
  const ii = (RECIPIENT_LADDER as readonly string[]).indexOf(incoming)
  const ci = (RECIPIENT_LADDER as readonly string[]).indexOf(current)
  if (ii < 0) return false
  if (ci < 0) return true
  return ii > ci
}

/** Mirror a status onto the tenant's broadcast_recipients row, if any. */
export async function applyBroadcastRecipientStatus(
  db: SupabaseClient,
  args: { accountId: string; status: IncomingStatus },
): Promise<boolean> {
  const { accountId, status } = args
  const { data: rows, error } = await db
    .from('broadcast_recipients')
    .select('id, status, broadcasts!inner(account_id)')
    .eq('whatsapp_message_id', status.id)
    .eq('broadcasts.account_id', accountId)
    .limit(1)
  if (error) {
    console.error('[status] broadcast recipient lookup failed:', error.message)
    return false
  }
  const recipient = (rows ?? [])[0] as { id: string; status: string } | undefined
  if (!recipient || !canApplyRecipientStatus(recipient.status, status.status)) return false

  const ts = status.timestamp ? Number.parseInt(status.timestamp, 10) : NaN
  const tsIso = Number.isFinite(ts) ? new Date(ts * 1000).toISOString() : new Date().toISOString()
  const update: Record<string, unknown> = { status: status.status }
  if (status.status === 'sent') update.sent_at = tsIso
  if (status.status === 'delivered') update.delivered_at = tsIso
  if (status.status === 'read') update.read_at = tsIso
  if (status.status === 'failed') {
    const e = redactStatusErrors(status.errors)
    if (e) update.error_message = [e.code, e.title, e.details ?? e.message].filter(Boolean).join(' — ')
  }
  const { error: updErr } = await db
    .from('broadcast_recipients')
    .update(update)
    .eq('id', recipient.id)
    .eq('status', recipient.status)
  if (updErr) {
    console.error('[status] broadcast recipient update failed:', updErr.message)
    return false
  }
  return true
}
