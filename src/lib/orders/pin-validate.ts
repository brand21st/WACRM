/**
 * PIN-code / India Post directory validation.
 *
 * Decision A (docs/postbus-order-automation-plan.md): the directory
 * lookup will come from a key-authenticated PostBus Merchant API
 * endpoint. Until that exists, callers pass `lookup: null` and the
 * PIN is reported `unverified` — never assumed valid.
 *
 * A matching PIN only proves the PIN/city/state/post office agree; it
 * does not prove the street address is real.
 */

import {
  checkOrderAddress,
  normalizePincode,
  type AddressIssue,
  type OrderAddress,
} from './address'

export interface PinDirectoryOffice {
  name: string
  /** District (India Post "District"). */
  city: string
  state: string
}

export type PinLookup = (pincode: string) => Promise<PinDirectoryOffice[]>

export type PinCheckStatus =
  /** Directory confirms PIN, state and city/post office agree. */
  | 'verified'
  /** PIN exists but city/state/post office disagree — ask the customer. */
  | 'mismatch'
  /** Directory has no such PIN. */
  | 'not_found'
  /** No directory available or the lookup failed — not proof either way. */
  | 'unverified'

export interface PinCheck {
  status: PinCheckStatus
  /** Fields that disagree with the directory (for a clarifying question). */
  mismatched: Array<'state' | 'city' | 'post_office'>
  /** Directory suggestions shown to the merchant / used in the question. */
  offices: PinDirectoryOffice[]
}

const STATE_CODES: Record<string, string> = {
  an: 'andaman and nicobar islands', ap: 'andhra pradesh', ar: 'arunachal pradesh',
  as: 'assam', br: 'bihar', ch: 'chandigarh', cg: 'chhattisgarh', ct: 'chhattisgarh',
  dn: 'dadra and nagar haveli and daman and diu', dd: 'dadra and nagar haveli and daman and diu',
  dl: 'delhi', ga: 'goa', gj: 'gujarat', hr: 'haryana', hp: 'himachal pradesh',
  jk: 'jammu and kashmir', jh: 'jharkhand', ka: 'karnataka', kl: 'kerala', la: 'ladakh',
  ld: 'lakshadweep', mp: 'madhya pradesh', mh: 'maharashtra', mn: 'manipur', ml: 'meghalaya',
  mz: 'mizoram', nl: 'nagaland', od: 'odisha', or: 'odisha', py: 'puducherry', pb: 'punjab',
  rj: 'rajasthan', sk: 'sikkim', tn: 'tamil nadu', ts: 'telangana', tg: 'telangana',
  tr: 'tripura', up: 'uttar pradesh', uk: 'uttarakhand', ut: 'uttarakhand', wb: 'west bengal',
}

const STATE_ALIASES: Record<string, string> = {
  orissa: 'odisha',
  pondicherry: 'puducherry',
  'new delhi': 'delhi',
  'nct of delhi': 'delhi',
  uttaranchal: 'uttarakhand',
}

function norm(value: string | null | undefined): string {
  return (value ?? '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

export function canonicalState(value: string | null | undefined): string {
  const n = norm(value)
  return STATE_CODES[n] ?? STATE_ALIASES[n] ?? n
}

/** Loose place match: equal, or one contains the other ("Kochi" ⊂ "Kochi City"). */
function placeMatches(a: string, b: string): boolean {
  const x = norm(a).replace(/\b(city|town|nagar|h ?o|s ?o|b ?o)\b/g, '').trim()
  const y = norm(b).replace(/\b(city|town|nagar|h ?o|s ?o|b ?o)\b/g, '').trim()
  if (!x || !y) return false
  return x === y || x.includes(y) || y.includes(x)
}

/** Pure comparison of an address against directory offices for its PIN. */
export function compareWithDirectory(
  address: OrderAddress,
  offices: PinDirectoryOffice[],
): PinCheck {
  if (!offices.length) return { status: 'not_found', mismatched: [], offices }
  const mismatched: PinCheck['mismatched'] = []

  const state = canonicalState(address.state)
  if (state && !offices.some((o) => canonicalState(o.state) === state)) {
    mismatched.push('state')
  }

  // City may be given as the town, district, or post-office locality.
  const cityCandidates = [address.city, address.district].filter(Boolean) as string[]
  if (
    cityCandidates.length &&
    !offices.some((o) =>
      cityCandidates.some((c) => placeMatches(c, o.city) || placeMatches(c, o.name)),
    )
  ) {
    mismatched.push('city')
  }

  if (address.post_office && !offices.some((o) => placeMatches(address.post_office!, o.name))) {
    mismatched.push('post_office')
  }

  return { status: mismatched.length ? 'mismatch' : 'verified', mismatched, offices }
}

export async function checkPin(
  address: OrderAddress,
  lookup: PinLookup | null,
): Promise<PinCheck> {
  const pin = normalizePincode(address.pincode)
  if (!pin || !lookup) return { status: 'unverified', mismatched: [], offices: [] }
  try {
    return compareWithDirectory(address, await lookup(pin))
  } catch {
    // Directory down: not proof of anything. Caller decides (hold / ask).
    return { status: 'unverified', mismatched: [], offices: [] }
  }
}

export type AddressValidationOutcome = 'valid' | 'invalid' | 'validation_required'

export interface AddressValidation {
  outcome: AddressValidationOutcome
  issues: AddressIssue[]
  pin: PinCheck
  checkedAt: string
}

/**
 * Full validation for an address version.
 *  - malformed / missing mandatory fields  → invalid (ask the customer)
 *  - PIN mismatch / not found              → validation_required (clarify)
 *  - PIN validation ON but unverifiable    → validation_required
 *  - otherwise                             → valid
 */
export async function validateOrderAddress(
  address: OrderAddress,
  opts: { pinValidationEnabled: boolean; lookup: PinLookup | null; now?: Date },
): Promise<AddressValidation> {
  const issues = checkOrderAddress(address)
  const checkedAt = (opts.now ?? new Date()).toISOString()
  if (issues.length) {
    return {
      outcome: 'invalid',
      issues,
      pin: { status: 'unverified', mismatched: [], offices: [] },
      checkedAt,
    }
  }
  if (!opts.pinValidationEnabled) {
    return {
      outcome: 'valid',
      issues,
      pin: { status: 'unverified', mismatched: [], offices: [] },
      checkedAt,
    }
  }
  const pin = await checkPin(address, opts.lookup)
  return {
    outcome: pin.status === 'verified' ? 'valid' : 'validation_required',
    issues,
    pin,
    checkedAt,
  }
}
