/**
 * Cloud API registration (POST /{phone_number_id}/register) policy.
 *
 * Meta is deprecating the Cloud API two-step verification PIN for
 * eligible numbers, rolling out by business cohort from Sep 2026:
 *
 *   * Eligible numbers: WhatsApp Manager no longer shows the "Two-step
 *     verification" tab. /register still REQUIRES a valid 6-digit `pin`
 *     parameter ("until a separate API contract change is announced"),
 *     but Meta does not validate it, clears residual PIN state and does
 *     not create a new PIN.
 *   * Legacy numbers (tab still shown): the existing PIN is validated as
 *     before; a wrong PIN fails with 133005 and repeated guesses lock
 *     the number (133008/133009).
 *
 * Meta documents NO API field that says which case a number is in, so
 * the admin states it explicitly (`cloud_api_pin_mode`) by looking at
 * WhatsApp Manager. We never infer eligibility from a blank PIN field,
 * and never send a made-up PIN for a number declared legacy.
 *
 * Rate limit: 10 /register calls per number per 72-hour moving window;
 * exceeding it returns 133016 and blocks the number for 72 hours. The
 * flow therefore only registers on an explicit admin action, never
 * retries automatically, and counts attempts locally.
 *
 * Nothing here logs or persists a PIN.
 */

import { randomInt } from 'node:crypto'

export type CloudApiPinMode = 'unknown' | 'legacy_pin' | 'pin_deprecated'

export const PIN_MODES: readonly CloudApiPinMode[] = [
  'unknown',
  'legacy_pin',
  'pin_deprecated',
]

export const REGISTRATION_LIMIT = 10
export const REGISTRATION_WINDOW_MS = 72 * 60 * 60 * 1000
/** Stop locally one call short of Meta's limit so a stray retry elsewhere can't trip 133016. */
export const LOCAL_REGISTRATION_BUDGET = REGISTRATION_LIMIT - 1

export function isPinMode(v: unknown): v is CloudApiPinMode {
  return typeof v === 'string' && (PIN_MODES as readonly string[]).includes(v)
}

export function isSixDigitPin(v: unknown): v is string {
  return typeof v === 'string' && /^\d{6}$/.test(v)
}

/**
 * PIN parameter for a deprecated-PIN number. Meta ignores the value but
 * rejects the request without a well-formed one. Generated per call and
 * never stored, so there is nothing for anyone to "remember".
 */
export function placeholderPin(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, '0')
}

export interface ExistingRegistrationState {
  phone_number_id?: string | null
  registered_at?: string | null
  registration_attempts?: string[] | null
  registration_blocked_until?: string | null
  cloud_api_pin_mode?: string | null
}

export interface RegistrationRequest {
  phoneNumberId: string
  /** Mode the admin selected in this request (falls back to the saved mode). */
  pinMode?: CloudApiPinMode | null
  /** Legacy PIN typed by the admin, if any. */
  pin?: string | null
  /** Admin explicitly asked to re-register an already-registered number. */
  forceRegister?: boolean
  /** Admin chose to save without registering (e.g. Meta test numbers). */
  skipRegistration?: boolean
}

export type RegistrationPlan =
  | { action: 'skip'; reason: 'already_registered' | 'admin_skipped' | 'mode_unknown'; pinMode: CloudApiPinMode }
  | { action: 'register'; pinMode: 'legacy_pin' | 'pin_deprecated'; pin: string }
  | { action: 'reject'; status: number; message: string; code: string; pinMode: CloudApiPinMode }

/** Attempts still inside the 72h window. */
export function recentAttempts(
  attempts: readonly string[] | null | undefined,
  now: Date,
): string[] {
  const cutoff = now.getTime() - REGISTRATION_WINDOW_MS
  return (attempts ?? []).filter((t) => {
    const ms = Date.parse(t)
    return Number.isFinite(ms) && ms > cutoff
  })
}

/**
 * Decide whether to call /register for this save, and with what PIN.
 *
 * Registration is attempted only when it is actually needed:
 *   * the number is new / changed, or was never registered, or
 *   * the admin explicitly asked to re-register.
 * An already-registered number is left alone — re-registering a legacy
 * number with a stale PIN would fail and burn rate-limit budget.
 */
export function planRegistration(
  existing: ExistingRegistrationState | null,
  req: RegistrationRequest,
  now: Date = new Date(),
): RegistrationPlan {
  const savedMode = isPinMode(existing?.cloud_api_pin_mode)
    ? existing!.cloud_api_pin_mode as CloudApiPinMode
    : 'unknown'
  const pin = typeof req.pin === 'string' ? req.pin.trim() : ''
  // Backward compatibility: older clients send only `pin`. A typed PIN
  // is an explicit statement that the number still uses one.
  const pinMode: CloudApiPinMode =
    req.pinMode && isPinMode(req.pinMode) && req.pinMode !== 'unknown'
      ? req.pinMode
      : pin
        ? 'legacy_pin'
        : savedMode

  if (pin && !isSixDigitPin(pin)) {
    return { action: 'reject', status: 400, code: 'invalid_pin', pinMode, message: 'PIN must be exactly 6 digits.' }
  }

  const sameNumber = existing?.phone_number_id === req.phoneNumberId
  const alreadyRegistered = sameNumber && existing?.registered_at != null
  const wantsRegistration =
    !alreadyRegistered || req.forceRegister === true || (pinMode === 'legacy_pin' && pin !== '')

  if (req.skipRegistration) return { action: 'skip', reason: 'admin_skipped', pinMode }
  if (!wantsRegistration) return { action: 'skip', reason: 'already_registered', pinMode }

  if (pinMode === 'unknown') {
    // Do not guess. The UI asks the admin which case applies.
    return { action: 'skip', reason: 'mode_unknown', pinMode }
  }

  if (sameNumber) {
    const blockedUntil = existing?.registration_blocked_until
      ? Date.parse(existing.registration_blocked_until)
      : NaN
    if (Number.isFinite(blockedUntil) && blockedUntil > now.getTime()) {
      return {
        action: 'reject',
        status: 429,
        code: 'registration_rate_limited',
        pinMode,
        message: `Meta has paused registration for this number after too many attempts. Try again after ${new Date(blockedUntil).toISOString()}.`,
      }
    }
    if (recentAttempts(existing?.registration_attempts, now).length >= LOCAL_REGISTRATION_BUDGET) {
      return {
        action: 'reject',
        status: 429,
        code: 'registration_rate_limited',
        pinMode,
        message:
          'This number has been registered too many times in the last 72 hours. Meta allows 10 attempts per 72 hours; wait before trying again.',
      }
    }
  }

  if (pinMode === 'legacy_pin') {
    if (!pin) {
      return {
        action: 'reject',
        status: 400,
        code: 'pin_required',
        pinMode,
        message:
          'This number still shows the Two-step verification tab in WhatsApp Manager, so Meta needs its existing 6-digit PIN to register it.',
      }
    }
    return { action: 'register', pinMode, pin }
  }

  // pin_deprecated: Meta ignores the value but still requires one.
  return { action: 'register', pinMode, pin: pin || placeholderPin() }
}

export interface ClassifiedRegistrationError {
  code: number | null
  /** Safe to show to the admin. Never contains the PIN or token. */
  message: string
  /** Meta blocked registration for 72h (133016). */
  rateLimited: boolean
  /** Meta validated and rejected the PIN — the number is NOT pin-deprecated. */
  pinRejected: boolean
}

const PIN_ERROR_CODES = new Set([133005, 133008, 133009])

/**
 * Turn a /register failure into an actionable, secret-free message.
 * `pinMode` is the mode the attempt used.
 */
export function classifyRegistrationError(
  err: unknown,
  pinMode: CloudApiPinMode,
): ClassifiedRegistrationError {
  const code =
    err && typeof err === 'object' && typeof (err as { code?: unknown }).code === 'number'
      ? (err as { code: number }).code
      : null
  const raw = redactSecrets(err instanceof Error ? err.message : String(err ?? ''))
  const pinRejected =
    (code != null && PIN_ERROR_CODES.has(code)) ||
    (code === 131031 && /pin/i.test(raw))

  if (code === 133016) {
    return {
      code,
      rateLimited: true,
      pinRejected: false,
      message:
        'Meta blocked registration for this number for 72 hours after too many attempts (error 133016). Wait 72 hours, then try once.',
    }
  }
  if (pinRejected) {
    const lock = code === 133008 || code === 133009
    return {
      code,
      rateLimited: false,
      pinRejected: true,
      message:
        pinMode === 'pin_deprecated'
          ? 'Meta still checks a two-step verification PIN for this number, so its PIN has not been retired yet. Open WhatsApp Manager: if the Two-step verification tab is shown, choose "Tab is shown" and enter the existing PIN.'
          : lock
            ? `Meta paused PIN checks after too many attempts (error ${code}). Wait before trying again, then enter the PIN set in WhatsApp Manager → Two-step verification.`
            : `Meta rejected the PIN (error ${code ?? 'unknown'}). Enter the PIN currently set in WhatsApp Manager → Two-step verification, or reset it there.`,
    }
  }
  return {
    code,
    rateLimited: false,
    pinRejected: false,
    message: raw || 'Meta rejected the registration request.',
  }
}

/** Strip anything that looks like a Graph token or a 6-digit PIN from text we store or show. */
export function redactSecrets(text: string): string {
  return text
    .replace(/\bEAA[A-Za-z0-9]{10,}\b/g, '[redacted-token]')
    .replace(/(access_token=)[^&\s"]+/gi, '$1[redacted]')
    .replace(/("?pin"?\s*[:=]\s*"?)\d{4,8}/gi, '$1[redacted]')
}
