/**
 * LLM tools for WhatsApp order automation.
 *
 * Every tool is a thin, deterministic executor: the model supplies what
 * the customer said; this code decides what is true. Results returned to
 * the model never contain credentials, other customers' data, or raw
 * database ids beyond the public order reference.
 */

import type { SupabaseClient } from '@supabase/supabase-js'

import type { ExecuteLlmTool, LlmToolDef } from '@/lib/ai/providers/shared'
import { loadSavedAddressRows } from '@/lib/commerce/saved-addresses'

import {
  ADDRESS_FIELDS,
  emptyOrderAddress,
  mergeOrderAddress,
  missingMandatoryFields,
  checkOrderAddress,
  normalizeIndianMobile,
  orderAddressFromRow,
  type AddressField,
  type OrderAddress,
} from './address'
import {
  recordAddressVersion,
  requestAddressConfirmation,
  type OrderMessenger,
} from './confirm'
import {
  confirmOrderFromCustomer,
  listActiveOrders,
  loadOrderByRef,
  markConfirmationRequested,
  setPaymentMode,
  upsertDraftOrder,
  type DraftLineItem,
  type RequestedItem,
} from './draft'
import { rupeesFromPaise } from './payment'
import type { PinLookup } from './pin-validate'
import type { OrderAutomationSettings } from './settings'
import { deriveOrderStage, PAYMENT_MODES, snapshotFromRow, type PaymentMode } from './state'

type Db = SupabaseClient

export interface OrderToolContext {
  accountId: string
  conversationId: string
  contactId: string
  contactPhone: string | null
  /** Latest inbound customer text for this turn. */
  customerText: string | null
  inboundMessageId?: string | null
  /** When this AI turn started; summaries recorded later can't be confirmed now. */
  turnStartedAt: Date
  language: string | null
  settings: OrderAutomationSettings
  messenger: OrderMessenger
  pinLookup: PinLookup | null
}

export interface BoundOrderTools {
  tools: LlmToolDef[]
  executeTool: ExecuteLlmTool
  promptRules: string | null
  handles: (name: string) => boolean
}

const NO_TOOLS: BoundOrderTools = {
  tools: [],
  executeTool: async () => JSON.stringify({ error: 'unknown_tool' }),
  promptRules: null,
  handles: () => false,
}

const ADDRESS_PROPS: Record<AddressField, { type: string; description: string }> = {
  receiver_name: { type: 'string', description: 'Name of the person receiving the parcel' },
  mobile: { type: 'string', description: 'Receiver 10-digit Indian mobile' },
  alternate_mobile: { type: 'string', description: 'Optional second mobile' },
  house: { type: 'string', description: 'House / flat / building name or number' },
  street: { type: 'string', description: 'Street, road or area' },
  landmark: { type: 'string', description: 'Nearby landmark' },
  post_office: { type: 'string', description: 'Post office name' },
  city: { type: 'string', description: 'City / town / village' },
  district: { type: 'string', description: 'District' },
  state: { type: 'string', description: 'State' },
  pincode: { type: 'string', description: '6-digit PIN code' },
  country: { type: 'string', description: 'Country (default India)' },
}

function str(v: unknown): string | null {
  if (typeof v !== 'string') return null
  const t = v.trim()
  return t ? t.slice(0, 200) : null
}

function summarizeLines(lines: DraftLineItem[]) {
  return lines.map((l) => ({
    item: l.variant_title ? `${l.title} (${l.variant_title})` : l.title,
    quantity: l.quantity,
    unit_price: rupeesFromPaise(l.unit_price_paise),
    line_total: rupeesFromPaise(l.unit_price_paise * l.quantity),
  }))
}

function maskMobile(m: string | null): string | null {
  return m ? `******${m.slice(-4)}` : null
}

async function currentAddress(db: Db, accountId: string, addressId: string | null): Promise<OrderAddress | null> {
  if (!addressId) return null
  const { data, error } = await db
    .from('commerce_order_addresses')
    .select(ADDRESS_FIELDS.join(', '))
    .eq('account_id', accountId)
    .eq('id', addressId)
    .maybeSingle()
  if (error) throw error
  return data ? orderAddressFromRow(data as Partial<Record<AddressField, unknown>>) : null
}

/**
 * Bind order tools for one AI turn. Returns no tools at all unless the
 * relevant toggles are on — the model then has no way to create orders.
 */
export function bindOrderTools(db: Db, ctx: OrderToolContext): BoundOrderTools {
  const t = ctx.settings.toggles
  if (!t.auto_order_detection && !t.ai_address_collection) return NO_TOOLS

  const tools: LlmToolDef[] = [
    {
      name: 'get_active_orders',
      description:
        "List this customer's open WhatsApp orders in this chat (reference, items, total, stage) and whether they have saved delivery addresses. Call before creating a new order.",
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
  ]

  if (t.auto_order_detection) {
    tools.push(
      {
        name: 'record_order_details',
        description:
          'Create a DRAFT order (or replace the items of an existing draft) when the customer clearly wants to buy specific catalog products. Prices come from the catalog; never pass prices. This never confirms the order.',
        parameters: {
          type: 'object',
          properties: {
            order_ref: { type: 'string', description: 'Existing draft reference (VC-...) to update; omit to create a new draft' },
            items: {
              type: 'array',
              minItems: 1,
              maxItems: 20,
              items: {
                type: 'object',
                properties: {
                  product: { type: 'string', description: 'Product handle / id / SKU / retailer id from search results' },
                  variant: { type: 'string', description: 'Size / colour / variant the customer chose, if any' },
                  quantity: { type: 'integer', minimum: 1, maximum: 99 },
                },
                required: ['product', 'quantity'],
              },
            },
            payment_mode: { type: 'string', enum: [...PAYMENT_MODES], description: "Customer's stated payment preference, if any" },
          },
          required: ['items'],
        },
      },
      {
        name: 'request_order_confirmation',
        description:
          'Get the exact order summary to show the customer and mark that it was shown. Send the returned summary text in your reply and ask the customer to reply YES to confirm. Requires a payment preference.',
        parameters: {
          type: 'object',
          properties: {
            order_ref: { type: 'string' },
            payment_mode: { type: 'string', enum: [...PAYMENT_MODES] },
          },
          required: ['order_ref'],
        },
      },
      {
        name: 'confirm_order',
        description:
          "Call ONLY when the customer's latest message explicitly confirms a summary you showed earlier. The backend verifies this independently and may refuse.",
        parameters: {
          type: 'object',
          properties: { order_ref: { type: 'string' } },
          required: ['order_ref'],
        },
      },
    )
  }

  if (t.ai_address_collection) {
    tools.push({
      name: 'record_address_fields',
      description:
        'Save delivery address details the customer gave (only fields they actually stated). Returns which mandatory fields are still missing so you ask only for those.',
      parameters: {
        type: 'object',
        properties: {
          order_ref: { type: 'string' },
          use_saved_address: { type: 'integer', minimum: 1, maximum: 5, description: '1-based index of a saved address the customer chose' },
          use_whatsapp_number: { type: 'boolean', description: 'Customer said to use this WhatsApp number as the delivery mobile' },
          fields: { type: 'object', properties: ADDRESS_PROPS, additionalProperties: false },
        },
        required: ['order_ref'],
      },
    })
  }

  tools.push({
    name: 'get_order_status',
    description: 'Current status of one of this customer\'s orders by reference.',
    parameters: { type: 'object', properties: { order_ref: { type: 'string' } }, required: ['order_ref'] },
  })

  const names = new Set(tools.map((x) => x.name))

  const executeTool: ExecuteLlmTool = async (name, rawArgs) => {
    const args = (rawArgs ?? {}) as Record<string, unknown>
    try {
      switch (name) {
        case 'get_active_orders':
          return JSON.stringify(await getActiveOrders(db, ctx))
        case 'record_order_details':
          return JSON.stringify(await recordOrderDetails(db, ctx, args))
        case 'request_order_confirmation':
          return JSON.stringify(await requestOrderConfirmation(db, ctx, args))
        case 'confirm_order':
          return JSON.stringify(await confirmOrder(db, ctx, args))
        case 'record_address_fields':
          return JSON.stringify(await recordAddressFields(db, ctx, args))
        case 'get_order_status':
          return JSON.stringify(await getOrderStatus(db, ctx, args))
        default:
          return JSON.stringify({ error: 'unknown_tool' })
      }
    } catch (err) {
      console.error('[order tools] failed:', name, err instanceof Error ? err.message : 'error')
      return JSON.stringify({ error: 'temporarily_unavailable' })
    }
  }

  return { tools, executeTool, promptRules: ORDER_PROMPT_RULES, handles: (n) => names.has(n) }
}

export const ORDER_PROMPT_RULES = [
  'ORDER RULES (strict):',
  '- Use the order tools for orders. Only the tools change order state; never claim an order is placed, confirmed, paid, booked or shipped unless a tool result says so.',
  '- Never state a price, total, discount, delivery date, AWB or tracking link that did not come from a tool result.',
  '- Interest is not an order: create a draft only for specific products the customer wants to buy. Never confirm on their behalf.',
  '- Before confirming, show the exact summary from request_order_confirmation and ask the customer to reply YES. Call confirm_order only after they reply.',
  '- Ask only for address fields a tool reports as missing; never re-ask for details already saved. Offer saved addresses to returning customers.',
  '- Do not invent address details, PIN codes or payment status. Payment is only verified by the payment system.',
  "- Reply in the customer's language.",
].join('\n')

// ---------------------------------------------------------------------------

async function getActiveOrders(db: Db, ctx: OrderToolContext) {
  const orders = await listActiveOrders(db, ctx.accountId, ctx.conversationId)
  let savedAddresses: Array<{ index: number; summary: string }> = []
  if (ctx.settings.toggles.ai_address_collection) {
    const rows = await loadSavedAddressRows(db, ctx.accountId, ctx.contactId).catch(() => [])
    savedAddresses = rows.slice(0, 5).map((r, i) => ({
      index: i + 1,
      summary: [r.beneficiary.address_line1, r.beneficiary.city, r.beneficiary.postal_code].filter(Boolean).join(', '),
    }))
  }
  return {
    orders: orders.map((o) => ({
      order_ref: o.reference_id,
      stage: deriveOrderStage(snapshotFromRow(o)!),
      items: summarizeLines(o.line_items ?? []),
      total: rupeesFromPaise(Number(o.total_value) || 0),
      payment_mode: o.payment_mode,
    })),
    saved_addresses: savedAddresses,
  }
}

function parseItems(raw: unknown): RequestedItem[] {
  if (!Array.isArray(raw)) return []
  return raw
    .filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === 'object')
    .map((x) => ({ product: str(x.product) ?? '', variant: str(x.variant), quantity: Number(x.quantity) }))
    .filter((x) => x.product)
}

function parsePaymentMode(raw: unknown): PaymentMode | null {
  return typeof raw === 'string' && (PAYMENT_MODES as readonly string[]).includes(raw) ? (raw as PaymentMode) : null
}

async function recordOrderDetails(db: Db, ctx: OrderToolContext, args: Record<string, unknown>) {
  const items = parseItems(args.items)
  if (!items.length) return { ok: false, error: 'no_items' }
  const res = await upsertDraftOrder(db, {
    accountId: ctx.accountId,
    conversationId: ctx.conversationId,
    contactId: ctx.contactId,
    orderRef: str(args.order_ref),
    items,
    paymentMode: parsePaymentMode(args.payment_mode),
    language: ctx.language,
  })
  if (!res.ok) return { ok: false, error: res.reason, unresolved: res.unresolved ?? [] }
  return {
    ok: true,
    order_ref: res.orderRef,
    status: 'draft',
    items: summarizeLines(res.lines),
    total: rupeesFromPaise(res.totalPaise),
    unresolved: res.unresolved,
    next: 'Ask for anything unresolved, then the payment preference, then call request_order_confirmation.',
  }
}

async function requestOrderConfirmation(db: Db, ctx: OrderToolContext, args: Record<string, unknown>) {
  const ref = str(args.order_ref)
  if (!ref) return { ok: false, error: 'order_ref_required' }
  const order = await loadOrderByRef(db, ctx.accountId, ctx.conversationId, ref)
  if (!order) return { ok: false, error: 'order_not_found' }
  if (!['draft', 'awaiting_confirmation'].includes(order.confirmation_status ?? '')) {
    return { ok: false, error: 'already_confirmed_or_closed' }
  }
  const mode = parsePaymentMode(args.payment_mode) ?? (order.payment_mode as PaymentMode | null)
  if (!mode) return { ok: false, error: 'payment_mode_required' }
  if (mode === 'partial' && !ctx.settings.partial_advance_paise) {
    return { ok: false, error: 'partial_payment_not_offered' }
  }
  if (mode !== order.payment_mode) await setPaymentMode(db, { accountId: ctx.accountId, orderId: order.id, mode })
  const shown = await markConfirmationRequested(db, { accountId: ctx.accountId, orderId: order.id })
  if (!shown) return { ok: false, error: 'already_confirmed_or_closed' }
  const lines = summarizeLines(order.line_items ?? [])
  const total = rupeesFromPaise(Number(order.total_value) || 0)
  const summary = [
    `Order ${order.reference_id}`,
    ...lines.map((l) => `• ${l.item} × ${l.quantity} — ₹${l.line_total}`),
    `Total: ₹${total}`,
    `Payment: ${mode === 'cod' ? 'Cash on delivery' : mode === 'prepaid' ? 'Prepaid' : `Advance ₹${rupeesFromPaise(ctx.settings.partial_advance_paise ?? 0)}, rest on delivery`}`,
  ].join('\n')
  return { ok: true, order_ref: order.reference_id, summary, next: 'Show this summary (translated if needed) and ask the customer to reply YES to confirm.' }
}

async function confirmOrder(db: Db, ctx: OrderToolContext, args: Record<string, unknown>) {
  const ref = str(args.order_ref)
  if (!ref) return { ok: false, error: 'order_ref_required' }
  const res = await confirmOrderFromCustomer(db, {
    accountId: ctx.accountId,
    conversationId: ctx.conversationId,
    orderRef: ref,
    customerText: ctx.customerText,
    turnStartedAt: ctx.turnStartedAt,
    inboundMessageId: ctx.inboundMessageId,
  })
  if (!res.ok) {
    const hint =
      res.reason === 'no_customer_yes'
        ? 'The customer has not clearly confirmed. Ask them to reply YES to confirm, or what to change.'
        : res.reason === 'summary_not_shown'
          ? 'Call request_order_confirmation and show the summary first.'
          : undefined
    return { ok: false, error: res.reason, hint }
  }
  return {
    ok: true,
    order_ref: ref.toUpperCase(),
    status: 'confirmed',
    next: ctx.settings.toggles.ai_address_collection
      ? 'Order confirmed. Now collect the delivery address (call get_active_orders for saved addresses).'
      : 'Order confirmed. The team will collect the delivery address.',
  }
}

async function recordAddressFields(db: Db, ctx: OrderToolContext, args: Record<string, unknown>) {
  const ref = str(args.order_ref)
  if (!ref) return { ok: false, error: 'order_ref_required' }
  const order = await loadOrderByRef(db, ctx.accountId, ctx.conversationId, ref)
  if (!order) return { ok: false, error: 'order_not_found' }

  let base = (await currentAddress(db, ctx.accountId, order.current_address_id)) ?? emptyOrderAddress()
  const savedIdx = Number(args.use_saved_address)
  if (Number.isInteger(savedIdx) && savedIdx >= 1) {
    const rows = await loadSavedAddressRows(db, ctx.accountId, ctx.contactId)
    const row = rows[savedIdx - 1]
    if (!row) return { ok: false, error: 'saved_address_not_found' }
    const b = row.beneficiary
    base = mergeOrderAddress(base, {
      receiver_name: b.name,
      house: b.address_line1,
      street: b.address_line2 ?? null,
      city: b.city,
      state: b.state,
      pincode: b.postal_code,
      country: b.country,
    })
  }

  const incoming: Partial<OrderAddress> = {}
  const fields = (args.fields && typeof args.fields === 'object' ? args.fields : {}) as Record<string, unknown>
  for (const f of ADDRESS_FIELDS) {
    const v = str(fields[f])
    if (v) incoming[f] = v
  }
  if (args.use_whatsapp_number === true && !incoming.mobile) {
    const m = normalizeIndianMobile(ctx.contactPhone)
    if (m) incoming.mobile = m
  }
  const merged = mergeOrderAddress(base, incoming)

  const missing = missingMandatoryFields(merged)
  if (missing.length) {
    // Store progress only once something new arrived, so known fields persist.
    if (Object.keys(incoming).length || savedIdx >= 1) {
      const saved = await recordAddressVersion(db, {
        accountId: ctx.accountId,
        orderId: order.id,
        address: merged,
        source: savedIdx >= 1 ? 'saved_address' : 'conversation',
        actorType: 'ai',
        settings: ctx.settings,
        pinLookup: ctx.pinLookup,
      })
      if (!saved.ok) return { ok: false, error: saved.reason }
    }
    return { ok: true, complete: false, missing_fields: missing, issues: issueSummary(merged) }
  }

  const saved = await recordAddressVersion(db, {
    accountId: ctx.accountId,
    orderId: order.id,
    address: merged,
    source: savedIdx >= 1 ? 'saved_address' : 'conversation',
    actorType: 'ai',
    settings: ctx.settings,
    pinLookup: ctx.pinLookup,
  })
  if (!saved.ok) return { ok: false, error: saved.reason }
  if (saved.outcome === 'invalid') {
    return { ok: true, complete: false, invalid_fields: saved.issueFields, issues: issueSummary(merged) }
  }
  if (saved.outcome === 'validation_required') {
    return {
      ok: true,
      complete: true,
      validation: 'pending_review',
      next: 'Tell the customer the address is saved and the team will verify the PIN code before confirming. Do not say it is confirmed.',
    }
  }

  // Valid. Send the Confirm/Edit message only for a confirmed order.
  if (order.confirmation_status === 'confirmed' && ctx.settings.toggles.address_confirmation) {
    const sent = await requestAddressConfirmation(db, ctx.messenger, {
      accountId: ctx.accountId,
      orderId: order.id,
      settings: ctx.settings,
      actorType: 'ai',
    })
    return sent.ok
      ? {
          ok: true,
          complete: true,
          confirmation_message_sent: true,
          next: 'A Confirm Address message was sent. Briefly ask the customer to tap ✅ Confirm Address or ✏️ Edit Address. Do not repeat the address.',
        }
      : { ok: true, complete: true, confirmation_message_sent: false, reason: sent.reason }
  }
  return {
    ok: true,
    complete: true,
    receiver: merged.receiver_name,
    mobile: maskMobile(merged.mobile),
    pincode: merged.pincode,
  }
}

function issueSummary(address: OrderAddress) {
  return checkOrderAddress(address)
    .filter((i) => i.code !== 'missing')
    .map((i) => ({ field: i.field, problem: i.code }))
}

async function getOrderStatus(db: Db, ctx: OrderToolContext, args: Record<string, unknown>) {
  const ref = str(args.order_ref)
  if (!ref) return { ok: false, error: 'order_ref_required' }
  const order = await loadOrderByRef(db, ctx.accountId, ctx.conversationId, ref)
  if (!order) return { ok: false, error: 'order_not_found' }
  const snap = snapshotFromRow(order)!
  return {
    ok: true,
    order_ref: order.reference_id,
    stage: deriveOrderStage(snap),
    payment_mode: order.payment_mode,
    payment_status: order.payment_status,
    items: summarizeLines(order.line_items ?? []),
    total: rupeesFromPaise(Number(order.total_value) || 0),
  }
}
