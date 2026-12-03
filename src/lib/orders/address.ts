/**
 * Structured delivery address for automation orders, plus the
 * deterministic checks that decide whether it can ship with India
 * Post. Nothing here guesses or fills in values — a field is either
 * what the customer/merchant gave, or missing.
 *
 * India Post limits mirror PostBus `modules/india-post/spec.ts`:
 * each text line 3–80 chars, address lines combined ≤ 240, PIN 6
 * digits, Indian 10-digit mobile.
 */

import type { CommerceBeneficiary } from '@/lib/commerce/types'

export const ADDRESS_FIELDS = [
  'receiver_name',
  'mobile',
  'alternate_mobile',
  'house',
  'street',
  'landmark',
  'post_office',
  'city',
  'district',
  'state',
  'pincode',
  'country',
] as const
export type AddressField = (typeof ADDRESS_FIELDS)[number]

export type OrderAddress = Record<AddressField, string | null>

/** Must be present before an address can be confirmed or shipped. */
export const MANDATORY_ADDRESS_FIELDS: readonly AddressField[] = [
  'receiver_name',
  'mobile',
  'house',
  'street',
  'city',
  'state',
  'pincode',
]

export const INDIA_POST_LINE_MAX = 80
export const INDIA_POST_LINE_MIN = 3
export const INDIA_POST_COMBINED_MAX = 240

const TEXT_FIELDS: readonly AddressField[] = [
  'receiver_name',
  'house',
  'street',
  'landmark',
  'post_office',
  'city',
  'district',
  'state',
]

/** The lines PostBus/India Post print as the address block. */
const LINE_FIELDS: readonly AddressField[] = ['house', 'street', 'landmark', 'post_office']

export function emptyOrderAddress(): OrderAddress {
  const out = Object.fromEntries(ADDRESS_FIELDS.map((f) => [f, null])) as OrderAddress
  out.country = 'IN'
  return out
}

function clean(value: unknown): string | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null
  // Collapse whitespace, strip control chars; keep every script (ml/ta/hi).
  const text = String(value)
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return text ? text : null
}

/** 10-digit Indian mobile (6–9 first digit), from +91 / 0 / spaced forms. */
export function normalizeIndianMobile(raw: unknown): string | null {
  const text = clean(raw)
  if (!text) return null
  let digits = text.replace(/\D/g, '')
  if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2)
  else if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1)
  return /^[6-9]\d{9}$/.test(digits) ? digits : null
}

/** 6-digit PIN; India Post PINs never start with 0. */
export function normalizePincode(raw: unknown): string | null {
  const text = clean(raw)
  if (!text) return null
  const digits = text.replace(/\s/g, '')
  return /^[1-9]\d{5}$/.test(digits) ? digits : null
}

/**
 * Merge new values onto an existing address. Only fields present in
 * `patch` change; blank values never erase what we already know.
 */
export function mergeOrderAddress(
  base: OrderAddress,
  patch: Partial<Record<AddressField, unknown>>,
): OrderAddress {
  const out = { ...base }
  for (const field of ADDRESS_FIELDS) {
    if (!(field in patch)) continue
    const value = clean(patch[field])
    if (value) out[field] = value
  }
  return out
}

export type AddressIssueCode =
  | 'missing'
  | 'invalid_mobile'
  | 'invalid_pincode'
  | 'too_short'
  | 'too_long'
  | 'combined_too_long'
  | 'same_as_mobile'

export interface AddressIssue {
  field: AddressField | 'address_lines'
  code: AddressIssueCode
}

/**
 * Deterministic checks only (no network). An empty result means the
 * address is well-formed for India Post — not that it exists.
 */
export function checkOrderAddress(address: OrderAddress): AddressIssue[] {
  const issues: AddressIssue[] = []
  for (const field of MANDATORY_ADDRESS_FIELDS) {
    if (!clean(address[field])) issues.push({ field, code: 'missing' })
  }
  if (address.mobile && !normalizeIndianMobile(address.mobile)) {
    issues.push({ field: 'mobile', code: 'invalid_mobile' })
  }
  if (address.alternate_mobile) {
    const alt = normalizeIndianMobile(address.alternate_mobile)
    if (!alt) issues.push({ field: 'alternate_mobile', code: 'invalid_mobile' })
    else if (alt === normalizeIndianMobile(address.mobile)) {
      issues.push({ field: 'alternate_mobile', code: 'same_as_mobile' })
    }
  }
  if (address.pincode && !normalizePincode(address.pincode)) {
    issues.push({ field: 'pincode', code: 'invalid_pincode' })
  }
  for (const field of TEXT_FIELDS) {
    const value = clean(address[field])
    if (!value) continue
    if (value.length < INDIA_POST_LINE_MIN) issues.push({ field, code: 'too_short' })
    if (value.length > INDIA_POST_LINE_MAX) issues.push({ field, code: 'too_long' })
  }
  const combined = LINE_FIELDS.map((f) => clean(address[f]) ?? '').filter(Boolean).join(', ')
  if (combined.length > INDIA_POST_COMBINED_MAX) {
    issues.push({ field: 'address_lines', code: 'combined_too_long' })
  }
  return issues
}

export function missingMandatoryFields(address: OrderAddress): AddressField[] {
  return MANDATORY_ADDRESS_FIELDS.filter((f) => !clean(address[f]))
}

/** Canonical form for storage: normalized phone/PIN, cleaned text. */
export function normalizeOrderAddress(address: OrderAddress): OrderAddress {
  const out = emptyOrderAddress()
  for (const field of ADDRESS_FIELDS) out[field] = clean(address[field])
  out.mobile = normalizeIndianMobile(address.mobile) ?? out.mobile
  out.alternate_mobile = normalizeIndianMobile(address.alternate_mobile) ?? out.alternate_mobile
  out.pincode = normalizePincode(address.pincode) ?? out.pincode
  out.country = (out.country ?? 'IN').toUpperCase() === 'INDIA' ? 'IN' : (out.country ?? 'IN')
  return out
}

/** One-line address for messages (Order ID / Name / Address / PIN / Mobile). */
export function addressLines(address: OrderAddress): string {
  return [
    address.house,
    address.street,
    address.landmark,
    address.post_office,
    address.city,
    address.district && address.district !== address.city ? address.district : null,
    address.state,
  ]
    .map(clean)
    .filter(Boolean)
    .join(', ')
}

/** PostBus `shipping_address` (line1/line2 only). */
export function toPostBusAddress(address: OrderAddress) {
  const line1 = [address.house, address.street].map(clean).filter(Boolean).join(', ')
  const line2 = [address.landmark, address.post_office, address.district]
    .map(clean)
    .filter(Boolean)
    .join(', ')
  return {
    name: clean(address.receiver_name) ?? undefined,
    phone: normalizeIndianMobile(address.mobile) ?? undefined,
    line1,
    line2: line2 || undefined,
    city: clean(address.city) ?? '',
    state: clean(address.state) ?? '',
    pincode: normalizePincode(address.pincode) ?? '',
    country: 'IN',
  }
}

/** For the existing contact address book (`contact_saved_addresses`). */
export function toCommerceBeneficiary(address: OrderAddress): CommerceBeneficiary {
  return {
    name: clean(address.receiver_name) ?? '',
    address_line1: [address.house, address.street].map(clean).filter(Boolean).join(', '),
    address_line2:
      [address.landmark, address.post_office].map(clean).filter(Boolean).join(', ') || undefined,
    city: clean(address.city) ?? '',
    state: clean(address.state) ?? '',
    country: 'IN',
    postal_code: normalizePincode(address.pincode) ?? '',
  }
}

/** Read a `commerce_order_addresses` row into the structured shape. */
export function orderAddressFromRow(row: Partial<Record<AddressField, unknown>>): OrderAddress {
  const out = emptyOrderAddress()
  for (const field of ADDRESS_FIELDS) out[field] = clean(row[field]) ?? (field === 'country' ? 'IN' : null)
  return out
}
