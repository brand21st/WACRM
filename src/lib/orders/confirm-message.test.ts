import { describe, expect, it } from 'vitest'

import { emptyOrderAddress } from './address'
import {
  CUSTOMER_LANGUAGES,
  addressConfirmationMessage,
  confirmReplyId,
  confirmationCopy,
  customerLanguage,
  editReplyId,
  isReminderOptOut,
  newConfirmToken,
  parseOrderAddressReply,
} from './confirm-message'

describe('reply ids', () => {
  it('round-trips confirm and edit', () => {
    const token = newConfirmToken()
    expect(parseOrderAddressReply(confirmReplyId(token))).toEqual({ action: 'confirm', token })
    expect(parseOrderAddressReply(editReplyId(token))).toEqual({ action: 'edit', token })
  })

  it('rejects foreign or malformed ids', () => {
    expect(parseOrderAddressReply('wac_addr_ok:REF123')).toBeNull()
    expect(parseOrderAddressReply('wac_oa:ok:short')).toBeNull()
    expect(parseOrderAddressReply('wac_oa:delete:' + newConfirmToken())).toBeNull()
    expect(parseOrderAddressReply(null)).toBeNull()
  })

  it('tokens are unique', () => {
    expect(new Set(Array.from({ length: 50 }, newConfirmToken)).size).toBe(50)
  })
})

describe('copy', () => {
  it('button titles fit Meta’s 20-character limit in every language', () => {
    for (const lang of CUSTOMER_LANGUAGES) {
      const c = confirmationCopy(lang)
      expect(c.confirmButton.length).toBeLessThanOrEqual(20)
      expect(c.editButton.length).toBeLessThanOrEqual(20)
    }
  })

  it('falls back to English for other languages', () => {
    expect(customerLanguage('ml')).toBe('ml')
    expect(customerLanguage('kn')).toBe('en')
    expect(customerLanguage(null)).toBe('en')
  })

  it('builds the English message from the spec', () => {
    const msg = addressConfirmationMessage({
      orderRef: 'VC-1',
      token: newConfirmToken(),
      lang: 'en',
      address: { ...emptyOrderAddress(), receiver_name: 'Anu', house: 'H 1', street: 'MG Road', city: 'Kochi', state: 'Kerala', pincode: '682011', mobile: '+919847012345' },
    })
    expect(msg.body.split('\n')[0]).toBe('📦 Confirm Your Delivery Address')
    expect(msg.body).toContain('Mobile: 9847012345')
    expect(msg.buttons.map((b) => b.title)).toEqual(['✅ Confirm Address', '✏️ Edit Address'])
  })
})

describe('isReminderOptOut', () => {
  it('matches explicit stop words only', () => {
    expect(isReminderOptOut('STOP')).toBe(true)
    expect(isReminderOptOut('stop reminders')).toBe(true)
    expect(isReminderOptOut('നിർത്തുക')).toBe(true)
    expect(isReminderOptOut('please stop by the store')).toBe(false)
  })
})
