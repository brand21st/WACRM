'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { useLocale, useTranslations } from 'next-intl'
import {
  Mic,
  PhoneCall,
  PhoneIncoming,
  PhoneMissed,
  PhoneOff,
  PhoneOutgoing,
  PowerOff,
  type LucideIcon,
} from 'lucide-react'
import { BarChart } from '@/components/tremor/bar-chart'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { formatCallDuration } from '@/lib/calls/preview'
import { cn } from '@/lib/utils'

type AnalyticsResponse = {
  calling_status: 'enabled' | 'disabled'
  totals: {
    volume: number
    answered: number
    missed: number
    rejected: number
    failed: number
    avgDurationSeconds: number
    totalDurationSeconds: number
  }
  daily: { date: string; calls: number }[]
  byAgent: { userId: string | null; name: string; answered: number; durationSeconds: number }[]
  recent: {
    id: string
    status: string
    duration: string
    recorded: boolean
    createdAt: string
    contact: string | null
    agent: string | null
  }[]
}

const WINDOWS = [7, 30, 90] as const
const RECENT_PREVIEW = 8

/** "5 minutes ago" / "3 days ago" in the viewer's locale and time zone. */
function relativeTime(date: Date, locale: string): string {
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' })
  const diffSec = Math.round((date.getTime() - Date.now()) / 1000)
  const units: [Intl.RelativeTimeFormatUnit, number][] = [
    ['year', 31536000],
    ['month', 2592000],
    ['week', 604800],
    ['day', 86400],
    ['hour', 3600],
    ['minute', 60],
  ]
  for (const [unit, sec] of units) {
    if (Math.abs(diffSec) >= sec) return rtf.format(Math.round(diffSec / sec), unit)
  }
  return rtf.format(diffSec, 'second')
}

type Tone = 'success' | 'danger' | 'warning' | 'neutral'

const TONE_CLASS: Record<Tone, string> = {
  success: 'text-emerald-700 bg-emerald-50 dark:text-emerald-300 dark:bg-emerald-950/40',
  danger: 'text-red-700 bg-red-50 dark:text-red-300 dark:bg-red-950/40',
  warning: 'text-amber-700 bg-amber-50 dark:text-amber-300 dark:bg-amber-950/40',
  neutral: 'text-muted-foreground bg-muted',
}

const TONE_TEXT: Record<Tone, string> = {
  success: 'text-emerald-700 dark:text-emerald-300',
  danger: 'text-red-700 dark:text-red-300',
  warning: 'text-amber-700 dark:text-amber-300',
  neutral: '',
}

/** Status → label key, icon and colour. Live statuses share one label. */
const STATUS: Record<string, { key: string; icon: LucideIcon; tone: Tone }> = {
  completed: { key: 'answered', icon: PhoneIncoming, tone: 'success' },
  missed: { key: 'missed', icon: PhoneMissed, tone: 'danger' },
  rejected: { key: 'rejected', icon: PhoneOff, tone: 'warning' },
  failed: { key: 'failed', icon: PhoneOff, tone: 'danger' },
  ringing: { key: 'statusLive', icon: PhoneCall, tone: 'neutral' },
  connecting: { key: 'statusLive', icon: PhoneCall, tone: 'neutral' },
  in_progress: { key: 'statusLive', icon: PhoneCall, tone: 'neutral' },
}

export function CallingAnalyticsPage() {
  const t = useTranslations('Calling')
  const locale = useLocale()
  const [days, setDays] = useState<(typeof WINDOWS)[number]>(30)
  const [data, setData] = useState<AnalyticsResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [showAllRecent, setShowAllRecent] = useState(false)

  const load = useCallback(async (windowDays: number) => {
    setLoading(true)
    try {
      const res = await fetch(`/api/calling/analytics?days=${windowDays}`)
      const json = (await res.json()) as AnalyticsResponse
      if (res.ok) setData(json)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load(days)
  }, [days, load])

  const totals = data?.totals
  const volume = totals?.volume ?? 0
  const pct = (n: number | undefined) =>
    volume > 0 && n !== undefined ? t('pctOfCalls', { pct: Math.round((n / volume) * 100) }) : undefined

  // Short, locale-aware axis labels ("4 Nov") instead of ISO dates.
  const chartData = useMemo(
    () =>
      (data?.daily ?? []).map((d) => ({
        date: new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short' }).format(
          new Date(`${d.date}T00:00:00`),
        ),
        [t('calls')]: d.calls,
      })),
    [data?.daily, locale, t],
  )
  const chartTotal = (data?.daily ?? []).reduce((sum, d) => sum + d.calls, 0)

  const recent = data?.recent ?? []
  const visibleRecent = showAllRecent ? recent : recent.slice(0, RECENT_PREVIEW)

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2 className="text-xl font-bold tracking-tight text-foreground sm:text-2xl">
            {t('analyticsTitle')}
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">{t('analyticsDesc')}</p>
        </div>
        <Select
          value={String(days)}
          onValueChange={(v) => setDays(Number(v) as (typeof WINDOWS)[number])}
        >
          <SelectTrigger
            aria-label={t('timeRange')}
            className="w-full data-[size=default]:h-11 sm:w-36 sm:data-[size=default]:h-9"
          >
            <SelectValue>{t('windowDays', { days })}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            {WINDOWS.map((w) => (
              <SelectItem key={w} value={String(w)}>
                {t('windowDays', { days: w })}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {data?.calling_status === 'disabled' && (
        <Alert className="border-amber-300 bg-amber-50 dark:border-amber-700/50 dark:bg-amber-950/30">
          <PowerOff className="size-4 text-amber-600 dark:text-amber-400" />
          <AlertDescription className="flex flex-col gap-3 text-amber-900 sm:flex-row sm:items-center sm:justify-between dark:text-amber-100">
            <span>{t('callingDisabled')}</span>
            <Link
              href="/calling/settings"
              className="inline-flex h-11 shrink-0 items-center justify-center rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:h-8"
            >
              {t('openSettings')}
            </Link>
          </AlertDescription>
        </Alert>
      )}

      <section aria-label={t('analyticsTitle')} aria-busy={loading}>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Metric
            label={t('volume')}
            value={totals?.volume}
            loading={loading}
            icon={PhoneIncoming}
            className="col-span-2"
            emphasis
          />
          <Metric
            label={t('answered')}
            value={totals?.answered}
            hint={pct(totals?.answered)}
            loading={loading}
            icon={PhoneIncoming}
            tone="success"
          />
          <Metric
            label={t('missed')}
            value={totals?.missed}
            hint={pct(totals?.missed)}
            loading={loading}
            icon={PhoneMissed}
            tone="danger"
          />
          <Metric
            label={t('rejected')}
            value={totals?.rejected}
            hint={pct(totals?.rejected)}
            loading={loading}
            icon={PhoneOff}
            tone="warning"
          />
          <Metric
            label={t('failed')}
            value={totals?.failed}
            hint={pct(totals?.failed)}
            loading={loading}
            icon={PhoneOff}
            tone="danger"
          />
          <Metric
            label={t('avgDuration')}
            value={totals ? formatCallDuration(totals.avgDurationSeconds) : undefined}
            loading={loading}
            icon={PhoneOutgoing}
          />
          <Metric
            label={t('totalDuration')}
            value={totals ? formatCallDuration(totals.totalDurationSeconds) : undefined}
            loading={loading}
            icon={PhoneOutgoing}
          />
        </div>
      </section>

      <Card>
        <CardHeader>
          <CardTitle className="text-foreground">{t('calls')}</CardTitle>
        </CardHeader>
        <CardContent>
          {loading && !data ? (
            <Skeleton className="h-56 w-full" />
          ) : chartData.length ? (
            <figure>
              <BarChart
                data={chartData}
                index="date"
                categories={[t('calls')]}
                showLegend={false}
                allowDecimals={false}
                yAxisWidth={32}
                className="h-48 sm:h-56"
                aria-hidden
              />
              <figcaption className="sr-only">
                {t('chartSummary', { total: chartTotal, days })}
              </figcaption>
            </figure>
          ) : (
            <EmptyState text={t('noCalls')} />
          )}
        </CardContent>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-foreground">{t('byAgent')}</CardTitle>
          </CardHeader>
          <CardContent>
            {loading && !data ? (
              <ListSkeleton />
            ) : data?.byAgent?.length ? (
              <div className="-mx-2 overflow-x-auto">
                <table className="w-full min-w-[18rem] text-sm">
                  <thead>
                    <tr className="text-left text-xs text-muted-foreground">
                      <th scope="col" className="px-2 pb-2 font-medium">{t('agent')}</th>
                      <th scope="col" className="px-2 pb-2 text-right font-medium">{t('answered')}</th>
                      <th scope="col" className="px-2 pb-2 text-right font-medium">{t('duration')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.byAgent.map((row) => (
                      <tr key={row.userId ?? row.name} className="border-t border-border">
                        <th scope="row" className="max-w-[12rem] truncate px-2 py-3 text-left font-medium text-foreground">
                          {row.name}
                        </th>
                        <td className="px-2 py-3 text-right tabular-nums">{row.answered}</td>
                        <td className="px-2 py-3 text-right tabular-nums">
                          {formatCallDuration(row.durationSeconds)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <EmptyState text={t('noCalls')} />
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-foreground">{t('recent')}</CardTitle>
          </CardHeader>
          <CardContent>
            {loading && !data ? (
              <ListSkeleton />
            ) : recent.length ? (
              <>
                <ul className="divide-y divide-border">
                  {visibleRecent.map((row) => {
                    const s = STATUS[row.status]
                    const Icon = s?.icon ?? PhoneCall
                    const tone = s?.tone ?? 'neutral'
                    const created = new Date(row.createdAt)
                    return (
                      <li key={row.id} className="flex items-center gap-3 py-3">
                        <span
                          aria-hidden
                          className={cn('flex size-9 shrink-0 items-center justify-center rounded-full', TONE_CLASS[tone])}
                        >
                          <Icon className="size-4" />
                        </span>
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-medium text-foreground">
                            {row.contact || t('contact')}
                          </p>
                          <p className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
                            <span className={cn('font-medium', TONE_TEXT[tone])}>
                              {s ? t(s.key) : row.status}
                            </span>
                            <span aria-hidden>·</span>
                            <time dateTime={row.createdAt} title={new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(created)}>
                              {relativeTime(created, locale)}
                            </time>
                            {row.recorded && (
                              <>
                                <span aria-hidden>·</span>
                                <span className="inline-flex items-center gap-1">
                                  <Mic className="size-3" aria-hidden />
                                  {t('recorded')}
                                </span>
                              </>
                            )}
                          </p>
                        </div>
                        <span className="shrink-0 text-sm tabular-nums text-muted-foreground">
                          {row.duration}
                        </span>
                      </li>
                    )
                  })}
                </ul>
                {recent.length > RECENT_PREVIEW && (
                  <Button
                    variant="ghost"
                    onClick={() => setShowAllRecent((v) => !v)}
                    aria-expanded={showAllRecent}
                    className="mt-2 h-11 w-full sm:h-9"
                  >
                    {showAllRecent ? t('showLess') : t('showAll', { count: recent.length })}
                  </Button>
                )}
              </>
            ) : (
              <EmptyState text={t('noCalls')} />
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  )
}

function Metric({
  label,
  value,
  hint,
  loading,
  icon: Icon,
  tone = 'neutral',
  emphasis = false,
  className,
}: {
  label: string
  value: number | string | undefined
  hint?: string
  loading: boolean
  icon: LucideIcon
  tone?: Tone
  emphasis?: boolean
  className?: string
}) {
  return (
    <Card className={cn('gap-2 py-4', className)}>
      <CardContent className="space-y-2 px-4">
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs font-medium text-muted-foreground sm:text-sm">{label}</p>
          <span
            aria-hidden
            className={cn('flex size-7 shrink-0 items-center justify-center rounded-full', TONE_CLASS[tone])}
          >
            <Icon className="size-3.5" />
          </span>
        </div>
        {loading ? (
          <Skeleton className={cn('h-7 w-16', emphasis && 'h-9 w-20')} />
        ) : (
          <p
            className={cn(
              'font-semibold tabular-nums text-foreground',
              emphasis ? 'text-3xl' : 'text-2xl',
            )}
          >
            {value ?? 0}
          </p>
        )}
        {hint && !loading && <p className="text-xs text-muted-foreground">{hint}</p>}
      </CardContent>
    </Card>
  )
}

function ListSkeleton() {
  return (
    <div className="space-y-3">
      {[0, 1, 2].map((i) => (
        <div key={i} className="flex items-center gap-3">
          <Skeleton className="size-9 rounded-full" />
          <div className="flex-1 space-y-1.5">
            <Skeleton className="h-3.5 w-1/2" />
            <Skeleton className="h-3 w-1/3" />
          </div>
        </div>
      ))}
    </div>
  )
}

function EmptyState({ text }: { text: string }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border py-8 text-center">
      <PhoneCall className="size-5 text-muted-foreground" aria-hidden />
      <p className="text-sm text-muted-foreground">{text}</p>
    </div>
  )
}

function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden className={cn('animate-pulse rounded-md bg-muted motion-reduce:animate-none', className)} />
}
