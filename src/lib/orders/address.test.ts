import { describe, expect, it } from 'vitest'

import {
  addressLines,
  checkOrderAddress,
  emptyOrderAddress,
  mergeOrderAddress,
  missingMandatoryFields,
  normalizeIndianMobile,
  normalizeOrderAddress,
  normalizePincode,
  toPostBusAddress,
  type OrderAddress,
} from './address'
import { canonicalState, checkPin, compareWithDirectory, validateOrderAddress } from './pin-validate'

function addr(patch: Partial<OrderAddress>): OrderAddress {
  return { ...emptyOrderAddress(), ...patch }
}

const COMPLETE = addr({
  receiver_name: 'Anu Joseph',
  mobile: '+91 98470 12345',
  house: 'Rose Villa, House 12',
  street: 'MG Road',
  city: 'Ernakulam',
  state: 'Kerala',
  pincode: '682011',
})

describe('normalizers', () => {
  it('normalizes Indian mobiles', () => {
    expect(normalizeIndianMobile('+91 98470 12345')).toBe('9847012345')
    expect(normalizeIndianMobile('09847012345')).toBe('9847012345')
    expect(normalizeIndianMobile('5847012345')).toBeNull()
    expect(normalizeIndianMobile('12345')).toBeNull()
  })

  it('normalizes PINs', () => {
    expect(normalizePincode(' 682 011 ')).toBe('682011')
    expect(normalizePincode('082011')).toBeNull()
    expect(normalizePincode('68201')).toBeNull()
  })
})

describe('checkOrderAddress', () => {
  it('passes a complete address', () => {
    expect(checkOrderAddress(COMPLETE)).toEqual([])
  })

  it('lists only the missing mandatory fields (no re-asking known ones)', () => {
    const partial = addr({ receiver_name: 'Anu', mobile: '9847012345', city: 'Kochi' })
    expect(missingMandatoryFields(partial)).toEqual(['house', 'street', 'state', 'pincode'])
  })

  it('flags invalid mobile, PIN and India Post length limits', () => {
    const issues = checkOrderAddress({
      ...COMPLETE,
      mobile: '12345',
      pincode: '0000',
      street: 'x'.repeat(81),
      landmark: 'ab',
    })
    expect(issues).toEqual(
      expect.arrayContaining([
        { field: 'mobile', code: 'invalid_mobile' },
        { field: 'pincode', code: 'invalid_pincode' },
        { field: 'street', code: 'too_long' },
        { field: 'landmark', code: 'too_short' },
      ]),
    )
  })

  it('caps combined address lines at 240 chars', () => {
    const long = 'y'.repeat(79)
    const issues = checkOrderAddress({ ...COMPLETE, house: long, street: long, landmark: long, post_office: long })
    expect(issues).toContainEqual({ field: 'address_lines', code: 'combined_too_long' })
  })

  it('rejects an alternate mobile equal to the main one', () => {
    expect(checkOrderAddress({ ...COMPLETE, alternate_mobile: '9847012345' })).toContainEqual({
      field: 'alternate_mobile',
      code: 'same_as_mobile',
    })
  })
})

describe('mergeOrderAddress', () => {
  it('never erases known fields with blanks', () => {
    const merged = mergeOrderAddress(COMPLETE, { street: '  ', landmark: 'Near Metro' })
    expect(merged.street).toBe('MG Road')
    expect(merged.landmark).toBe('Near Metro')
  })

  it('keeps non-Latin scripts', () => {
    expect(mergeOrderAddress(emptyOrderAddress(), { city: 'കൊച്ചി' }).city).toBe('കൊച്ചി')
  })
})

describe('formatting', () => {
  it('builds PostBus line1/line2', () => {
    const pb = toPostBusAddress(normalizeOrderAddress({ ...COMPLETE, landmark: 'Near Metro' }))
    expect(pb).toMatchObject({
      line1: 'Rose Villa, House 12, MG Road',
      line2: 'Near Metro',
      pincode: '682011',
      phone: '9847012345',
    })
  })

  it('renders a readable single line', () => {
    expect(addressLines(COMPLETE)).toBe('Rose Villa, House 12, MG Road, Ernakulam, Kerala')
  })
})

describe('PIN directory comparison', () => {
  const offices = [{ name: 'Ernakulam H.O', city: 'Ernakulam', state: 'Kerala' }]

  it('verifies a matching PIN', () => {
    expect(compareWithDirectory(COMPLETE, offices).status).toBe('verified')
  })

  it('flags a state mismatch for clarification', () => {
    const res = compareWithDirectory({ ...COMPLETE, state: 'Tamil Nadu' }, offices)
    expect(res).toMatchObject({ status: 'mismatch', mismatched: ['state'] })
  })

  it('flags a city mismatch', () => {
    expect(compareWithDirectory({ ...COMPLETE, city: 'Chennai' }, offices).mismatched).toEqual(['city'])
  })

  it('accepts state codes and aliases', () => {
    expect(canonicalState('KL')).toBe('kerala')
    expect(canonicalState('Orissa')).toBe('odisha')
    expect(compareWithDirectory({ ...COMPLETE, state: 'KL' }, offices).status).toBe('verified')
  })

  it('reports not_found for an unknown PIN', () => {
    expect(compareWithDirectory(COMPLETE, []).status).toBe('not_found')
  })

  it('treats a missing or failing directory as unverified, never valid', async () => {
    expect((await checkPin(COMPLETE, null)).status).toBe('unverified')
    expect(
      (await checkPin(COMPLETE, async () => {
        throw new Error('down')
      })).status,
    ).toBe('unverified')
  })
})

describe('validateOrderAddress', () => {
  it('invalid when fields are missing', async () => {
    const res = await validateOrderAddress(addr({ receiver_name: 'Anu' }), {
      pinValidationEnabled: true,
      lookup: null,
    })
    expect(res.outcome).toBe('invalid')
  })

  it('valid on format alone when PIN validation is off', async () => {
    const res = await validateOrderAddress(COMPLETE, { pinValidationEnabled: false, lookup: null })
    expect(res.outcome).toBe('valid')
    expect(res.pin.status).toBe('unverified')
  })

  it('requires validation when PIN validation is on but no directory exists', async () => {
    const res = await validateOrderAddress(COMPLETE, { pinValidationEnabled: true, lookup: null })
    expect(res.outcome).toBe('validation_required')
  })

  it('valid when the directory agrees, validation_required on mismatch', async () => {
    const lookup = async () => [{ name: 'Ernakulam H.O', city: 'Ernakulam', state: 'Kerala' }]
    expect((await validateOrderAddress(COMPLETE, { pinValidationEnabled: true, lookup })).outcome).toBe('valid')
    expect(
      (await validateOrderAddress({ ...COMPLETE, state: 'Goa' }, { pinValidationEnabled: true, lookup })).outcome,
    ).toBe('validation_required')
  })
})
