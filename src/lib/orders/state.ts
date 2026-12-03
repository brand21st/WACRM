/**
 * Order & Shipping Automation — the deterministic state model.
 *
 * An automation order carries five independent sub-statuses (see
 * migration 118). They move on their own transition tables so one
 * concern can never overwrite another (e.g. a payment webhook can't
 * un-confirm an address). The single label shown to merchants —
 * `OrderStage` — is *derived*, never stored as truth.
 *
 * Nothing here talks to the AI, the database, or PostBus. Callers
 * check `canTransition*` before writing and use `deriveOrderStage`
 * for display and reporting.
 */

export const CONFIRMATION_STATUSES = [
  'draft',
  'awaiting_confirmation',
  'confirmed',
  'cancelled',
] as const
export type ConfirmationStatus = (typeof CONFIRMATION_STATUSES)[number]

export const ADDRESS_STATUSES = [
  'missing',
  'collecting',
  'validation_required',
  'valid',
  'awaiting_confirmation',
  'confirmed',
] as const
export type AddressStatus = (typeof ADDRESS_STATUSES)[number]

export const PAYMENT_MODES = ['cod', 'prepaid', 'partial'] as const
export type PaymentMode = (typeof PAYMENT_MODES)[number]

export const PAYMENT_STATUSES = [
  'pending',
  'cod',
  'partial',
  'paid',
  'failed',
  'refunded',
] as const
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number]

export const SYNC_STATUSES = ['not_synced', 'syncing', 'synced', 'failed'] as const
export type SyncStatus = (typeof SYNC_STATUSES)[number]

export const FULFILLMENT_STATUSES = [
  'not_ready',
  'on_hold',
  'ready_to_ship',
  'queued',
  'booking',
  'booked',
  'booking_failed',
  'shipped',
  'in_transit',
  'out_for_delivery',
  'delivered',
  'ndr',
  'rto',
  'cancelled',
] as const
export type FulfillmentStatus = (typeof FULFILLMENT_STATUSES)[number]

/** The 20 merchant-facing stages from the spec, in lifecycle order. */
export const ORDER_STAGES = [
  'draft_order',
  'awaiting_order_confirmation',
  'awaiting_address',
  'address_validation_required',
  'awaiting_address_confirmation',
  'address_confirmed',
  'awaiting_payment',
  'ready_to_ship',
  'syncing_to_postbus',
  'fulfillment_queued',
  'booking_in_progress',
  'shipment_booked',
  'booking_failed',
  'shipped',
  'in_transit',
  'out_for_delivery',
  'delivered',
  'ndr',
  'rto',
  'cancelled',
] as const
export type OrderStage = (typeof ORDER_STAGES)[number]

export interface OrderStatusSnapshot {
  confirmation: ConfirmationStatus
  address: AddressStatus
  paymentMode: PaymentMode | null
  payment: PaymentStatus
  sync: SyncStatus
  fulfillment: FulfillmentStatus
}

function transitions<T extends string>(map: Record<T, readonly T[]>) {
  return (from: T, to: T): boolean => from === to || map[from]?.includes(to) === true
}

export const canTransitionConfirmation = transitions<ConfirmationStatus>({
  draft: ['awaiting_confirmation', 'confirmed', 'cancelled'],
  awaiting_confirmation: ['draft', 'confirmed', 'cancelled'],
  confirmed: ['cancelled'],
  cancelled: [],
})

export const canTransitionAddress = transitions<AddressStatus>({
  missing: ['collecting', 'validation_required', 'valid'],
  collecting: ['missing', 'validation_required', 'valid'],
  validation_required: ['collecting', 'valid'],
  valid: ['collecting', 'validation_required', 'awaiting_confirmation', 'confirmed'],
  // Edit → back to collecting; a newer version may need re-validation.
  awaiting_confirmation: ['collecting', 'validation_required', 'valid', 'confirmed'],
  // Only an explicit edit re-opens a confirmed address (see canEditAddress).
  confirmed: ['collecting'],
})

export const canTransitionPayment = transitions<PaymentStatus>({
  pending: ['cod', 'partial', 'paid', 'failed'],
  cod: ['pending', 'partial', 'paid'],
  partial: ['paid', 'refunded'],
  paid: ['refunded'],
  failed: ['pending', 'cod', 'partial', 'paid'],
  refunded: [],
})

export const canTransitionSync = transitions<SyncStatus>({
  not_synced: ['syncing'],
  syncing: ['synced', 'failed'],
  // A synced order is re-synced (PATCH) when its address changes pre-booking.
  synced: ['syncing'],
  failed: ['syncing'],
})

const SHIPPED_FORWARD: FulfillmentStatus[] = [
  'shipped',
  'in_transit',
  'out_for_delivery',
  'delivered',
  'ndr',
  'rto',
]

export const canTransitionFulfillment = transitions<FulfillmentStatus>({
  not_ready: ['on_hold', 'ready_to_ship', 'cancelled'],
  on_hold: ['not_ready', 'ready_to_ship', 'cancelled'],
  ready_to_ship: ['on_hold', 'not_ready', 'queued', 'booking', 'cancelled'],
  queued: ['booking', 'booked', 'booking_failed', 'on_hold', 'cancelled'],
  booking: ['booked', 'booking_failed'],
  booking_failed: ['queued', 'booking', 'on_hold', 'cancelled'],
  booked: [...SHIPPED_FORWARD, 'cancelled'],
  shipped: ['in_transit', 'out_for_delivery', 'delivered', 'ndr', 'rto'],
  in_transit: ['out_for_delivery', 'delivered', 'ndr', 'rto'],
  out_for_delivery: ['in_transit', 'delivered', 'ndr', 'rto'],
  ndr: ['in_transit', 'out_for_delivery', 'delivered', 'rto'],
  delivered: [],
  rto: [],
  cancelled: [],
})

/** Statuses at or after a physical India Post booking. */
export const BOOKED_OR_LATER: ReadonlySet<FulfillmentStatus> = new Set([
  'booked',
  ...SHIPPED_FORWARD,
])

/** Booking may be in flight — treat the outcome as unknown. */
export const BOOKING_IN_FLIGHT: ReadonlySet<FulfillmentStatus> = new Set([
  'queued',
  'booking',
])

/** PostBus locks address fields once booked; so do we. */
export function canEditAddress(fulfillment: FulfillmentStatus): boolean {
  return (
    !BOOKED_OR_LATER.has(fulfillment) &&
    !BOOKING_IN_FLIGHT.has(fulfillment) &&
    fulfillment !== 'cancelled'
  )
}

/**
 * Payment requirements, from the trusted payment system only.
 * COD needs nothing up front; prepaid needs `paid`; partial needs at
 * least the advance (`partial`) — or the full amount (`paid`).
 */
export function paymentRequirementMet(
  mode: PaymentMode | null,
  status: PaymentStatus,
): boolean {
  if (status === 'failed' || status === 'refunded') return false
  if (mode === 'cod') return true
  if (mode === 'prepaid') return status === 'paid'
  if (mode === 'partial') return status === 'partial' || status === 'paid'
  return false
}

const FULFILLMENT_STAGE: Partial<Record<FulfillmentStatus, OrderStage>> = {
  queued: 'fulfillment_queued',
  booking: 'booking_in_progress',
  booked: 'shipment_booked',
  booking_failed: 'booking_failed',
  shipped: 'shipped',
  in_transit: 'in_transit',
  out_for_delivery: 'out_for_delivery',
  delivered: 'delivered',
  ndr: 'ndr',
  rto: 'rto',
}

/**
 * The single merchant-facing label. Precedence: cancelled → shipment
 * lifecycle → PostBus sync → ready to ship → order confirmation →
 * address → payment.
 */
export function deriveOrderStage(s: OrderStatusSnapshot): OrderStage {
  if (s.confirmation === 'cancelled' || s.fulfillment === 'cancelled') {
    return 'cancelled'
  }
  const shipment = FULFILLMENT_STAGE[s.fulfillment]
  if (shipment) return shipment
  if (s.sync === 'syncing') return 'syncing_to_postbus'
  if (s.fulfillment === 'ready_to_ship') return 'ready_to_ship'

  if (s.confirmation === 'draft') return 'draft_order'
  if (s.confirmation === 'awaiting_confirmation') {
    return 'awaiting_order_confirmation'
  }

  switch (s.address) {
    case 'missing':
    case 'collecting':
      return 'awaiting_address'
    case 'validation_required':
      return 'address_validation_required'
    case 'valid':
    case 'awaiting_confirmation':
      return 'awaiting_address_confirmation'
    case 'confirmed':
      return paymentRequirementMet(s.paymentMode, s.payment)
        ? 'address_confirmed'
        : 'awaiting_payment'
  }
}

function pick<T extends string>(
  allowed: readonly T[],
  raw: unknown,
  fallback: T,
): T {
  return typeof raw === 'string' && (allowed as readonly string[]).includes(raw)
    ? (raw as T)
    : fallback
}

/**
 * Read the sub-statuses off a `whatsapp_commerce_orders` row. Returns
 * null for legacy Meta-cart rows (no automation statuses), so callers
 * never apply automation rules to the existing checkout.
 */
export function snapshotFromRow(row: {
  confirmation_status?: unknown
  address_status?: unknown
  payment_mode?: unknown
  payment_status?: unknown
  postbus_sync_status?: unknown
  fulfillment_status?: unknown
}): OrderStatusSnapshot | null {
  if (row.confirmation_status == null) return null
  return {
    confirmation: pick(CONFIRMATION_STATUSES, row.confirmation_status, 'draft'),
    address: pick(ADDRESS_STATUSES, row.address_status, 'missing'),
    paymentMode:
      typeof row.payment_mode === 'string' &&
      (PAYMENT_MODES as readonly string[]).includes(row.payment_mode)
        ? (row.payment_mode as PaymentMode)
        : null,
    payment: pick(PAYMENT_STATUSES, row.payment_status, 'pending'),
    sync: pick(SYNC_STATUSES, row.postbus_sync_status, 'not_synced'),
    fulfillment: pick(FULFILLMENT_STATUSES, row.fulfillment_status, 'not_ready'),
  }
}

/** Initial sub-statuses for a freshly detected draft order. */
export function initialDraftSnapshot(): OrderStatusSnapshot {
  return {
    confirmation: 'draft',
    address: 'missing',
    paymentMode: null,
    payment: 'pending',
    sync: 'not_synced',
    fulfillment: 'not_ready',
  }
}
