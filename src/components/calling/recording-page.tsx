'use client'

import { useCallback, useEffect, useId, useState } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import { toast } from 'sonner'
import { Download, Info, Loader2, Mic, Play, Square, Trash2, Volume2 } from 'lucide-react'
import { useAuth } from '@/hooks/use-auth'
import { useEntitlements } from '@/hooks/use-entitlements'
import { canEditSettings } from '@/lib/auth/roles'
import { UpgradePlanBanner } from '@/components/settings/upgrade-plan-banner'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  DEFAULT_RECORDING_PURPOSE,
  RECORDING_ANNOUNCEMENT_LANGUAGES,
  parseRecordingAnnouncementLanguage,
  spokenRecordingNotice,
} from '@/lib/calling/settings'

type CallRow = {
  id: string
  from_phone: string | null
  recorded_at: string | null
  recording_key: string | null
  contacts?: { name?: string | null; phone?: string | null } | null
  contact?: { name?: string | null; phone?: string | null } | null
}

const LANG_LABEL_KEYS: Record<string, string> = {
  en: 'langEn',
  en_US: 'langEnUs',
  en_AU: 'langEnAu',
  en_CA: 'langEnCa',
  en_GB: 'langEnGb',
  en_IN: 'langEnIn',
  en_NZ: 'langEnNz',
  nl: 'langNl',
  fr: 'langFr',
  de: 'langDe',
  hi: 'langHi',
  it: 'langIt',
  kn: 'langKn',
  pt: 'langPt',
  es: 'langEs',
  es_ES: 'langEsEs',
  te: 'langTe',
  vi: 'langVi',
}

const PURPOSE_MAX = 250
const RETENTION_MIN = 1
const RETENTION_MAX = 365

// 44px controls on phones (16px text so iOS Safari doesn't zoom on
// focus); compact again from the sm breakpoint.
const FIELD_CLASS = 'h-11 text-base sm:h-9 sm:text-sm'
const ROW_BUTTON_CLASS = 'h-11 sm:h-8'

function clampRetention(n: number) {
  if (!Number.isFinite(n)) return 30
  return Math.min(RETENTION_MAX, Math.max(RETENTION_MIN, Math.round(n)))
}

export function CallingRecordingPage() {
  const t = useTranslations('Calling')
  const locale = useLocale()
  const { accountRole } = useAuth()
  const canEdit = accountRole ? canEditSettings(accountRole) : false
  const { entitlements } = useEntitlements()
  const planAllowsRecording = entitlements?.callRecordingEnabled !== false
  const [enabled, setEnabled] = useState(false)
  const [purpose, setPurpose] = useState(DEFAULT_RECORDING_PURPOSE)
  const [language, setLanguage] = useState('en_US')
  const [retention, setRetention] = useState(30)
  const [rows, setRows] = useState<CallRow[]>([])
  const [loaded, setLoaded] = useState(false)
  const [saving, setSaving] = useState(false)
  const [playing, setPlaying] = useState<string | null>(null)
  const [audioUrl, setAudioUrl] = useState<string | null>(null)
  const [busy, setBusy] = useState<{ id: string; action: 'play' | 'download' } | null>(null)
  const [pendingDelete, setPendingDelete] = useState<CallRow | null>(null)
  const [deleting, setDeleting] = useState(false)

  const load = useCallback(async () => {
    try {
      const [settingsRes, callsRes] = await Promise.all([
        fetch('/api/calling/settings'),
        fetch('/api/calling/calls?kind=recording'),
      ])
      const settingsJson = await settingsRes.json()
      const callsJson = await callsRes.json()
      if (settingsRes.ok) {
        setEnabled(Boolean(settingsJson.settings?.recording_enabled))
        setPurpose(
          typeof settingsJson.settings?.recording_purpose === 'string' &&
            settingsJson.settings.recording_purpose.trim()
            ? settingsJson.settings.recording_purpose
            : DEFAULT_RECORDING_PURPOSE,
        )
        setLanguage(
          parseRecordingAnnouncementLanguage(
            settingsJson.settings?.recording_announcement_language,
          ),
        )
        setRetention(Number(settingsJson.settings?.retention_days ?? 30))
      }
      if (callsRes.ok) setRows(callsJson.calls ?? [])
    } finally {
      setLoaded(true)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  async function savePolicy() {
    const days = clampRetention(retention)
    setRetention(days)
    setSaving(true)
    try {
      const res = await fetch('/api/calling/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          recording_enabled: enabled,
          recording_purpose: purpose,
          recording_announcement_language: language,
          retention_days: days,
        }),
      })
      if (!res.ok) {
        toast.error(t('saveFailed'))
        return
      }
      toast.success(t('saved'))
    } catch {
      toast.error(t('saveFailed'))
    } finally {
      setSaving(false)
    }
  }

  async function signedUrl(id: string): Promise<string | null> {
    try {
      const res = await fetch(`/api/calling/recordings/${id}`)
      const json = await res.json()
      if (!res.ok || typeof json.url !== 'string') return null
      return json.url
    } catch {
      return null
    }
  }

  function stop() {
    setPlaying(null)
    setAudioUrl(null)
  }

  async function togglePlay(id: string) {
    if (playing === id) {
      stop()
      return
    }
    setBusy({ id, action: 'play' })
    const url = await signedUrl(id)
    setBusy(null)
    if (!url) {
      toast.error(t('recordingLoadFailed'))
      return
    }
    setPlaying(id)
    setAudioUrl(url)
  }

  async function download(id: string) {
    setBusy({ id, action: 'download' })
    const url = await signedUrl(id)
    setBusy(null)
    if (!url) {
      toast.error(t('recordingLoadFailed'))
      return
    }
    const a = document.createElement('a')
    a.href = url
    a.download = `${id}.ogg`
    a.rel = 'noopener'
    a.target = '_blank'
    a.click()
  }

  async function confirmDelete() {
    if (!pendingDelete) return
    const id = pendingDelete.id
    setDeleting(true)
    try {
      const res = await fetch(`/api/calling/recordings/${id}`, { method: 'DELETE' })
      if (!res.ok) {
        toast.error(t('deleteFailed'))
        return
      }
      if (playing === id) stop()
      setRows((prev) => prev.filter((r) => r.id !== id))
      setPendingDelete(null)
      toast.success(t('deleted'))
      void load()
    } catch {
      toast.error(t('deleteFailed'))
    } finally {
      setDeleting(false)
    }
  }

  const notice = spokenRecordingNotice(purpose || DEFAULT_RECORDING_PURPOSE)
  const dateFormat = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' })

  function displayName(row: CallRow) {
    return (
      row.contact?.name ||
      row.contacts?.name ||
      row.contact?.phone ||
      row.contacts?.phone ||
      row.from_phone ||
      t('contact')
    )
  }

  function secondaryPhone(row: CallRow, name: string) {
    const phone = row.contact?.phone || row.contacts?.phone || row.from_phone
    return phone && phone !== name ? phone : null
  }

  function formatDate(value: string | null) {
    if (!value) return null
    const d = new Date(value)
    return Number.isNaN(d.getTime()) ? null : dateFormat.format(d)
  }

  const pendingName = pendingDelete ? displayName(pendingDelete) : ''
  const pendingDate = pendingDelete ? (formatDate(pendingDelete.recorded_at) ?? '—') : ''

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div>
        <h2 className="text-xl font-bold tracking-tight text-foreground sm:text-2xl">
          {t('recordingTitle')}
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">{t('recordingDesc')}</p>
      </div>

      <UpgradePlanBanner allowed={entitlements?.callRecordingEnabled} />

      {!canEdit && (
        <Alert>
          <Info className="size-4" />
          <AlertDescription>{t('readOnly')}</AlertDescription>
        </Alert>
      )}

      <Card>
        <CardHeader>
          <CardTitle>{t('recordingPolicyTitle')}</CardTitle>
          <CardDescription>{t('announceHint')}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <ToggleRow
            label={t('recordingEnable')}
            checked={enabled}
            onChange={setEnabled}
            disabled={!canEdit || !planAllowsRecording}
          />

          <div className="space-y-2">
            <Label htmlFor="recording-purpose">{t('purposeLabel')}</Label>
            <Textarea
              id="recording-purpose"
              value={purpose}
              maxLength={PURPOSE_MAX}
              disabled={!canEdit}
              onChange={(e) => setPurpose(e.target.value)}
              aria-describedby="recording-purpose-hint"
              className="min-h-20 text-base sm:text-sm"
            />
            <div className="flex items-start justify-between gap-3 text-xs text-muted-foreground">
              <p id="recording-purpose-hint" className="leading-relaxed">
                {t('purposeHint')}
              </p>
              <span
                className={`shrink-0 tabular-nums ${
                  purpose.length >= PURPOSE_MAX ? 'font-medium text-amber-700 dark:text-amber-400' : ''
                }`}
              >
                {t('charCount', { count: purpose.length, max: PURPOSE_MAX })}
              </span>
            </div>
          </div>

          <div className="space-y-2">
            <Label id="recording-language-label">{t('languageLabel')}</Label>
            <Select
              value={language}
              onValueChange={(v) => {
                if (typeof v === 'string') setLanguage(parseRecordingAnnouncementLanguage(v))
              }}
            >
              <SelectTrigger
                aria-labelledby="recording-language-label"
                className="w-full data-[size=default]:h-11 sm:max-w-xs sm:data-[size=default]:h-9"
                disabled={!canEdit}
              >
                <SelectValue>{t(LANG_LABEL_KEYS[language] ?? 'langEnUs')}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {RECORDING_ANNOUNCEMENT_LANGUAGES.map((code) => (
                  <SelectItem key={code} value={code}>
                    {t(LANG_LABEL_KEYS[code] ?? 'langEnUs')}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="flex gap-3 rounded-lg border border-border bg-muted/40 p-3 text-sm">
            <Volume2 aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <p className="leading-relaxed text-foreground/80" aria-live="polite">
              {t('announcePreview', { notice })}
            </p>
          </div>

          <div className="space-y-2">
            <Label htmlFor="recording-retention">{t('retention')}</Label>
            <Input
              id="recording-retention"
              type="number"
              inputMode="numeric"
              min={RETENTION_MIN}
              max={RETENTION_MAX}
              value={retention}
              disabled={!canEdit}
              onChange={(e) => setRetention(Number(e.target.value))}
              onBlur={() => setRetention((r) => clampRetention(r))}
              aria-describedby="recording-retention-hint"
              className={`${FIELD_CLASS} w-full sm:w-28`}
            />
            <p id="recording-retention-hint" className="text-xs leading-relaxed text-muted-foreground">
              {t('retentionHint')}
            </p>
          </div>

          {canEdit && (
            <div className="border-t border-border pt-4">
              <Button
                onClick={() => void savePolicy()}
                disabled={saving}
                className="h-11 w-full sm:h-9 sm:w-auto"
              >
                {saving && <Loader2 className="size-4 animate-spin motion-reduce:animate-none" />}
                {saving ? t('saving') : t('save')}
              </Button>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex flex-wrap items-center gap-2">
            {t('library')}
            {loaded && rows.length > 0 && (
              <Badge variant="secondary" className="font-normal tabular-nums">
                {t('recordingCount', { count: rows.length })}
              </Badge>
            )}
          </CardTitle>
        </CardHeader>
        <CardContent>
          {!loaded ? (
            <ul aria-busy="true" className="divide-y divide-border">
              {[0, 1, 2].map((i) => (
                <li key={i} className="flex items-center gap-3 py-3">
                  <div className="size-9 shrink-0 animate-pulse rounded-full bg-muted motion-reduce:animate-none" />
                  <div className="flex-1 space-y-2">
                    <div className="h-3.5 w-1/3 animate-pulse rounded bg-muted motion-reduce:animate-none" />
                    <div className="h-3 w-1/4 animate-pulse rounded bg-muted motion-reduce:animate-none" />
                  </div>
                </li>
              ))}
            </ul>
          ) : rows.length === 0 ? (
            <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed border-border px-4 py-10 text-center">
              <span className="flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
                <Mic aria-hidden className="size-5" />
              </span>
              <p className="max-w-xs text-sm text-muted-foreground">{t('noRecordings')}</p>
            </div>
          ) : (
            <ul className="divide-y divide-border">
              {rows.map((row) => {
                const name = displayName(row)
                const phone = secondaryPhone(row, name)
                const date = formatDate(row.recorded_at)
                const isPlaying = playing === row.id
                const loadingPlay = busy?.id === row.id && busy.action === 'play'
                const loadingDownload = busy?.id === row.id && busy.action === 'download'
                return (
                  <li key={row.id} className="py-3 first:pt-0 last:pb-0">
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                      <div className="flex min-w-0 items-center gap-3">
                        <span
                          aria-hidden
                          className={`flex size-9 shrink-0 items-center justify-center rounded-full ${
                            isPlaying
                              ? 'bg-primary text-primary-foreground'
                              : 'bg-primary/10 text-primary'
                          }`}
                        >
                          <Mic className="size-4" />
                        </span>
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium text-foreground">{name}</p>
                          <p className="truncate text-xs text-muted-foreground">
                            {date && row.recorded_at ? (
                              <time dateTime={row.recorded_at}>{date}</time>
                            ) : (
                              '—'
                            )}
                            {phone && <span> · {phone}</span>}
                          </p>
                        </div>
                      </div>
                      <div
                        className={`grid gap-2 sm:flex sm:shrink-0 ${
                          canEdit ? 'grid-cols-[1fr_1fr_auto]' : 'grid-cols-2'
                        }`}
                      >
                        <Button
                          size="sm"
                          variant={isPlaying ? 'secondary' : 'outline'}
                          onClick={() => void togglePlay(row.id)}
                          disabled={loadingPlay}
                          aria-pressed={isPlaying}
                          aria-label={
                            isPlaying
                              ? t('stopRecording', { name })
                              : t('playRecording', { name })
                          }
                          className={ROW_BUTTON_CLASS}
                        >
                          {loadingPlay ? (
                            <Loader2 className="animate-spin motion-reduce:animate-none" />
                          ) : isPlaying ? (
                            <Square />
                          ) : (
                            <Play />
                          )}
                          {isPlaying ? t('stopPlayback') : t('play')}
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => void download(row.id)}
                          disabled={loadingDownload}
                          aria-label={t('downloadRecording', { name })}
                          className={ROW_BUTTON_CLASS}
                        >
                          {loadingDownload ? (
                            <Loader2 className="animate-spin motion-reduce:animate-none" />
                          ) : (
                            <Download />
                          )}
                          {t('download')}
                        </Button>
                        {canEdit && (
                          <Button
                            size="icon-sm"
                            variant="destructive"
                            onClick={() => setPendingDelete(row)}
                            aria-label={t('deleteRecording', { name })}
                            title={t('delete')}
                            className="size-11 sm:size-8"
                          >
                            <Trash2 />
                          </Button>
                        )}
                      </div>
                    </div>
                    {isPlaying && audioUrl && (
                      <audio
                        src={audioUrl}
                        controls
                        autoPlay
                        onEnded={stop}
                        aria-label={t('playRecording', { name })}
                        className="mt-3 h-11 w-full"
                      />
                    )}
                  </li>
                )
              })}
            </ul>
          )}
        </CardContent>
      </Card>

      <Dialog
        open={pendingDelete !== null}
        onOpenChange={(open) => {
          if (!open && !deleting) setPendingDelete(null)
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t('deleteConfirmTitle')}</DialogTitle>
            <DialogDescription>
              {t('deleteConfirmDesc', { name: pendingName, date: pendingDate })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose
              render={<Button variant="outline" className="h-11 sm:h-9" disabled={deleting} />}
            >
              {t('cancel')}
            </DialogClose>
            <Button
              variant="destructive"
              onClick={() => void confirmDelete()}
              disabled={deleting}
              className="h-11 sm:h-9"
            >
              {deleting ? (
                <Loader2 className="animate-spin motion-reduce:animate-none" />
              ) : (
                <Trash2 />
              )}
              {t('delete')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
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
  disabled?: boolean
}) {
  const id = useId()
  return (
    <label
      className={`-mx-2 flex min-h-11 items-center justify-between gap-4 rounded-md px-2 py-1.5 ${
        disabled ? 'cursor-not-allowed' : 'cursor-pointer hover:bg-muted/50'
      }`}
    >
      <span id={id} className="text-sm font-medium leading-snug text-foreground">
        {label}
      </span>
      <Switch aria-labelledby={id} checked={checked} onCheckedChange={onChange} disabled={disabled} />
    </label>
  )
}
