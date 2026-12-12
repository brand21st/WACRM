import { describe, expect, it } from 'vitest'

import { MetaApiError } from './meta-api'
import {
  classifyRegistrationError,
  LOCAL_REGISTRATION_BUDGET,
  placeholderPin,
  planRegistration,
  redactSecrets,
} from './registration-flow'

const NOW = new Date('2026-12-12T10:00:00Z')
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3600_000).toISOString()

describe('planRegistration — legacy PIN numbers (Two-step verification tab shown)', () => {
  it('registers a new number with the PIN the admin typed, verbatim', () => {
    const plan = planRegistration(null, { phoneNumberId: 'P1', pinMode: 'legacy_pin', pin: '482913' }, NOW)
    expect(plan).toEqual({ action: 'register', pinMode: 'legacy_pin', pin: '482913' })
  })

  it('refuses to register a legacy number without its PIN — never invents one', () => {
    const plan = planRegistration(null, { phoneNumberId: 'P1', pinMode: 'legacy_pin', pin: '' }, NOW)
    expect(plan.action).toBe('reject')
    if (plan.action === 'reject') {
      expect(plan.code).toBe('pin_required')
      expect(plan.status).toBe(400)
    }
  })

  it('treats a PIN from an older client (no pin_mode) as legacy', () => {
    const plan = planRegistration(null, { phoneNumberId: 'P1', pin: '111222' }, NOW)
    expect(plan).toMatchObject({ action: 'register', pinMode: 'legacy_pin', pin: '111222' })
  })

  it('rejects malformed PINs', () => {
    const plan = planRegistration(null, { phoneNumberId: 'P1', pinMode: 'legacy_pin', pin: '12ab' }, NOW)
    expect(plan).toMatchObject({ action: 'reject', code: 'invalid_pin' })
  })
})

describe('planRegistration — deprecated-PIN numbers (tab not shown)', () => {
  it('registers with a well-formed 6-digit pin parameter the admin never has to know', () => {
    const plan = planRegistration(null, { phoneNumberId: 'P1', pinMode: 'pin_deprecated' }, NOW)
    expect(plan.action).toBe('register')
    if (plan.action === 'register') {
      expect(plan.pinMode).toBe('pin_deprecated')
      expect(plan.pin).toMatch(/^\d{6}$/)
    }
  })

  it('generates a fresh value per attempt (nothing stored or reused)', () => {
    const pins = new Set(Array.from({ length: 50 }, () => placeholderPin()))
    for (const p of pins) expect(p).toMatch(/^\d{6}$/)
    expect(pins.size).toBeGreaterThan(40)
  })
})

describe('planRegistration — when not to register', () => {
  it('does not infer eligibility from a blank PIN: unknown mode skips', () => {
    const plan = planRegistration(null, { phoneNumberId: 'P1', pin: '' }, NOW)
    expect(plan).toEqual({ action: 'skip', reason: 'mode_unknown', pinMode: 'unknown' })
  })

  it('leaves an already-registered number alone', () => {
    const existing = { phone_number_id: 'P1', registered_at: hoursAgo(100), cloud_api_pin_mode: 'pin_deprecated' }
    const plan = planRegistration(existing, { phoneNumberId: 'P1', pinMode: 'pin_deprecated' }, NOW)
    expect(plan).toMatchObject({ action: 'skip', reason: 'already_registered' })
  })

  it('re-registers an already-registered number only when explicitly asked', () => {
    const existing = { phone_number_id: 'P1', registered_at: hoursAgo(100), cloud_api_pin_mode: 'pin_deprecated' }
    const plan = planRegistration(existing, { phoneNumberId: 'P1', forceRegister: true }, NOW)
    expect(plan).toMatchObject({ action: 'register', pinMode: 'pin_deprecated' })
  })

  it('a changed number needs registration again', () => {
    const existing = { phone_number_id: 'P1', registered_at: hoursAgo(100), cloud_api_pin_mode: 'legacy_pin' }
    const plan = planRegistration(existing, { phoneNumberId: 'P2', pinMode: 'pin_deprecated' }, NOW)
    expect(plan.action).toBe('register')
  })

  it('honours an explicit skip (Meta test numbers)', () => {
    const plan = planRegistration(null, { phoneNumberId: 'P1', pinMode: 'pin_deprecated', skipRegistration: true }, NOW)
    expect(plan).toMatchObject({ action: 'skip', reason: 'admin_skipped' })
  })
})

describe('planRegistration — Meta rate limit (10 per number per 72h)', () => {
  it('stops locally before Meta would block the number', () => {
    const attempts = Array.from({ length: LOCAL_REGISTRATION_BUDGET }, (_, i) => hoursAgo(i + 1))
    const plan = planRegistration(
      { phone_number_id: 'P1', registration_attempts: attempts, cloud_api_pin_mode: 'pin_deprecated' },
      { phoneNumberId: 'P1', pinMode: 'pin_deprecated' },
      NOW,
    )
    expect(plan).toMatchObject({ action: 'reject', status: 429, code: 'registration_rate_limited' })
  })

  it('attempts older than 72h no longer count', () => {
    const attempts = Array.from({ length: 20 }, (_, i) => hoursAgo(73 + i))
    const plan = planRegistration(
      { phone_number_id: 'P1', registration_attempts: attempts },
      { phoneNumberId: 'P1', pinMode: 'pin_deprecated' },
      NOW,
    )
    expect(plan.action).toBe('register')
  })

  it('respects a Meta 133016 block until it expires', () => {
    const blocked = { phone_number_id: 'P1', registration_blocked_until: new Date(NOW.getTime() + 3600_000).toISOString() }
    expect(planRegistration(blocked, { phoneNumberId: 'P1', pinMode: 'legacy_pin', pin: '123456' }, NOW)).toMatchObject({
      action: 'reject',
      status: 429,
    })
  })
})

describe('classifyRegistrationError', () => {
  it('133016 → rate limited, no retry', () => {
    const c = classifyRegistrationError(new MetaApiError('Rate limit hit', { code: 133016 }), 'legacy_pin')
    expect(c).toMatchObject({ code: 133016, rateLimited: true, pinRejected: false })
  })

  it('wrong PIN on a number declared deprecated tells the admin it is NOT deprecated yet', () => {
    const c = classifyRegistrationError(new MetaApiError('Two-step verification PIN incorrect.', { code: 133005 }), 'pin_deprecated')
    expect(c.pinRejected).toBe(true)
    expect(c.message).toMatch(/not been retired/)
    expect(c.message).toMatch(/Tab is shown/)
  })

  it('wrong PIN on a legacy number points at WhatsApp Manager', () => {
    const c = classifyRegistrationError(new MetaApiError('Two-step verification PIN incorrect.', { code: 133005 }), 'legacy_pin')
    expect(c.pinRejected).toBe(true)
    expect(c.message).toMatch(/Two-step verification/)
  })

  it('never echoes tokens or PINs back', () => {
    const c = classifyRegistrationError(
      new Error('bad request access_token=EAAB1234567890abcdef pin: 482913'),
      'legacy_pin',
    )
    expect(c.message).not.toContain('EAAB1234567890abcdef')
    expect(c.message).not.toContain('482913')
  })
})

describe('redactSecrets', () => {
  it('strips Graph tokens and pin values', () => {
    expect(redactSecrets('token EAAGm0PX4ZCpsBAKZB0ZDZD and {"pin":"123456"}')).toBe(
      'token [redacted-token] and {"pin":"[redacted]"}',
    )
  })
})
