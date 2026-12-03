import type { PaymentMode } from './state'

/**
 * Payment maths for automation orders, in integer paise.
 *
 * Amounts paid come ONLY from the trusted payment system (captured
 * Razorpay payments) — never from customer messages or screenshots.
 * These helpers just do arithmetic on numbers the caller has already
 * verified.
 */

function paise(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.max(0, Math.round(value))
}

/** Grand total after discount, never negative. */
export function orderTotalPaise(args: {
  subtotalPaise: number
  discountPaise?: number
  shippingPaise?: number
}): number {
  return paise(
    paise(args.subtotalPaise) +
      paise(args.shippingPaise ?? 0) -
      paise(args.discountPaise ?? 0),
  )
}

/**
 * Advance to collect up front for a partial-prepaid order: the
 * workspace's fixed advance, capped at the order total. Null when no
 * advance is configured (partial prepaid is then unavailable).
 */
export function partialAdvancePaise(args: {
  totalPaise: number
  fixedAdvancePaise: number | null | undefined
}): number | null {
  const advance = args.fixedAdvancePaise
  if (advance == null || !Number.isFinite(advance) || advance <= 0) return null
  return Math.min(paise(advance), paise(args.totalPaise))
}

/**
 * Cash the courier must collect on delivery.
 *   cod     → the full total
 *   prepaid → 0 (only once fully paid; otherwise the order isn't shippable)
 *   partial → total − captured amount, never below 0
 */
export function codAmountPaise(args: {
  mode: PaymentMode
  totalPaise: number
  capturedPaise: number
}): number {
  const total = paise(args.totalPaise)
  const captured = paise(args.capturedPaise)
  switch (args.mode) {
    case 'cod':
      return total
    case 'prepaid':
      return 0
    case 'partial':
      return Math.max(0, total - captured)
  }
}

/** PostBus Merchant API `payment_status` for a Vachat order. */
export function postbusPaymentStatus(args: {
  mode: PaymentMode
  totalPaise: number
  capturedPaise: number
}): 'COD' | 'PAID' | 'PARTIAL' | 'PENDING' {
  const total = paise(args.totalPaise)
  const captured = paise(args.capturedPaise)
  if (total > 0 && captured >= total) return 'PAID'
  if (args.mode === 'cod') return 'COD'
  if (args.mode === 'partial' && captured > 0) return 'PARTIAL'
  return 'PENDING'
}

/** Rupees with 2 decimals, for PostBus (which takes major units). */
export function rupeesFromPaise(value: number): number {
  return Math.round(paise(value)) / 100
}
