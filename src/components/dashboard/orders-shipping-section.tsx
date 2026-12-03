"use client"

import { useCallback, useEffect, useState } from 'react'
import { useTranslations } from 'next-intl'
import { Loader2 } from 'lucide-react'

import { createClient } from '@/lib/supabase/client'
import {
  formatDuration,
  loadOrderAutomationMetrics,
  type OrderAutomationMetrics,
} from '@/lib/dashboard/order-metrics'
import { cn } from '@/lib/utils'

type RangeDays = 7 | 30 | 90
const RANGES: RangeDays[] = [7, 30, 90]

/**
 * "Orders & Shipping" — WhatsApp order automation. Hidden for workspaces
 * that have never had an automation order (or before migration 118).
 */
export function OrdersShippingSection({ accountId }: { accountId: string | null }) {
  const t = useTranslations('Dashboard.orders')
  const [range, setRange] = useState<RangeDays>(30)
  const [data, setData] = useState<OrderAutomationMetrics | null>(null)
  const [loading, setLoading] = useState(true)
  const [visible, setVisible] = useState(false)

  const load = useCallback(
    async (days: RangeDays, first: boolean) => {
      if (!accountId) return
      setLoading(true)
      try {
        const db = createClient()
        const m = await loadOrderAutomationMetrics(db, accountId, days)
        if (first) {
          // Decide visibility on the widest range so a quiet month doesn't hide it.
          const wide = days === 90 ? m : await loadOrderAutomationMetrics(db, accountId, 90)
          setVisible(wide.totalOrders > 0)
        }
        setData(m)
      } catch {
        if (first) setVisible(false)
      } finally {
        setLoading(false)
      }
    },
    [accountId],
  )

  useEffect(() => {
    void load(30, true)
  }, [load])

  if (!visible) return null

  const rate =
    data?.confirmationRate == null ? '—' : `${Math.round(data.confirmationRate * 100)}%`
  const tiles: Array<{ label: string; value: string; tone?: 'bad' | 'good' }> = data
    ? [
        { label: t('detected'), value: String(data.detected) },
        { label: t('confirmed'), value: String(data.confirmed) },
        { label: t('addressesPending'), value: String(data.addressesPending) },
        { label: t('addressesConfirmed'), value: String(data.addressesConfirmed) },
        { label: t('synced'), value: String(data.synced) },
        { label: t('fulfilledAuto'), value: String(data.fulfilledAuto) },
        { label: t('fulfilledManual'), value: String(data.fulfilledManual) },
        { label: t('bookingFailed'), value: String(data.bookingFailed), tone: data.bookingFailed ? 'bad' : undefined },
        { label: t('delivered'), value: String(data.delivered), tone: data.delivered ? 'good' : undefined },
        { label: t('ndr'), value: String(data.ndr), tone: data.ndr ? 'bad' : undefined },
        { label: t('rto'), value: String(data.rto), tone: data.rto ? 'bad' : undefined },
        { label: t('conversion'), value: rate },
        { label: t('avgConfirmation'), value: formatDuration(data.avgConfirmationSeconds) },
      ]
    : []

  return (
    <section className="rounded-xl border border-border bg-card p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold text-foreground">{t('title')}</h2>
          <p className="text-xs text-muted-foreground">{t('description')}</p>
        </div>
        <div className="flex items-center gap-1 rounded-lg bg-muted p-0.5">
          {loading ? <Loader2 className="mx-1 h-3.5 w-3.5 animate-spin text-muted-foreground" /> : null}
          {RANGES.map((r) => (
            <button
              key={r}
              type="button"
              onClick={() => {
                setRange(r)
                void load(r, false)
              }}
              className={cn(
                'rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
                range === r ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {t('range', { days: r })}
            </button>
          ))}
        </div>
      </div>
      <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5 xl:grid-cols-7">
        {tiles.map((tile) => (
          <div key={tile.label} className="rounded-lg bg-muted px-3 py-2.5">
            <p className="text-[11px] text-muted-foreground">{tile.label}</p>
            <p
              className={cn(
                'mt-1 text-xl font-bold tabular-nums',
                tile.tone === 'bad' ? 'text-red-400' : tile.tone === 'good' ? 'text-primary' : 'text-foreground',
              )}
            >
              {tile.value}
            </p>
          </div>
        ))}
      </div>
    </section>
  )
}
