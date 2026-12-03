# WhatsApp Order & Shipping Automation (Vachat ↔ PostBus) — implementation plan

Status: **plan only, nothing built yet**. Base: `main` @ 431e2f2.

## 1. What exists today (verified in code)

### Vachat
| Area | What is there | Reuse |
|---|---|---|
| PostBus integration | `postbus_integrations` (113–116): merchant mapping, **encrypted `api_key_encrypted` + `api_base_url` already stored but never used**, template map, notification toggles, `routing_mode` merchant/global. `POST /api/postbus/notifications`: PostBus pushes template sends into Vachat (booked / in_transit / delivered / …), idempotent via `postbus_notifications`. Settings dialog `postbus-config-dialog.tsx`. | Extend the same row and dialog. The new outbound client uses the stored key. |
| Orders | `whatsapp_commerce_orders` (064+): Meta native cart → address → confirm → Razorpay bill → Shopify order. It has `line_items`, `beneficiary` (address jsonb), `awaiting_address`, `awaiting_confirmation`, Razorpay ids and `status` (pending…canceled). | **Extend this table** (no second order system). |
| Address | `contact_saved_addresses` (fingerprinted address book), `address-picker.ts` (saved-address list), `address-form.ts` (Meta `address_message` form), `address-confirm.ts` (Confirm / Change buttons whose reply id is `wac_addr_ok:<ref>`), `checkout.ts` (≈1.7k lines of flow state). | Reuse the picker, form and book. Version the confirm button ids. |
| Payments | `commerce/payment.ts` + Razorpay webhook (`handleWhatsAppPaymentStatus`, captured-payment checks). | Only trusted source for prepaid / partial. |
| AI | `ai/auto-reply.ts` (Shopify tool-binding, focused purchase → `startNativeCheckoutFromVariant`), `commerce-turn.ts` (per-conversation commerce memory), language lock (ml / ta / hi / en), `customer-address.ts` (respectful addressing), handoff, account `ai_enabled` + per-thread AI toggle. | Add order-extraction tools beside the existing Shopify tools. |
| WhatsApp | `send-message.ts`, `interactive.ts`, webhook with HMAC check (`webhook-signature.ts`), button-reply routing, `conversation_service_window` (098) for the 24-hour window. | Same send path. Same webhook dispatch. |
| Jobs | BullMQ (`queue/names.ts`: exponential backoff, dedup ids, `accountRunJobOptions`, worker groups) + `/api/*/cron` routes guarded by `CRON_SECRET`. | New queues plus one cron sweep. |
| Inbox | `contact-sidebar.tsx`, `ai-agent-panel.tsx`. | New "Order" section in the sidebar. |

### PostBus (`D:/POSTBUS-merchant-api-prod`, Merchant API v1 — `docs/merchant-api/`)
- Base `https://www.postbus.in/api/merchant/v1`, auth `Bearer pb_live_…`. Scopes: `orders:read|write`, `shipments:read|book`, `tracking:read`, `labels:read`.
- `POST /orders` (needs an `Idempotency-Key`; `external_order_id` is unique per org), `PATCH /orders/{id}` (address and weight only, locked after booking), `POST /orders/{id}/book` (202 queued; BOOKED only after India Post confirms; a duplicate book returns the existing shipment), `GET /orders?updated_since&cursor`, `GET /shipments/{id}/tracking` (cached, refreshed after 15 min), label PDF.
- Order fields include `payment_status` (PENDING / PAID / PARTIAL / COD / REFUNDED / FAILED), `amount_paid`, `extra_cod_charge`, `metadata`, `india_post_service` (SP_INLAND_PARCEL / BUSINESS_PARCEL), `line_items[].weight_grams`. Book accepts `weight_grams`, `length_cm`, `width_cm`, `height_cm` and `service_code`.
- Limits: 120 req/min per key, 30 book/min. 429 responses carry `Retry-After`.

## 2. Blockers and gaps (none of these will be simulated)

1. **No PIN or address validation in the Merchant API.** PostBus has `/api/v1/auth/pincode` (public signup helper, limited to 30/min per IP) and `lib/india-post/pincode-directory`, but nothing key-authenticated. → **Decision A** below.
2. **No outbound merchant webhooks** (KNOWN_LIMITATIONS). Booking results and tracking have to be **polled** (`GET /orders?updated_since`). The existing PostBus → Vachat `/api/postbus/notifications` push already sends booked / in_transit / delivered templates. → **Decision B** (avoid double messages).
3. **Merchant API is behind an org allowlist.** Every merchant workspace needs its PostBus org allowlisted and a `pb_live` key with `orders:write shipments:book orders:read shipments:read tracking:read`.
4. **No product weights or dimensions in Vachat.** Automatic booking needs them, so they come from a per-workspace default package profile plus optional per-variant overrides. When they're missing, auto-booking holds with a reason.
5. **Partial prepaid.** The Razorpay flow bills the full total today. Partial needs a merchant policy (fixed or % advance) and a Razorpay bill for the advance. COD remainder = total − captured advance. It is only computed from captured payments.
6. **NDR / RTO / out-for-delivery.** The PostBus order enum has no NDR / RTO / OFD. These can only be derived from tracking events, and only if PostBus exposes them in `/tracking`. This needs checking against real data; until then they are left unset, never guessed.
7. **The spec is cut off** after "Address Collection" in the final workflow. → **Question C**.

## 3. Data model (one migration, `118_order_shipping_automation.sql`, additive and idempotent)

- `postbus_integrations` + `order_automation` jsonb: the 8 toggles (all default **off**), `fulfillment_mode` manual|automatic, `reminder_schedule_minutes` default `[30, 360, 1440]`, `default_package` (weight_g, l/w/h cm), `india_post_service`, `pickup_configured` flag, `partial_prepaid_policy`, `save_to_address_book`.
- `whatsapp_commerce_orders` + `source` ('meta_cart' | 'ai_detected' | 'manual'), `order_stage` (the 20 user-visible statuses, derived), and **separate** `address_status`, `payment_status` (cod / pending / paid / partial / refunded / failed), `payment_mode`, `amount_paid_paise`, `cod_amount_paise`, `fulfillment_status`, `postbus_order_id`, `postbus_shipment_id`, `postbus_sync_status`, `awb`, `tracking_url`, `hold_reason`, `confirmed_by` / `confirmed_at` (order authorization), `current_address_version`. The status CHECK is widened without breaking the existing values.
- `commerce_order_addresses` (new): versioned rows per order (structured fields: receiver, mobile, alt mobile, house, street, landmark, post office, city, district, state, pin, country, `validation` jsonb, `status` draft|valid|invalid|awaiting_confirmation|confirmed|superseded, `confirm_token` (random, single-use), `confirmed_at`, `confirm_wamid`). `UNIQUE(order_id, version)`.
- `commerce_order_events` (new): append-only audit (customer confirmations, merchant actions, sync / book attempts with request ids, **no PII** in payloads).
- `postbus_sync_jobs` (new): one row per (order, operation) with `idempotency_key`, attempt count, last error code, next_run_at. Backs manual retry and the "verify before retry" rule.
- `order_reminders` (new) or reuse `conversation_follow_ups`: (order, address_version, due_at, sent_at, cancelled_at).
- RLS on all: member read, admin write (same `is_account_member` pattern). Workers use the service role, scoped by `account_id` in every query.

## 4. Backend services (`src/lib/orders/` + `src/lib/postbus/`)

- `postbus/merchant-client.ts`: typed fetch for the endpoints above. It decrypts the key server-side only, sends `Idempotency-Key = vachat:{op}:{order_id}:{address_version}`, maps the error envelope, honours 429 `Retry-After`, uses timeouts, and redacts PII in logs.
- `orders/state.ts`: a pure state machine. Allowed transitions per sub-status, plus `deriveOrderStage()` producing the 20 labels from the three sub-statuses. It is the single source of truth and fully unit-tested.
- `orders/address.ts`: normalize, find missing mandatory fields, mobile format (Indian 10-digit), India Post field-length/charset limits, fingerprint.
- `orders/pin-validate.ts`: depends on **Decision A**. It caches results per PIN and checks city / district / state / post-office compatibility. A valid PIN is never treated as proof that the street is right.
- `orders/payment.ts`: COD / prepaid / partial maths in paise, reading only Razorpay-captured data.
- `orders/eligibility.ts`: the 8 auto-book preconditions → `{ok} | {hold_reason}`.
- `orders/confirm.ts`: issue a versioned confirmation, handle Confirm / Edit taps, supersede old versions.

## 5. AI tools and extraction

- New tools bound next to `bindShopifyTools` (only when the matching toggle is on and AI is enabled for the account and thread): `record_order_details` (structured extraction across messages into a **draft** order; prices are resolved from the catalog, never taken from the model), `record_address_fields`, `request_order_confirmation`, `get_order_status`.
- The AI can only *propose*. The backend creates or advances orders after deterministic checks. "Confirmed" requires an explicit customer confirmation turn or button, never intent alone. Multiple active orders are keyed by order id in `commerce-turn`.
- Prompt rules: never invent price, payment, address or shipment; don't re-ask known fields; follow the language lock (ml / ta / hi / en); offer saved addresses to returning customers via the existing picker.

## 6. Interactive confirmation

- "📦 Confirm Your Delivery Address" body (Order ID, Name, Address, PIN, Mobile) with buttons `✅ Confirm Address` / `✏️ Edit Address`. The reply id is `wac_oa:{ok|edit}:{confirm_token}`. The token maps to (account, order, address_version). A stale or superseded token answers "this address was updated, please use the latest message". Duplicate taps are no-ops (the conditional update `WHERE status='awaiting_confirmation'`).
- Copy is localized ml / ta / hi / en. Outside the 24-hour window, a mapped approved template (new template slot in settings) is used. If none is mapped, the order holds with the reason "needs template".
- The existing webhook HMAC check stays. Replay protection comes from wamid dedupe (existing) plus single-use tokens.

## 7. Sync, fulfillment, tracking

- Sync job: once the address is customer-confirmed and payment requirements are met → `POST /orders` (`external_order_id = vachat:{order_id}`, metadata `{source: "WhatsApp / Vachat", workspace_id}`). If the address changes before booking → `PATCH`.
- Manual mode: after sync → Ready to Ship. The merchant clicks Book Shipment in the inbox.
- Automatic mode: eligibility check → `POST /book` (202) → poll the order until BOOKED / FAILED. If the outcome is uncertain (timeout or 5xx), `GET /orders/{id}` runs first, and the job only re-books if nothing was booked.
- Tracking poller: cron → `GET /orders?updated_since=cursor` per workspace → update the order. The 🎉 booked message is sent only once the order is BOOKED with an AWB (**see Decision B**).
- Reminders: delayed BullMQ jobs at 30 min / 6 h / 24 h, keyed by address_version. They are cancelled on confirm / edit / cancel or opt-out, and are template-only outside the window.

## 8. UI

- Settings → Integrations → PostBus dialog gains an **Order & Shipping Automation** tab: the 8 toggles, fulfillment mode, package defaults, service, reminder schedule, the PostBus Merchant API key and base URL (stored encrypted, never returned), and "Test Merchant API" (`GET /me`).
- Inbox `contact-sidebar` "Order" card: summary, address and confirmation state, payment, sync and fulfillment, AWB and link, hold reason, plus the 9 actions (admin / agent permission checks).
- Dashboard: an "Orders & Shipping" section with the listed metrics and a date filter, via one SQL view / RPC scoped by account.

## 9. Tests (vitest, alongside the existing `*.test.ts`)

State machine, address completeness, PIN mismatch, payment maths (COD / prepaid / partial), eligibility matrix, token versioning (stale, duplicate, expired), Merchant-API client error mapping (429, 5xx, DUPLICATE_ORDER, timeouts → verify), AI-disabled mode (no tools bound), and cross-account isolation in services. Then run typecheck (the existing 48 test-file errors are known), lint and build.

## 10. Delivery in slices (each one shippable and reviewable)

1. Migration + state machine + settings toggles + Merchant API client + "Test Merchant API".
2. Versioned address model + validation + interactive confirmation + reminders.
3. AI extraction tools + draft orders.
4. PostBus sync + manual / automatic fulfillment + polling tracker + notifications.
5. Inbox order card + actions, dashboard metrics, docs.

## Slice 1 — done (code), migration not yet applied

- `supabase/migrations/118_order_shipping_automation.sql`: settings and Merchant API columns on `postbus_integrations`, sub-statuses on `whatsapp_commerce_orders` (NULL for Meta-cart rows), and the `commerce_order_addresses`, `commerce_order_events`, `postbus_order_operations` and `commerce_order_reminders` tables with RLS.
- `src/lib/orders/state.ts`: transition tables, `deriveOrderStage` (20 stages), `canEditAddress`, `paymentRequirementMet`.
- `src/lib/orders/payment.ts`: COD / prepaid / partial maths in paise, with a fixed advance.
- `src/lib/orders/settings.ts`: the 8 toggles (default OFF), reminders, package defaults, service, pickup and advance. Strict PUT validation. Sync and auto-fulfillment need a Merchant API key.
- `src/lib/postbus/merchant-client.ts`: typed Merchant API v1 client (Idempotency-Key, 429 Retry-After, timeouts, write failures → `uncertain`, no redirects, HTTPS public hosts only).
- `GET/PUT /api/postbus/order-automation` (members read, admins write; the key is never returned) and `POST /api/postbus/order-automation/test` (`GET /me`, records scopes).
- Settings → Integrations → PostBus dialog: new "Order & Shipping Automation" section (en/ko).

### Configuration
1. Apply migration 118 to the database.
2. In PostBus → Developer, create a `pb_live_` key with `orders:read orders:write shipments:read shipments:book tracking:read`. The PostBus org must be on the Merchant API allowlist.
3. In Vachat, go to Settings → Integrations → PostBus → Order & Shipping Automation. Paste the key, leave the base URL empty to use `https://www.postbus.in/api/merchant/v1`, Save, then click Test Merchant API.
4. Set the package defaults, India Post service and pickup before turning on Automatic Fulfillment.

## Slice 2 — done (code)

- `src/lib/orders/address.ts`: structured address, Indian mobile / PIN normalizers, mandatory fields, India Post limits (3–80 chars per line, ≤240 combined; mirrors PostBus `modules/india-post/spec.ts`), PostBus `line1`/`line2` mapping, address-book mapping.
- `src/lib/orders/pin-validate.ts`: compares an address with India Post directory offices (state codes and aliases, city/district/post office). With **no lookup wired yet** (PostBus endpoint pending), PIN Validation ON → `validation_required` and OFF → format-only `valid`. It never claims a PIN is verified.
- `src/lib/orders/confirm-message.ts`: reply ids `wac_oa:<ok|edit>:<random token>`, copy in en/ml/ta/hi (button titles ≤ 20 chars), template params, and STOP opt-out detection.
- `src/lib/orders/confirm.ts`:
  - `recordAddressVersion` validates, versions, supersedes older versions, and holds ready-to-ship orders when the address changes.
  - `requestAddressConfirmation` sends an interactive message inside the 24-hour window or the mapped template outside it (otherwise the order holds with `confirmation_template_missing`). Each send rotates the token and schedules reminders.
  - `handleOrderAddressReply` resolves the token per workspace and checks the conversation or contact. Confirm uses a conditional update (duplicates are no-ops), saves to the address book when allowed, and stops reminders. Edit supersedes the version, holds the shipment, and asks what to change. Both are refused after booking, and every outcome is audited without PII.
- `src/lib/orders/reminders.ts`: drained every minute by `/api/automations/cron`. Each reminder is claimed before sending, re-sends the same token, and is cancelled on confirm, edit, resend, toggle off, no template outside the window, or STOP.
- `src/lib/inbox/inbound-fanout.ts`: routes `wac_oa:` taps (the webhook HMAC check and wamid de-dupe already run upstream) and STOP messages.
- Settings: new **confirmation template** and **reminder template** pickers (approved templates only).

Not in this slice: the AI calling these services (slice 3), PostBus sync and booking (slice 4), and the inbox buttons (slice 5). Opt-out cancels pending reminders but isn't yet stored as a contact-level preference for future orders.

## Slice 3 — done (code)

- `src/lib/orders/draft.ts`: catalog-resolved draft orders. Product, variant, and unit price come only from the catalog (`lookupCatalogProduct`, which is scoped to the workspace). An ambiguous variant returns `variant_required` with the options; a missing price leaves the item unresolved and is never guessed. Drafts use legacy `status = 'automation'` (so the Meta-cart checkout never sees them), `source = 'ai_detected'`, references `VC-XXXXXXXXXX`, and at most 5 open drafts per chat. Editing items resets the summary.
- Confirmation guard (`confirmOrderFromCustomer`): an order is confirmed only if (1) the backend recorded the summary (`confirmation_requested_at`) **before** this AI turn began, (2) the customer's own current message is an explicit yes (narrow en/ml/ta/hi regex; "yes but…" is rejected), and (3) a payment mode is set. The model's opinion is not an input.
- `src/lib/orders/ai-tools.ts`: `get_active_orders` (with saved-address summaries), `record_order_details`, `request_order_confirmation`, `confirm_order`, `record_address_fields`, and `get_order_status`. Tools are bound only when Auto Order Detection or AI Address Collection is on. The address tool merges with the current version or a chosen saved address, reports only the fields still missing, prefills the mobile from WhatsApp only when the customer says so, and sends the Confirm/Edit message only for a confirmed order with a valid address. Results never include credentials or full mobiles.
- `src/lib/ai/auto-reply.ts`: order tools are merged with the catalog tools, and strict order rules are appended to the prompt (also on the full-agent retry): no fabricated prices, payments, or shipments; no confirmation on the customer's behalf; don't re-ask known fields; reply in the customer's language.
- Migration 118 amended: `confirmation_requested_at` and legacy status `automation`.

Known limits: payment is a stated preference only (`prepaid`/`partial` stay `pending` until a trusted payment event exists); the PIN directory is still pending (PIN Validation ON → `pending_review`).

## Slice 4 — done (code)

- `src/lib/orders/fulfillment.ts`:
  - **Eligibility** (`syncBlockers`, `bookingBlockers`): confirmed order, customer-confirmed address (or valid, when Customer Address Confirmation is off), payment requirement met from the trusted payment status, line items present. Booking also needs the PostBus copy to have the current address version. Automatic booking needs package weight and dimensions, India Post service and pickup; manual booking needs at least a weight (settings default or the merchant's override).
  - **Operations queue** (`postbus_order_operations`, drained by the every-minute cron): idempotency keys `vachat:{create|book}:{order}:{generation}` / `vachat:patch:{order}:{address}:{generation}`. The generation changes only after a *definite* failure; timeouts and 5xx keep the same key. Each operation is claimed with a conditional update; a worker that dies mid-call leaves it `running`, and after 10 minutes it becomes `uncertain`.
  - **Backoff:** 1 m, 5 m, 15 m, 1 h, 3 h, 6 h, honouring `Retry-After` on 429; 8 attempts at most.
  - **Verify before re-booking:** an uncertain booking calls `GET /orders/{id}` first. BOOKED or later → done; PROCESSING → wait; FAILED → booking failed; only IMPORTED/READY re-sends, with the same key. If PostBus can't be reached for all attempts, the order holds with `booking_outcome_unknown` for the merchant to check — never re-booked blind.
  - **Auto sync** picks up only `not_synced` orders. A definite failure (validation, auth, duplicate) waits for a manual Sync, which uses a new key.
  - **Address change after sync:** the order holds; once the new address is confirmed, `PATCH /orders/{id}` sends it and the order returns to Ready to Ship.
  - **Tracking poller:** `GET /orders?updated_since=cursor` per workspace, at most every 5 minutes. A failed poll keeps the cursor. PostBus statuses move fulfillment only along allowed transitions (skipped BOOKED is stepped through). The AWB, tracking URL and booked/delivered times come only from PostBus. A PostBus order id is looked up within the workspace only.
- `POST /api/commerce/orders/[orderId]/postbus` with `{action: sync | book | refresh, package?}`: agent+ for sync and refresh, admin+ for book. Responses carry status and blocker names only.
- Migration 118 amended: `postbus_synced_address_id`, `postbus_order_operations.request`, `postbus_integrations.order_sync_cursor` / `order_sync_polled_at`.

Known limits: NDR / RTO / out-for-delivery are never set (the PostBus order enum has no such statuses; see blocker 6). The PostBus push to `/api/postbus/notifications` carries no order id, so the Tracking Notifications toggle can't yet filter pushes per AI order — PostBus remains the only sender (Decision B).

## Slice 5 — done (code)

- **Inbox order card** (`src/components/inbox/order-panel.tsx`, mounted in `contact-sidebar.tsx` for WhatsApp chats): per order — reference, stage (one of the 20), items and total, payment mode and status, current address with its status and version, PostBus sync status and order number, AWB, hold reason, and the 9 actions:
  - **Create Order** (agent+): catalog handle / SKU + quantity + payment mode; prices come from the catalog, and the merchant creating it counts as the confirmation.
  - **Request Address** (agent+): localized text (en/ml/ta/hi), only inside the 24-hour window.
  - **Edit Address** (agent+): a new address version from the merchant; the customer must confirm it again; locked after booking.
  - **Request / Resend Confirmation** (agent+): the ✅/✏️ message; each send rotates the token so older buttons go stale.
  - **Sync to PostBus**, **Retry Failed Sync** (agent+), **Book Shipment** (admin+, with an optional package override), **View Tracking** (opens the PostBus tracking link and refreshes status).
  - Which buttons show is decided server-side (`src/lib/orders/order-view.ts`) from the same eligibility rules the background jobs use. PostBus buttons appear only after the Merchant API key passed its test.
- **APIs:** `GET/POST /api/commerce/orders`, `POST /api/commerce/orders/[orderId]/actions`, plus slice 4's `/postbus`. Reads use the RLS-scoped client; writes always filter by the caller's workspace; every merchant action is audited with the acting user.
- **Dashboard** (`src/components/dashboard/orders-shipping-section.tsx`): "Orders & Shipping" with a 7 / 30 / 90-day filter — detected and confirmed orders, pending and confirmed addresses, synced to PostBus, automatic vs manual bookings, failed bookings, delivered, NDR, RTO, address-confirmation rate and average confirmation time. Backed by `order_automation_metrics(account, from, to)` (SECURITY INVOKER, so RLS still applies). Hidden for workspaces with no automation orders in 90 days.
- Strings in `Inbox.orders` and `Dashboard.orders` (en, ko).

Known limits: average confirmation time is measured from the *latest* send (a resend restarts the clock). NDR / RTO stay 0 until PostBus exposes them (blocker 6).

## Status after slice 5 — what's left outside this code

1. **Apply migration 118** to the database (not applied anywhere yet), then run `supabase/ci/verify-schema.sql`.
2. **PostBus PIN-directory endpoint** (Decision A, PostBus repo). Until it exists, PIN Validation ON keeps addresses at "needs check".
3. **Settings per workspace:** paste and test the Merchant API key (scopes `orders:read/write`, `shipments:read/book`, `tracking:read`); map approved confirmation / reminder templates; set package defaults, service and pickup before enabling Automatic Fulfillment.
4. **Live check** of the inbox card and dashboard against a database with migration 118 and a real PostBus sandbox key.

## Decisions (answered 2026-12-03)

- **A → PostBus endpoint.** Add a key-authenticated `GET /pincode/{pin}` to the PostBus Merchant API (PostBus repo, reusing `lib/india-post/pincode-directory`). Until it ships, Vachat checks only the PIN format and mandatory fields, and marks orders "Address Validation Required". It never reports a PIN as validated.
- **B → Keep PostBus push.** PostBus stays the only sender of booked / tracking WhatsApp messages. Vachat polls the Merchant API only to update order state in the inbox and dashboard. The "Tracking Notifications" toggle gates whether Vachat accepts those pushes for AI orders.
- **C → Inferred continuation:** address collection → PIN validation → address confirmation (buttons) → payment → PostBus sync → manual / automatic booking → tracking notifications → delivered / NDR / RTO.
- **D → Fixed advance amount** (₹, per workspace). COD remainder = total − captured advance, never below 0.

## Original open questions

- **A. PIN validation source:** (1) add a key-authenticated `GET /pincode/{pin}` to the PostBus Merchant API (a change in the PostBus repo, reusing `pincode-directory`). *Recommended.* (2) Call the public India Post directory API (`api.postalpincode.in`) from the Vachat backend.
- **B. Tracking messages:** PostBus already pushes booked / in_transit / delivered WhatsApp templates through `/api/postbus/notifications`. Either keep that as the only sender (*recommended*, so the new "Tracking Notifications" toggle drives it for AI orders), or have Vachat send them from polling and suppress PostBus's push for Vachat-sourced orders.
- **C. Rest of the final workflow** after "Address Collection".
- **D. Partial prepaid policy:** fixed advance amount, % of total, or merchant-set per order?
