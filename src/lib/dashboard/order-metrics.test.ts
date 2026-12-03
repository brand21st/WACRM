import { describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'

import { formatDuration, loadOrderAutomationMetrics, normalizeOrderMetrics } from './order-metrics'

describe('order metrics', () => {
  it('normalizes the RPC payload and derives the conversion rate', () => {
    const m = normalizeOrderMetrics({
      total_orders: '12',
      detected: 9,
      confirmed: 7,
      confirmations_sent: 8,
      confirmations_confirmed: 6,
      avg_confirmation_seconds: '754.4',
      ndr: -1,
    })
    expect(m).toMatchObject({ totalOrders: 12, detected: 9, confirmed: 7, ndr: 0, confirmationRate: 0.75, avgConfirmationSeconds: 754 })
  })

  it('has no rate or average without sends', () => {
    expect(normalizeOrderMetrics(null)).toMatchObject({ totalOrders: 0, confirmationRate: null, avgConfirmationSeconds: null })
  })

  it('calls the RPC with the workspace and range', async () => {
    const rpc = vi.fn(async () => ({ data: { total_orders: 1 }, error: null }))
    const now = new Date('2026-12-03T00:00:00Z')
    await loadOrderAutomationMetrics({ rpc } as unknown as SupabaseClient, 'acct-1', 7, now)
    expect(rpc).toHaveBeenCalledWith('order_automation_metrics', {
      p_account_id: 'acct-1',
      p_from: '2026-11-26T00:00:00.000Z',
      p_to: '2026-12-03T00:00:00.000Z',
    })
  })

  it.each([
    [null, '—'],
    [42, '42s'],
    [300, '5m'],
    [3900, '1h 5m'],
    [93_600, '1d 2h'],
  ])('formatDuration(%s) = %s', (s, want) => {
    expect(formatDuration(s)).toBe(want)
  })
})
