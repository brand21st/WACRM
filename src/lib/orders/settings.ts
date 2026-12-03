/**
 * Settings → Integrations → PostBus → Order & Shipping Automation.
 *
 * Stored as `postbus_integrations.order_automation` (jsonb). Every
 * switch defaults OFF; anything unparseable falls back to the default,
 * so a bad row can never silently switch automation on.
 */

export const ORDER_AUTOMATION_TOGGLES = [
  'auto_order_detection',
  'ai_address_collection',
  'pin_code_validation',
  'address_confirmation',
  'auto_order_sync',
  'automatic_fulfillment',
  'tracking_notifications',
  'pending_confirmation_reminders',
] as const
export type OrderAutomationToggle = (typeof ORDER_AUTOMATION_TOGGLES)[number]

/** Toggles that call the PostBus Merchant API and need its key. */
export const TOGGLES_REQUIRING_MERCHANT_API: readonly OrderAutomationToggle[] = [
  'auto_order_sync',
  'automatic_fulfillment',
]

export const INDIA_POST_SERVICES = ['SP_INLAND_PARCEL', 'BUSINESS_PARCEL'] as const
export type IndiaPostService = (typeof INDIA_POST_SERVICES)[number]

export interface PackageDefaults {
  weight_grams: number | null
  length_cm: number | null
  width_cm: number | null
  height_cm: number | null
}

export interface OrderAutomationSettings {
  toggles: Record<OrderAutomationToggle, boolean>
  /** Minutes after the confirmation request, ascending. */
  reminder_minutes: number[]
  package: PackageDefaults
  india_post_service: IndiaPostService | null
  /** Merchant confirms pickup is set up in PostBus. */
  pickup_configured: boolean
  /** Fixed advance for partial-prepaid orders, in paise. Null = off. */
  partial_advance_paise: number | null
  /** Save customer-confirmed addresses to the contact's address book. */
  save_to_address_book: boolean
  /**
   * Approved templates used outside the 24-hour service window.
   * Body {{1}} name, {{2}} order id, {{3}} address, {{4}} PIN,
   * {{5}} mobile; buttons 0/1 = quick replies Confirm / Edit.
   */
  confirmation_template_name: string | null
  reminder_template_name: string | null
}

export const DEFAULT_REMINDER_MINUTES = [30, 360, 1440] as const

/** Bounds keep reminders inside a sane window (≥5 min, ≤7 days). */
const MIN_REMINDER_MINUTES = 5
const MAX_REMINDER_MINUTES = 7 * 24 * 60
const MAX_REMINDERS = 5

/** India Post parcel bounds (generous; PostBus validates precisely). */
const MAX_WEIGHT_GRAMS = 35_000
const MAX_DIMENSION_CM = 200
const MAX_ADVANCE_PAISE = 10_000_000 // ₹1,00,000

export function defaultOrderAutomationSettings(): OrderAutomationSettings {
  return {
    toggles: Object.fromEntries(
      ORDER_AUTOMATION_TOGGLES.map((key) => [key, false]),
    ) as Record<OrderAutomationToggle, boolean>,
    reminder_minutes: [...DEFAULT_REMINDER_MINUTES],
    package: { weight_grams: null, length_cm: null, width_cm: null, height_cm: null },
    india_post_service: null,
    pickup_configured: false,
    partial_advance_paise: null,
    save_to_address_book: true,
    confirmation_template_name: null,
    reminder_template_name: null,
  }
}

const TEMPLATE_NAME = /^[a-z0-9_]{1,512}$/

function templateName(raw: unknown): string | null {
  return typeof raw === 'string' && TEMPLATE_NAME.test(raw.trim()) ? raw.trim() : null
}

function record(raw: unknown): Record<string, unknown> | null {
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null
}

function positiveInt(raw: unknown, max: number): number | null {
  const n = typeof raw === 'string' && raw.trim() ? Number(raw) : raw
  if (typeof n !== 'number' || !Number.isFinite(n)) return null
  const rounded = Math.round(n)
  if (rounded <= 0 || rounded > max) return null
  return rounded
}

export function parseReminderMinutes(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [...DEFAULT_REMINDER_MINUTES]
  const values = raw
    .map((v) => positiveInt(v, MAX_REMINDER_MINUTES))
    .filter((v): v is number => v != null && v >= MIN_REMINDER_MINUTES)
  const unique = [...new Set(values)].sort((a, b) => a - b).slice(0, MAX_REMINDERS)
  return unique
}

/** Lenient read of a stored row — never throws. */
export function parseOrderAutomationSettings(raw: unknown): OrderAutomationSettings {
  const out = defaultOrderAutomationSettings()
  const o = record(raw)
  if (!o) return out

  const toggles = record(o.toggles)
  if (toggles) {
    for (const key of ORDER_AUTOMATION_TOGGLES) {
      if (typeof toggles[key] === 'boolean') out.toggles[key] = toggles[key]
    }
  }
  if ('reminder_minutes' in o) out.reminder_minutes = parseReminderMinutes(o.reminder_minutes)

  const pkg = record(o.package)
  if (pkg) {
    out.package = {
      weight_grams: positiveInt(pkg.weight_grams, MAX_WEIGHT_GRAMS),
      length_cm: positiveInt(pkg.length_cm, MAX_DIMENSION_CM),
      width_cm: positiveInt(pkg.width_cm, MAX_DIMENSION_CM),
      height_cm: positiveInt(pkg.height_cm, MAX_DIMENSION_CM),
    }
  }
  if (
    typeof o.india_post_service === 'string' &&
    (INDIA_POST_SERVICES as readonly string[]).includes(o.india_post_service)
  ) {
    out.india_post_service = o.india_post_service as IndiaPostService
  }
  if (typeof o.pickup_configured === 'boolean') out.pickup_configured = o.pickup_configured
  out.partial_advance_paise = positiveInt(o.partial_advance_paise, MAX_ADVANCE_PAISE)
  if (typeof o.save_to_address_book === 'boolean') {
    out.save_to_address_book = o.save_to_address_book
  }
  out.confirmation_template_name = templateName(o.confirmation_template_name)
  out.reminder_template_name = templateName(o.reminder_template_name)
  return out
}

export type SettingsValidation =
  | { ok: true; settings: OrderAutomationSettings }
  | { ok: false; error: string; field: string }

/**
 * Strict check for a PUT body. Rejects malformed values instead of
 * silently dropping them, so the merchant sees what was wrong.
 */
export function validateOrderAutomationInput(
  raw: unknown,
  ctx: { hasMerchantApiKey: boolean },
): SettingsValidation {
  const o = record(raw)
  if (!o) return { ok: false, error: 'order_automation must be an object', field: 'order_automation' }

  const toggles = record(o.toggles)
  if (o.toggles !== undefined && !toggles) {
    return { ok: false, error: 'toggles must be an object', field: 'toggles' }
  }
  if (toggles) {
    for (const [key, value] of Object.entries(toggles)) {
      if (!(ORDER_AUTOMATION_TOGGLES as readonly string[]).includes(key)) {
        return { ok: false, error: `Unknown toggle ${key}`, field: `toggles.${key}` }
      }
      if (typeof value !== 'boolean') {
        return { ok: false, error: `${key} must be true or false`, field: `toggles.${key}` }
      }
    }
  }

  if (o.reminder_minutes !== undefined) {
    if (!Array.isArray(o.reminder_minutes)) {
      return { ok: false, error: 'reminder_minutes must be a list', field: 'reminder_minutes' }
    }
    if (o.reminder_minutes.length > MAX_REMINDERS) {
      return { ok: false, error: `At most ${MAX_REMINDERS} reminders`, field: 'reminder_minutes' }
    }
    for (const v of o.reminder_minutes) {
      const n = positiveInt(v, MAX_REMINDER_MINUTES)
      if (n == null || n < MIN_REMINDER_MINUTES) {
        return {
          ok: false,
          error: `Each reminder must be between ${MIN_REMINDER_MINUTES} minutes and 7 days`,
          field: 'reminder_minutes',
        }
      }
    }
  }

  const pkg = record(o.package)
  if (o.package !== undefined && o.package !== null && !pkg) {
    return { ok: false, error: 'package must be an object', field: 'package' }
  }
  if (pkg) {
    const limits: Record<keyof PackageDefaults, number> = {
      weight_grams: MAX_WEIGHT_GRAMS,
      length_cm: MAX_DIMENSION_CM,
      width_cm: MAX_DIMENSION_CM,
      height_cm: MAX_DIMENSION_CM,
    }
    for (const [key, max] of Object.entries(limits)) {
      const v = pkg[key]
      if (v == null || v === '') continue
      if (positiveInt(v, max) == null) {
        return { ok: false, error: `${key} must be a whole number from 1 to ${max}`, field: `package.${key}` }
      }
    }
  }

  if (
    o.india_post_service != null &&
    o.india_post_service !== '' &&
    !(INDIA_POST_SERVICES as readonly string[]).includes(String(o.india_post_service))
  ) {
    return { ok: false, error: 'Unknown India Post service', field: 'india_post_service' }
  }
  if (o.pickup_configured !== undefined && typeof o.pickup_configured !== 'boolean') {
    return { ok: false, error: 'pickup_configured must be true or false', field: 'pickup_configured' }
  }
  if (o.save_to_address_book !== undefined && typeof o.save_to_address_book !== 'boolean') {
    return { ok: false, error: 'save_to_address_book must be true or false', field: 'save_to_address_book' }
  }
  if (
    o.partial_advance_paise != null &&
    o.partial_advance_paise !== '' &&
    positiveInt(o.partial_advance_paise, MAX_ADVANCE_PAISE) == null
  ) {
    return { ok: false, error: 'Partial advance must be between ₹0.01 and ₹1,00,000', field: 'partial_advance_paise' }
  }

  for (const field of ['confirmation_template_name', 'reminder_template_name'] as const) {
    const v = o[field]
    if (v != null && v !== '' && templateName(v) == null) {
      return { ok: false, error: 'Template names use lowercase letters, digits and _', field }
    }
  }

  const settings = parseOrderAutomationSettings(o)
  if (!ctx.hasMerchantApiKey) {
    const needsKey = TOGGLES_REQUIRING_MERCHANT_API.find((key) => settings.toggles[key])
    if (needsKey) {
      return {
        ok: false,
        error: 'Save a PostBus Merchant API key before enabling PostBus sync or automatic fulfillment.',
        field: `toggles.${needsKey}`,
      }
    }
  }
  return { ok: true, settings }
}

/** Reasons automatic booking is not configured, for the settings UI. */
export function automaticFulfillmentGaps(settings: OrderAutomationSettings): string[] {
  const gaps: string[] = []
  const p = settings.package
  if (!p.weight_grams) gaps.push('package_weight')
  if (!p.length_cm || !p.width_cm || !p.height_cm) gaps.push('package_dimensions')
  if (!settings.india_post_service) gaps.push('india_post_service')
  if (!settings.pickup_configured) gaps.push('pickup')
  return gaps
}
