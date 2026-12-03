import type { SupabaseClient } from '@supabase/supabase-js'

export interface OrderAutomationMetrics {
  totalOrders: number
  detected: number
  createdManually: number
  confirmed: number
  addressesPending: number
  addressesConfirmed: number
  synced: number
  fulfilledAuto: number
  fulfilledManual: number
  bookingFailed: number
  delivered: number
  ndr: number
  rto: number
  confirmationsSent: number
  confirmationsConfirmed: number
  /** 0–1, or null when no confirmation message was sent in the range. */
  confirmationRate: number | null
  /** Seconds from the (latest) confirmation send to the customer's tap. */
  avgConfirmationSeconds: number | null
}

function n(v: unknown): number {
  const x = Number(v)
  return Number.isFinite(x) && x > 0 ? Math.round(x) : 0
}

export function normalizeOrderMetrics(raw: unknown): OrderAutomationMetrics {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const sent = n(r.confirmations_sent)
  const confirmedTaps = n(r.confirmations_confirmed)
  const avg = r.avg_confirmation_seconds == null ? null : Number(r.avg_confirmation_seconds)
  return {
    totalOrders: n(r.total_orders),
    detected: n(r.detected),
    createdManually: n(r.created_manually),
    confirmed: n(r.confirmed),
    addressesPending: n(r.addresses_pending),
    addressesConfirmed: n(r.addresses_confirmed),
    synced: n(r.synced),
    fulfilledAuto: n(r.fulfilled_auto),
    fulfilledManual: n(r.fulfilled_manual),
    bookingFailed: n(r.booking_failed),
    delivered: n(r.delivered),
    ndr: n(r.ndr),
    rto: n(r.rto),
    confirmationsSent: sent,
    confirmationsConfirmed: confirmedTaps,
    confirmationRate: sent ? Math.min(1, confirmedTaps / sent) : null,
    avgConfirmationSeconds: avg != null && Number.isFinite(avg) && avg >= 0 ? Math.round(avg) : null,
  }
}

/** Range = last `days` days up to now, scoped to the workspace (RLS + param). */
export async function loadOrderAutomationMetrics(
  db: SupabaseClient,
  accountId: string,
  days: number,
  now = new Date(),
): Promise<OrderAutomationMetrics> {
  const from = new Date(now.getTime() - days * 86_400_000)
  const { data, error } = await db.rpc('order_automation_metrics', {
    p_account_id: accountId,
    p_from: from.toISOString(),
    p_to: now.toISOString(),
  })
  if (error) throw error
  return normalizeOrderMetrics(data)
}

/** "4m", "2h 5m", "1d 3h" — compact and locale-neutral. */
export function formatDuration(seconds: number | null): string {
  if (seconds == null) return '—'
  if (seconds < 60) return `${seconds}s`
  const m = Math.floor(seconds / 60)
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60)
  if (h < 24) return m % 60 ? `${h}h ${m % 60}m` : `${h}h`
  const d = Math.floor(h / 24)
  return h % 24 ? `${d}d ${h % 24}h` : `${d}d`
}
