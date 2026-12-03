import { describe, expect, it } from 'vitest'

import {
  ORDER_STAGES,
  canEditAddress,
  canTransitionAddress,
  canTransitionConfirmation,
  canTransitionFulfillment,
  canTransitionPayment,
  canTransitionSync,
  deriveOrderStage,
  initialDraftSnapshot,
  paymentRequirementMet,
  snapshotFromRow,
  type OrderStatusSnapshot,
} from './state'

function snap(patch: Partial<OrderStatusSnapshot>): OrderStatusSnapshot {
  return { ...initialDraftSnapshot(), ...patch }
}

const confirmedAddress = snap({
  confirmation: 'confirmed',
  address: 'confirmed',
  paymentMode: 'cod',
  payment: 'cod',
})

describe('deriveOrderStage', () => {
  it('starts as a draft order', () => {
    expect(deriveOrderStage(initialDraftSnapshot())).toBe('draft_order')
  })

  it('never treats intent alone as confirmed', () => {
    expect(deriveOrderStage(snap({ confirmation: 'awaiting_confirmation' }))).toBe(
      'awaiting_order_confirmation',
    )
  })

  it('walks the address stages after confirmation', () => {
    const base = { confirmation: 'confirmed' as const }
    expect(deriveOrderStage(snap({ ...base, address: 'missing' }))).toBe('awaiting_address')
    expect(deriveOrderStage(snap({ ...base, address: 'collecting' }))).toBe('awaiting_address')
    expect(deriveOrderStage(snap({ ...base, address: 'validation_required' }))).toBe(
      'address_validation_required',
    )
    expect(deriveOrderStage(snap({ ...base, address: 'awaiting_confirmation' }))).toBe(
      'awaiting_address_confirmation',
    )
  })

  it('holds prepaid orders at awaiting payment until captured', () => {
    const prepaid = snap({
      confirmation: 'confirmed',
      address: 'confirmed',
      paymentMode: 'prepaid',
      payment: 'pending',
    })
    expect(deriveOrderStage(prepaid)).toBe('awaiting_payment')
    expect(deriveOrderStage({ ...prepaid, payment: 'paid' })).toBe('address_confirmed')
  })

  it('COD with a confirmed address is address_confirmed', () => {
    expect(deriveOrderStage(confirmedAddress)).toBe('address_confirmed')
  })

  it('reports sync and fulfillment over earlier stages', () => {
    expect(deriveOrderStage({ ...confirmedAddress, sync: 'syncing' })).toBe(
      'syncing_to_postbus',
    )
    expect(
      deriveOrderStage({ ...confirmedAddress, sync: 'synced', fulfillment: 'ready_to_ship' }),
    ).toBe('ready_to_ship')
    expect(deriveOrderStage({ ...confirmedAddress, fulfillment: 'queued' })).toBe(
      'fulfillment_queued',
    )
    expect(deriveOrderStage({ ...confirmedAddress, fulfillment: 'booking' })).toBe(
      'booking_in_progress',
    )
    expect(deriveOrderStage({ ...confirmedAddress, fulfillment: 'booked' })).toBe(
      'shipment_booked',
    )
    expect(deriveOrderStage({ ...confirmedAddress, fulfillment: 'booking_failed' })).toBe(
      'booking_failed',
    )
    expect(deriveOrderStage({ ...confirmedAddress, fulfillment: 'ndr' })).toBe('ndr')
    expect(deriveOrderStage({ ...confirmedAddress, fulfillment: 'rto' })).toBe('rto')
    expect(deriveOrderStage({ ...confirmedAddress, fulfillment: 'delivered' })).toBe(
      'delivered',
    )
  })

  it('cancelled wins over everything', () => {
    expect(deriveOrderStage({ ...confirmedAddress, confirmation: 'cancelled' })).toBe(
      'cancelled',
    )
    expect(deriveOrderStage({ ...confirmedAddress, fulfillment: 'cancelled' })).toBe(
      'cancelled',
    )
  })

  it('can reach every one of the 20 stages', () => {
    const reached = new Set<string>()
    const statuses = {
      confirmation: ['draft', 'awaiting_confirmation', 'confirmed', 'cancelled'],
      address: ['missing', 'validation_required', 'awaiting_confirmation', 'confirmed'],
      payment: ['pending', 'cod'],
      sync: ['not_synced', 'syncing'],
      fulfillment: [
        'not_ready', 'ready_to_ship', 'queued', 'booking', 'booked', 'booking_failed',
        'shipped', 'in_transit', 'out_for_delivery', 'delivered', 'ndr', 'rto',
      ],
    }
    for (const confirmation of statuses.confirmation)
      for (const address of statuses.address)
        for (const payment of statuses.payment)
          for (const sync of statuses.sync)
            for (const fulfillment of statuses.fulfillment)
              reached.add(
                deriveOrderStage({
                  confirmation,
                  address,
                  paymentMode: 'prepaid',
                  payment,
                  sync,
                  fulfillment,
                } as OrderStatusSnapshot),
              )
    reached.add(deriveOrderStage(confirmedAddress))
    expect([...reached].sort()).toEqual([...ORDER_STAGES].sort())
  })
})

describe('transitions', () => {
  it('confirmation cannot be undone except by cancelling', () => {
    expect(canTransitionConfirmation('draft', 'confirmed')).toBe(true)
    expect(canTransitionConfirmation('confirmed', 'draft')).toBe(false)
    expect(canTransitionConfirmation('confirmed', 'cancelled')).toBe(true)
    expect(canTransitionConfirmation('cancelled', 'confirmed')).toBe(false)
  })

  it('a missing address cannot jump straight to confirmed', () => {
    expect(canTransitionAddress('missing', 'confirmed')).toBe(false)
    expect(canTransitionAddress('awaiting_confirmation', 'confirmed')).toBe(true)
    expect(canTransitionAddress('confirmed', 'collecting')).toBe(true)
    expect(canTransitionAddress('confirmed', 'valid')).toBe(false)
  })

  it('payments only move forward to refunded', () => {
    expect(canTransitionPayment('paid', 'pending')).toBe(false)
    expect(canTransitionPayment('partial', 'paid')).toBe(true)
    expect(canTransitionPayment('refunded', 'paid')).toBe(false)
  })

  it('sync re-runs only through syncing', () => {
    expect(canTransitionSync('not_synced', 'synced')).toBe(false)
    expect(canTransitionSync('failed', 'syncing')).toBe(true)
    expect(canTransitionSync('synced', 'syncing')).toBe(true)
  })

  it('a booking in progress cannot be cancelled or re-booked blindly', () => {
    expect(canTransitionFulfillment('booking', 'cancelled')).toBe(false)
    expect(canTransitionFulfillment('booking', 'queued')).toBe(false)
    expect(canTransitionFulfillment('booked', 'booking')).toBe(false)
    expect(canTransitionFulfillment('booking_failed', 'queued')).toBe(true)
  })

  it('delivered and RTO are terminal', () => {
    expect(canTransitionFulfillment('delivered', 'in_transit')).toBe(false)
    expect(canTransitionFulfillment('rto', 'delivered')).toBe(false)
    expect(canTransitionFulfillment('ndr', 'delivered')).toBe(true)
  })

  it('locks address edits once booking starts', () => {
    expect(canEditAddress('ready_to_ship')).toBe(true)
    expect(canEditAddress('on_hold')).toBe(true)
    expect(canEditAddress('queued')).toBe(false)
    expect(canEditAddress('booking')).toBe(false)
    expect(canEditAddress('booked')).toBe(false)
    expect(canEditAddress('cancelled')).toBe(false)
  })
})

describe('paymentRequirementMet', () => {
  it('handles COD, prepaid and partial', () => {
    expect(paymentRequirementMet('cod', 'cod')).toBe(true)
    expect(paymentRequirementMet('cod', 'pending')).toBe(true)
    expect(paymentRequirementMet('prepaid', 'pending')).toBe(false)
    expect(paymentRequirementMet('prepaid', 'paid')).toBe(true)
    expect(paymentRequirementMet('partial', 'pending')).toBe(false)
    expect(paymentRequirementMet('partial', 'partial')).toBe(true)
    expect(paymentRequirementMet('partial', 'paid')).toBe(true)
  })

  it('fails without a mode or after failure/refund', () => {
    expect(paymentRequirementMet(null, 'paid')).toBe(false)
    expect(paymentRequirementMet('cod', 'failed')).toBe(false)
    expect(paymentRequirementMet('prepaid', 'refunded')).toBe(false)
  })
})

describe('snapshotFromRow', () => {
  it('ignores legacy Meta-cart rows', () => {
    expect(snapshotFromRow({ confirmation_status: null })).toBeNull()
  })

  it('falls back to safe defaults for unknown values', () => {
    expect(
      snapshotFromRow({
        confirmation_status: 'confirmed',
        address_status: 'bogus',
        payment_mode: 'crypto',
        payment_status: null,
        postbus_sync_status: undefined,
        fulfillment_status: 'teleported',
      }),
    ).toEqual({
      confirmation: 'confirmed',
      address: 'missing',
      paymentMode: null,
      payment: 'pending',
      sync: 'not_synced',
      fulfillment: 'not_ready',
    })
  })
})
