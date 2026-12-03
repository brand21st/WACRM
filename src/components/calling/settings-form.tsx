'use client'

import { useCallback, useEffect, useId, useState } from 'react'
import { useTranslations } from 'next-intl'
import { toast } from 'sonner'
import { AlertTriangle, Info, Loader2 } from 'lucide-react'
import { useAuth } from '@/hooks/use-auth'
import { canEditSettings } from '@/lib/auth/roles'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { WEEKDAYS, defaultWeeklyHours, hhmmToInput, inputToHhmm } from '@/lib/calling/hours'
import { UpgradePlanBanner } from '@/components/settings/upgrade-plan-banner'
import { useEntitlements } from '@/hooks/use-entitlements'
import type { CallHours, CallHoursDay, CallingSettings } from '@/types'

type Payload = {
  settings: CallingSettings
  calling_status: 'enabled' | 'disabled'
  last_calling_error: string | null
  whatsapp_connected: boolean
  live_ai_ready?: boolean
}

const DAY_KEYS = ['dayMon', 'dayTue', 'dayWed', 'dayThu', 'dayFri', 'daySat', 'daySun'] as const

// 44px controls on phones (16px text so iOS Safari doesn't zoom on
// focus); compact again from the sm breakpoint.
const FIELD_CLASS = 'h-11 text-base sm:h-9 sm:text-sm'

export function CallingSettingsForm() {
  const t = useTranslations('Calling')
  const { accountRole } = useAuth()
  const canEdit = accountRole ? canEditSettings(accountRole) : false
  const { entitlements } = useEntitlements()
  const planAllowsLiveAi = entitlements?.callingEnabled !== false
  const planAllowsRecording = entitlements?.callRecordingEnabled !== false
  const [payload, setPayload] = useState<Payload | null>(null)
  const [saving, setSaving] = useState(false)
  const [enabled, setEnabled] = useState(false)
  const [icon, setIcon] = useState<'DEFAULT' | 'DISABLE_ALL'>('DEFAULT')
  const [hoursOn, setHoursOn] = useState(false)
  const [timezone, setTimezone] = useState('Asia/Kolkata')
  const [weekly, setWeekly] = useState<CallHoursDay[]>(defaultWeeklyHours())
  const [ring, setRing] = useState(45)
  const [recording, setRecording] = useState(false)
  const [transcribe, setTranscribe] = useState(false)
  const [ai, setAi] = useState(false)
  const [liveAi, setLiveAi] = useState<'off' | 'ai_first' | 'after_timeout'>('off')
  const [liveAiReady, setLiveAiReady] = useState(false)

  const apply = useCallback((data: Payload) => {
    setPayload(data)
    setEnabled(data.calling_status === 'enabled')
    setIcon(data.settings.call_icon_visibility)
    const hours = data.settings.call_hours
    setHoursOn(hours?.status === 'ENABLED')
    setTimezone(hours?.timezone_id || 'Asia/Kolkata')
    setWeekly(hours?.weekly_operating_hours?.length ? hours.weekly_operating_hours : defaultWeeklyHours())
    setRing(data.settings.ring_timeout_seconds)
    setRecording(data.settings.recording_enabled)
    setTranscribe(data.settings.transcribe_enabled)
    setAi(data.settings.ai_enabled)
    setLiveAi(data.settings.live_ai_answer ?? 'off')
    setLiveAiReady(Boolean(data.live_ai_ready))
  }, [])

  useEffect(() => {
    void (async () => {
      const res = await fetch('/api/calling/settings')
      const json = (await res.json()) as Payload
      if (res.ok) apply(json)
    })()
  }, [apply])

  async function save() {
    setSaving(true)
    try {
      const call_hours: CallHours | null = hoursOn
        ? {
            status: 'ENABLED',
            timezone_id: timezone,
            weekly_operating_hours: weekly,
          }
        : { status: 'DISABLED', timezone_id: timezone, weekly_operating_hours: weekly }

      const res = await fetch('/api/calling/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enabled,
          call_icon_visibility: icon,
          call_hours,
          ring_timeout_seconds: ring,
          recording_enabled: recording,
          transcribe_enabled: transcribe,
          ai_enabled: ai,
          live_ai_answer: liveAi,
        }),
      })
      const json = (await res.json()) as Payload & { error?: string }
      if (!res.ok) {
        toast.error(json.error || t('saveFailed'))
        return
      }
      apply(json)
      toast.success(t('saved'))
    } finally {
      setSaving(false)
    }
  }

  function setDayTime(day: (typeof WEEKDAYS)[number], key: 'open_time' | 'close_time', value: string) {
    setWeekly((prev) =>
      WEEKDAYS.map((d) => {
        const cur = prev.find((p) => p.day_of_week === d) ?? {
          day_of_week: d,
          open_time: '0900',
          close_time: '1800',
        }
        return d === day ? { ...cur, [key]: inputToHhmm(value) } : cur
      }),
    )
  }

  return (
    <div className="mx-auto max-w-3xl space-y-6 pb-4">
      <div>
        <h2 className="text-xl font-bold tracking-tight text-foreground sm:text-2xl">
          {t('settingsTitle')}
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">{t('settingsDesc')}</p>
      </div>

      {!canEdit && (
        <Alert>
          <Info className="size-4" />
          <AlertDescription>{t('readOnly')}</AlertDescription>
        </Alert>
      )}
      {payload && !payload.whatsapp_connected && (
        <Alert variant="destructive">
          <AlertTriangle className="size-4" />
          <AlertDescription>{t('whatsappDisconnected')}</AlertDescription>
        </Alert>
      )}
      {payload?.last_calling_error && (
        <Alert variant="destructive">
          <AlertTriangle className="size-4" />
          <AlertDescription className="break-words">
            {t('lastError')}: {payload.last_calling_error}
          </AlertDescription>
        </Alert>
      )}

      <Card>
        <CardHeader>
          <CardTitle>{t('enable')}</CardTitle>
          <CardDescription>{t('enableDesc')}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <ToggleRow label={t('enable')} checked={enabled} onChange={setEnabled} disabled={!canEdit} />

          <div className="space-y-2">
            <Label id="calling-icon-label">{t('iconVisibility')}</Label>
            <Select
              value={icon}
              onValueChange={(v) => {
                if (v === 'DEFAULT' || v === 'DISABLE_ALL') setIcon(v)
              }}
            >
              <SelectTrigger
                aria-labelledby="calling-icon-label"
                className="w-full data-[size=default]:h-11 sm:max-w-xs sm:data-[size=default]:h-9"
                disabled={!canEdit}
              >
                <SelectValue>
                  {icon === 'DISABLE_ALL' ? t('iconHidden') : t('iconDefault')}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="DEFAULT">{t('iconDefault')}</SelectItem>
                <SelectItem value="DISABLE_ALL">{t('iconHidden')}</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-2">
            <Label htmlFor="calling-ring-timeout">{t('ringTimeout')}</Label>
            <Input
              id="calling-ring-timeout"
              type="number"
              inputMode="numeric"
              min={15}
              max={120}
              value={ring}
              disabled={!canEdit}
              onChange={(e) => setRing(Number(e.target.value))}
              aria-describedby="calling-ring-timeout-hint"
              className={`${FIELD_CLASS} w-full sm:w-28`}
            />
            <p id="calling-ring-timeout-hint" className="text-xs leading-relaxed text-muted-foreground">
              {t('ringTimeoutHint')}
            </p>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('callHours')}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-5">
          <ToggleRow
            label={t('callHoursEnabled')}
            checked={hoursOn}
            onChange={setHoursOn}
            disabled={!canEdit}
          />

          <div className="space-y-2">
            <Label htmlFor="calling-timezone">{t('timezone')}</Label>
            <Input
              id="calling-timezone"
              value={timezone}
              disabled={!canEdit}
              onChange={(e) => setTimezone(e.target.value)}
              autoComplete="off"
              spellCheck={false}
              className={`${FIELD_CLASS} w-full sm:max-w-xs`}
            />
          </div>

          <fieldset
            className={`space-y-2 transition-opacity ${hoursOn ? '' : 'opacity-75'}`}
          >
            <legend className="sr-only">{t('callHours')}</legend>
            <div
              aria-hidden
              className="hidden grid-cols-[8rem_1fr_1fr] gap-3 px-1 text-xs font-medium text-muted-foreground sm:grid"
            >
              <span />
              <span>{t('openTime')}</span>
              <span>{t('closeTime')}</span>
            </div>
            <ul className="divide-y divide-border rounded-lg border border-border">
              {WEEKDAYS.map((day, i) => {
                const row = weekly.find((w) => w.day_of_week === day) ?? {
                  day_of_week: day,
                  open_time: '0900',
                  close_time: '1800',
                }
                const dayName = t(DAY_KEYS[i])
                return (
                  <li
                    key={day}
                    className="grid grid-cols-2 items-center gap-x-3 gap-y-2 p-3 sm:grid-cols-[8rem_1fr_1fr]"
                  >
                    <span className="col-span-2 text-sm font-medium text-foreground sm:col-span-1">
                      {dayName}
                    </span>
                    <label className="space-y-1 text-xs text-muted-foreground sm:space-y-0">
                      <span className="sm:sr-only">{t('openTime')}</span>
                      <Input
                        type="time"
                        disabled={!canEdit}
                        value={hhmmToInput(row.open_time)}
                        aria-label={`${dayName} ${t('openTime')}`}
                        onChange={(e) => setDayTime(day, 'open_time', e.target.value)}
                        className={`${FIELD_CLASS} w-full dark:[color-scheme:dark]`}
                      />
                    </label>
                    <label className="space-y-1 text-xs text-muted-foreground sm:space-y-0">
                      <span className="sm:sr-only">{t('closeTime')}</span>
                      <Input
                        type="time"
                        disabled={!canEdit}
                        value={hhmmToInput(row.close_time)}
                        aria-label={`${dayName} ${t('closeTime')}`}
                        onChange={(e) => setDayTime(day, 'close_time', e.target.value)}
                        className={`${FIELD_CLASS} w-full dark:[color-scheme:dark]`}
                      />
                    </label>
                  </li>
                )
              })}
            </ul>
          </fieldset>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('featuresTitle')}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-1">
          <UpgradePlanBanner allowed={entitlements?.callRecordingEnabled} />
          <ToggleRow
            label={t('recordingMaster')}
            checked={recording}
            onChange={setRecording}
            disabled={!canEdit || !planAllowsRecording}
          />
          <ToggleRow label={t('transcribeMaster')} checked={transcribe} onChange={setTranscribe} disabled={!canEdit} />
          <ToggleRow
            label={t('aiMaster')}
            checked={ai}
            onChange={setAi}
            disabled={!canEdit || !planAllowsLiveAi}
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle id="calling-live-ai-title">{t('liveAiTitle')}</CardTitle>
          <CardDescription>{t('liveAiSettingsDesc')}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <UpgradePlanBanner allowed={entitlements?.callingEnabled} />
          <Select
            value={liveAi}
            onValueChange={(v) => {
              if (v === 'off' || v === 'ai_first' || v === 'after_timeout') setLiveAi(v)
            }}
          >
            <SelectTrigger
              aria-labelledby="calling-live-ai-title"
              className="w-full data-[size=default]:h-11 sm:max-w-md sm:data-[size=default]:h-9"
              disabled={!canEdit || !planAllowsLiveAi}
            >
              <SelectValue>
                {liveAi === 'ai_first'
                  ? t('liveAiFirst')
                  : liveAi === 'after_timeout'
                    ? t('liveAiAfterTimeout')
                    : t('liveAiOff')}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="off">{t('liveAiOff')}</SelectItem>
              <SelectItem value="ai_first">{t('liveAiFirst')}</SelectItem>
              <SelectItem value="after_timeout">{t('liveAiAfterTimeout')}</SelectItem>
            </SelectContent>
          </Select>
          {!liveAiReady && liveAi !== 'off' && (
            <Alert variant="destructive">
              <AlertTriangle className="size-4" />
              <AlertDescription>{t('liveAiNeedsKeys')}</AlertDescription>
            </Alert>
          )}
          <p className="text-xs leading-relaxed text-muted-foreground">{t('liveAiStationHint')}</p>
        </CardContent>
      </Card>

      {canEdit && (
        <div className="sticky -bottom-4 z-10 -mx-4 border-t border-border bg-background/95 px-4 py-3 backdrop-blur supports-[backdrop-filter]:bg-background/80 sm:static sm:mx-0 sm:border-0 sm:bg-transparent sm:p-0 sm:backdrop-blur-none">
          <Button
            onClick={() => void save()}
            disabled={saving}
            className="h-11 w-full sm:h-9 sm:w-auto"
          >
            {saving && <Loader2 className="size-4 animate-spin" />}
            {saving ? t('saving') : t('save')}
          </Button>
        </div>
      )}
    </div>
  )
}

function ToggleRow({
  label,
  checked,
  onChange,
  disabled,
}: {
  label: string
  checked: boolean
  onChange: (v: boolean) => void
  disabled: boolean
}) {
  const id = useId()
  return (
    <label
      className={`-mx-2 flex min-h-11 items-center justify-between gap-4 rounded-md px-2 py-1.5 ${
        disabled ? 'cursor-not-allowed' : 'cursor-pointer hover:bg-muted/50'
      }`}
    >
      <span id={id} className="text-sm leading-snug text-foreground">
        {label}
      </span>
      <Switch
        aria-labelledby={id}
        checked={checked}
        onCheckedChange={onChange}
        disabled={disabled}
      />
    </label>
  )
}
