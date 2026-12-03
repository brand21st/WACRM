'use client'

import { useCallback, useEffect, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import {
  INDIA_POST_SERVICES,
  ORDER_AUTOMATION_TOGGLES,
  defaultOrderAutomationSettings,
  type OrderAutomationSettings,
  type OrderAutomationToggle,
} from '@/lib/orders/settings'
import { MASKED_POSTBUS_API_KEY } from '@/lib/postbus/config'
import {
  MERCHANT_TEST_RESULT_CODES,
  type MerchantTestResultCode,
  type OrderAutomationPublicConfig,
} from '@/lib/postbus/order-automation-config'

type PackageField = keyof OrderAutomationSettings['package']
const PACKAGE_FIELDS: PackageField[] = ['weight_grams', 'length_cm', 'width_cm', 'height_cm']

function numOrNull(value: string): number | null {
  const trimmed = value.trim()
  if (!trimmed) return null
  const n = Number(trimmed)
  return Number.isFinite(n) ? n : null
}

/**
 * Settings → Integrations → PostBus → Order & Shipping Automation.
 * Saves independently of the notification settings above it.
 */
export function PostBusOrderAutomationSection({
  open,
  canEdit,
  approvedTemplates,
}: {
  open: boolean
  canEdit: boolean
  approvedTemplates: Array<{ name: string; language: string }>
}) {
  const t = useTranslations('Settings.integrations.postbus.orderAutomation')
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [config, setConfig] = useState<OrderAutomationPublicConfig | null>(null)
  const [settings, setSettings] = useState<OrderAutomationSettings>(defaultOrderAutomationSettings())
  const [apiKey, setApiKey] = useState('')
  const [baseUrl, setBaseUrl] = useState('')
  const [reminders, setReminders] = useState('30, 360, 1440')
  const [advanceRupees, setAdvanceRupees] = useState('')
  const [pkg, setPkg] = useState<Record<PackageField, string>>({
    weight_grams: '',
    length_cm: '',
    width_cm: '',
    height_cm: '',
  })

  const apply = useCallback((data: OrderAutomationPublicConfig) => {
    setConfig(data)
    setSettings(data.settings)
    setApiKey(data.has_merchant_api_key ? MASKED_POSTBUS_API_KEY : '')
    setBaseUrl(data.merchant_api_base_url ?? '')
    setReminders(data.settings.reminder_minutes.join(', '))
    setAdvanceRupees(
      data.settings.partial_advance_paise != null
        ? String(data.settings.partial_advance_paise / 100)
        : '',
    )
    setPkg({
      weight_grams: data.settings.package.weight_grams?.toString() ?? '',
      length_cm: data.settings.package.length_cm?.toString() ?? '',
      width_cm: data.settings.package.width_cm?.toString() ?? '',
      height_cm: data.settings.package.height_cm?.toString() ?? '',
    })
  }, [])

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const res = await fetch('/api/postbus/order-automation', { cache: 'no-store' })
      const data = await res.json().catch(() => null)
      if (!res.ok || !data) {
        toast.error(t('loadFailed'))
        return
      }
      apply(data as OrderAutomationPublicConfig)
    } catch {
      toast.error(t('loadFailed'))
    } finally {
      setLoading(false)
    }
  }, [apply, t])

  useEffect(() => {
    if (open) void load()
  }, [open, load])

  const setToggle = (key: OrderAutomationToggle, value: boolean) =>
    setSettings((prev) => ({ ...prev, toggles: { ...prev.toggles, [key]: value } }))

  const save = async () => {
    const reminderList = reminders
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map(Number)
    if (reminderList.some((n) => !Number.isFinite(n))) {
      toast.error(t('remindersInvalid'))
      return
    }
    const advance = numOrNull(advanceRupees)
    setSaving(true)
    try {
      const res = await fetch('/api/postbus/order-automation', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          merchant_api_key: apiKey,
          merchant_api_base_url: baseUrl,
          order_automation: {
            ...settings,
            reminder_minutes: reminderList,
            partial_advance_paise: advance == null ? null : Math.round(advance * 100),
            package: Object.fromEntries(PACKAGE_FIELDS.map((f) => [f, numOrNull(pkg[f])])),
          },
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        toast.error(typeof data.error === 'string' ? data.error : t('saveFailed'))
        return
      }
      apply(data as OrderAutomationPublicConfig)
      toast.success(t('saved'))
    } catch {
      toast.error(t('saveFailed'))
    } finally {
      setSaving(false)
    }
  }

  const test = async () => {
    setTesting(true)
    try {
      const res = await fetch('/api/postbus/order-automation/test', { method: 'POST' })
      const data = (await res.json().catch(() => ({}))) as {
        code?: string
        organization_name?: string | null
        missing_scopes?: string[]
      }
      const code: MerchantTestResultCode = (MERCHANT_TEST_RESULT_CODES as readonly string[]).includes(
        data.code ?? '',
      )
        ? (data.code as MerchantTestResultCode)
        : 'connection_error'
      if (code === 'connection_successful') {
        toast.success(t(`testResults.${code}`), {
          description: data.organization_name ?? undefined,
        })
      } else {
        toast.message(t(`testResults.${code}`), {
          description: data.missing_scopes?.length ? data.missing_scopes.join(', ') : undefined,
        })
      }
      void load()
    } catch {
      toast.error(t('testResults.connection_error'))
    } finally {
      setTesting(false)
    }
  }

  const busy = loading || saving || testing
  const locked = !canEdit || busy
  const gaps = config?.fulfillment_gaps ?? []
  const lastResult = config?.merchant_api_last_test_result

  return (
    <section className="space-y-4 rounded-lg border p-3">
      <div className="space-y-1">
        <h3 className="text-sm font-medium">{t('title')}</h3>
        <p className="text-xs text-muted-foreground">{t('description')}</p>
      </div>

      <div className="space-y-2">
        {ORDER_AUTOMATION_TOGGLES.map((key) => (
          <div
            key={key}
            className="flex items-start justify-between gap-3 rounded-lg border px-3 py-2"
          >
            <div className="space-y-0.5">
              <Label htmlFor={`pb-oa-${key}`} className="text-sm">
                {t(`toggles.${key}.label`)}
              </Label>
              <p className="text-xs text-muted-foreground">{t(`toggles.${key}.hint`)}</p>
            </div>
            <Switch
              id={`pb-oa-${key}`}
              checked={settings.toggles[key]}
              onCheckedChange={(checked) => setToggle(key, checked)}
              disabled={locked}
            />
          </div>
        ))}
      </div>

      {settings.toggles.automatic_fulfillment && gaps.length > 0 ? (
        <div className="rounded-md border border-amber-500/40 bg-amber-500/10 p-2 text-xs">
          <p className="font-medium">{t('gapsTitle')}</p>
          <ul className="mt-1 list-disc pl-4">
            {gaps.map((gap) => (
              <li key={gap}>{t(`gaps.${gap}`)}</li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="space-y-3">
        <h4 className="text-sm font-medium">{t('merchantApiSection')}</h4>
        <p className="text-xs text-muted-foreground">{t('merchantApiHint')}</p>
        <div className="space-y-2">
          <Label htmlFor="pb-oa-key">{t('merchantApiKey')}</Label>
          <Input
            id="pb-oa-key"
            type="password"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder="pb_live_…"
            autoComplete="off"
            disabled={locked}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="pb-oa-url">{t('merchantApiBaseUrl')}</Label>
          <Input
            id="pb-oa-url"
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            placeholder="https://www.postbus.in/api/merchant/v1"
            autoComplete="off"
            disabled={locked}
          />
        </div>
        {lastResult ? (
          <p className="text-xs text-muted-foreground">
            {t('lastTest')} {t(`testResults.${lastResult}`)}
            {config?.missing_scopes.length
              ? ` · ${t('missingScopes')} ${config.missing_scopes.join(', ')}`
              : ''}
          </p>
        ) : null}
      </div>

      <div className="space-y-3">
        <h4 className="text-sm font-medium">{t('shippingSection')}</h4>
        <div className="grid grid-cols-2 gap-2">
          {PACKAGE_FIELDS.map((field) => (
            <div key={field} className="space-y-1">
              <Label htmlFor={`pb-oa-${field}`} className="text-xs">
                {t(`package.${field}`)}
              </Label>
              <Input
                id={`pb-oa-${field}`}
                inputMode="numeric"
                value={pkg[field]}
                onChange={(e) => setPkg((prev) => ({ ...prev, [field]: e.target.value }))}
                disabled={locked}
              />
            </div>
          ))}
        </div>
        <div className="space-y-1">
          <Label htmlFor="pb-oa-service" className="text-xs">
            {t('indiaPostService')}
          </Label>
          <select
            id="pb-oa-service"
            className="h-9 w-full rounded-md border bg-background px-2 text-sm"
            value={settings.india_post_service ?? ''}
            disabled={locked}
            onChange={(e) =>
              setSettings((prev) => ({
                ...prev,
                india_post_service:
                  (e.target.value as OrderAutomationSettings['india_post_service']) || null,
              }))
            }
          >
            <option value="">{t('servicePlaceholder')}</option>
            {INDIA_POST_SERVICES.map((service) => (
              <option key={service} value={service}>
                {t(`services.${service}`)}
              </option>
            ))}
          </select>
        </div>
        <div className="flex items-center justify-between gap-3">
          <Label htmlFor="pb-oa-pickup" className="text-sm">
            {t('pickupConfigured')}
          </Label>
          <Switch
            id="pb-oa-pickup"
            checked={settings.pickup_configured}
            onCheckedChange={(checked) =>
              setSettings((prev) => ({ ...prev, pickup_configured: checked }))
            }
            disabled={locked}
          />
        </div>
      </div>

      <div className="space-y-3">
        <h4 className="text-sm font-medium">{t('paymentsSection')}</h4>
        <div className="space-y-1">
          <Label htmlFor="pb-oa-advance" className="text-xs">
            {t('partialAdvance')}
          </Label>
          <Input
            id="pb-oa-advance"
            inputMode="decimal"
            value={advanceRupees}
            onChange={(e) => setAdvanceRupees(e.target.value)}
            placeholder="₹"
            disabled={locked}
          />
          <p className="text-xs text-muted-foreground">{t('partialAdvanceHint')}</p>
        </div>
      </div>

      <div className="space-y-3">
        <h4 className="text-sm font-medium">{t('remindersSection')}</h4>
        <div className="space-y-1">
          <Label htmlFor="pb-oa-reminders" className="text-xs">
            {t('reminderMinutes')}
          </Label>
          <Input
            id="pb-oa-reminders"
            value={reminders}
            onChange={(e) => setReminders(e.target.value)}
            disabled={locked}
          />
          <p className="text-xs text-muted-foreground">{t('reminderHint')}</p>
        </div>
        {(['confirmation_template_name', 'reminder_template_name'] as const).map((field) => (
          <div key={field} className="space-y-1">
            <Label htmlFor={`pb-oa-${field}`} className="text-xs">
              {t(`templates.${field}`)}
            </Label>
            <select
              id={`pb-oa-${field}`}
              className="h-9 w-full rounded-md border bg-background px-2 text-sm"
              value={settings[field] ?? ''}
              disabled={locked}
              onChange={(e) =>
                setSettings((prev) => ({ ...prev, [field]: e.target.value || null }))
              }
            >
              <option value="">{t('templates.none')}</option>
              {[...new Set(approvedTemplates.map((tpl) => tpl.name))].map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </div>
        ))}
        <p className="text-xs text-muted-foreground">{t('templates.hint')}</p>
        <div className="flex items-center justify-between gap-3">
          <Label htmlFor="pb-oa-book" className="text-sm">
            {t('saveToAddressBook')}
          </Label>
          <Switch
            id="pb-oa-book"
            checked={settings.save_to_address_book}
            onCheckedChange={(checked) =>
              setSettings((prev) => ({ ...prev, save_to_address_book: checked }))
            }
            disabled={locked}
          />
        </div>
      </div>

      <div className="flex justify-end gap-2">
        <Button
          type="button"
          variant="outline"
          disabled={locked || !config?.has_merchant_api_key}
          onClick={() => void test()}
        >
          {testing ? <Loader2 className="size-3.5 animate-spin" /> : null}
          {t('testMerchantApi')}
        </Button>
        <Button type="button" disabled={locked} onClick={() => void save()}>
          {saving ? <Loader2 className="size-3.5 animate-spin" /> : null}
          {t('save')}
        </Button>
      </div>
    </section>
  )
}
