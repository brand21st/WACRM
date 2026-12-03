import { describe, expect, it } from 'vitest'

import {
  codAmountPaise,
  orderTotalPaise,
  partialAdvancePaise,
  postbusPaymentStatus,
  rupeesFromPaise,
} from './payment'

describe('orderTotalPaise', () => {
  it('applies discount and shipping, never negative', () => {
    expect(orderTotalPaise({ subtotalPaise: 100_000, discountPaise: 10_000, shippingPaise: 5_000 })).toBe(95_000)
    expect(orderTotalPaise({ subtotalPaise: 1_000, discountPaise: 5_000 })).toBe(0)
  })
})

describe('partialAdvancePaise', () => {
  it('uses the fixed advance, capped at the total', () => {
    expect(partialAdvancePaise({ totalPaise: 50_000, fixedAdvancePaise: 10_000 })).toBe(10_000)
    expect(partialAdvancePaise({ totalPaise: 5_000, fixedAdvancePaise: 10_000 })).toBe(5_000)
  })

  it('is unavailable without a configured advance', () => {
    expect(partialAdvancePaise({ totalPaise: 50_000, fixedAdvancePaise: null })).toBeNull()
    expect(partialAdvancePaise({ totalPaise: 50_000, fixedAdvancePaise: 0 })).toBeNull()
  })
})

describe('codAmountPaise', () => {
  it('COD collects the full total', () => {
    expect(codAmountPaise({ mode: 'cod', totalPaise: 49_900, capturedPaise: 0 })).toBe(49_900)
  })

  it('prepaid collects nothing', () => {
    expect(codAmountPaise({ mode: 'prepaid', totalPaise: 49_900, capturedPaise: 49_900 })).toBe(0)
  })

  it('partial collects the remainder, never below zero', () => {
    expect(codAmountPaise({ mode: 'partial', totalPaise: 49_900, capturedPaise: 10_000 })).toBe(39_900)
    expect(codAmountPaise({ mode: 'partial', totalPaise: 49_900, capturedPaise: 60_000 })).toBe(0)
  })
})

describe('postbusPaymentStatus', () => {
  it('maps to PostBus enums from captured amounts', () => {
    expect(postbusPaymentStatus({ mode: 'cod', totalPaise: 1000, capturedPaise: 0 })).toBe('COD')
    expect(postbusPaymentStatus({ mode: 'partial', totalPaise: 1000, capturedPaise: 200 })).toBe('PARTIAL')
    expect(postbusPaymentStatus({ mode: 'partial', totalPaise: 1000, capturedPaise: 0 })).toBe('PENDING')
    expect(postbusPaymentStatus({ mode: 'prepaid', totalPaise: 1000, capturedPaise: 1000 })).toBe('PAID')
    expect(postbusPaymentStatus({ mode: 'prepaid', totalPaise: 1000, capturedPaise: 0 })).toBe('PENDING')
  })
})

describe('rupeesFromPaise', () => {
  it('converts to major units', () => {
    expect(rupeesFromPaise(49_950)).toBe(499.5)
  })
})
