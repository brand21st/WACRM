import { describe, expect, it } from 'vitest'

import {
  automaticFulfillmentGaps,
  defaultOrderAutomationSettings,
  parseOrderAutomationSettings,
  parseReminderMinutes,
  validateOrderAutomationInput,
} from './settings'

describe('parseOrderAutomationSettings', () => {
  it('defaults every switch OFF', () => {
    const s = parseOrderAutomationSettings(null)
    expect(Object.values(s.toggles).every((v) => v === false)).toBe(true)
    expect(s.reminder_minutes).toEqual([30, 360, 1440])
    expect(s.save_to_address_book).toBe(true)
  })

  it('never switches on from non-boolean junk', () => {
    const s = parseOrderAutomationSettings({ toggles: { automatic_fulfillment: 'yes', auto_order_sync: 1 } })
    expect(s.toggles.automatic_fulfillment).toBe(false)
    expect(s.toggles.auto_order_sync).toBe(false)
  })

  it('reads stored values', () => {
    const s = parseOrderAutomationSettings({
      toggles: { auto_order_detection: true },
      package: { weight_grams: 500, length_cm: 20, width_cm: 15, height_cm: 5 },
      india_post_service: 'SP_INLAND_PARCEL',
      pickup_configured: true,
      partial_advance_paise: 10_000,
    })
    expect(s.toggles.auto_order_detection).toBe(true)
    expect(s.package.weight_grams).toBe(500)
    expect(s.india_post_service).toBe('SP_INLAND_PARCEL')
    expect(s.partial_advance_paise).toBe(10_000)
    expect(automaticFulfillmentGaps(s)).toEqual([])
  })
})

describe('parseReminderMinutes', () => {
  it('sorts, dedupes and drops out-of-range values', () => {
    expect(parseReminderMinutes([1440, 30, 30, 1, 99999, 360])).toEqual([30, 360, 1440])
  })

  it('allows reminders to be turned into an empty list', () => {
    expect(parseReminderMinutes([])).toEqual([])
  })
})

describe('validateOrderAutomationInput', () => {
  const withKey = { hasMerchantApiKey: true }

  it('accepts a full valid payload', () => {
    const res = validateOrderAutomationInput(
      { ...defaultOrderAutomationSettings(), toggles: { auto_order_sync: true } },
      withKey,
    )
    expect(res.ok).toBe(true)
  })

  it('rejects unknown toggles and non-booleans', () => {
    expect(validateOrderAutomationInput({ toggles: { book_everything: true } }, withKey).ok).toBe(false)
    expect(validateOrderAutomationInput({ toggles: { auto_order_sync: 'on' } }, withKey).ok).toBe(false)
  })

  it('requires the Merchant API key for sync and fulfillment', () => {
    const res = validateOrderAutomationInput(
      { toggles: { automatic_fulfillment: true } },
      { hasMerchantApiKey: false },
    )
    expect(res).toMatchObject({ ok: false, field: 'toggles.automatic_fulfillment' })
    expect(
      validateOrderAutomationInput({ toggles: { auto_order_detection: true } }, { hasMerchantApiKey: false }).ok,
    ).toBe(true)
  })

  it('rejects out-of-range package values and reminders', () => {
    expect(validateOrderAutomationInput({ package: { weight_grams: 0 } }, withKey).ok).toBe(false)
    expect(validateOrderAutomationInput({ package: { length_cm: 500 } }, withKey).ok).toBe(false)
    expect(validateOrderAutomationInput({ reminder_minutes: [1] }, withKey).ok).toBe(false)
    expect(validateOrderAutomationInput({ reminder_minutes: [30, 60, 90, 120, 150, 180] }, withKey).ok).toBe(false)
  })

  it('rejects an unknown India Post service and bad advance', () => {
    expect(validateOrderAutomationInput({ india_post_service: 'DRONE' }, withKey).ok).toBe(false)
    expect(validateOrderAutomationInput({ partial_advance_paise: -5 }, withKey).ok).toBe(false)
  })
})

describe('automaticFulfillmentGaps', () => {
  it('lists every missing prerequisite', () => {
    expect(automaticFulfillmentGaps(defaultOrderAutomationSettings())).toEqual([
      'package_weight',
      'package_dimensions',
      'india_post_service',
      'pickup',
    ])
  })
})
