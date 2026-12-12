# WhatsApp Cloud API: account model and PIN deprecation

How Vachat handles Meta's account-model evolution (Phase 1) and the phased
deprecation of the Cloud API two-step verification PIN. Sources (read
2026-12-12): Meta's *Account model evolution*, *Messaging*, *Two-step
verification*, *Registration* and *Webhooks overview / override* pages.

## What Meta changed (Phase 1, live since Sep 2026)

| Concept | Meaning | In Vachat |
|---|---|---|
| WhatsApp account (WAAC) | Phone-number identity (profile, catalogs). IDs are **not exposed until Phase 2** (H1 2027). | `whatsapp_config.phone_number_id` stays authoritative. `whatsapp_account_id` is reserved and unused. |
| Messaging account | Templates, billing, webhook subscriptions. "Existing WABA IDs … denote Messaging account IDs." One number can have several (one per partner). | `whatsapp_config.waba_id` = the default Messaging account; all of them are listed in `whatsapp_messaging_accounts`. |
| `messaging_account_id` | Optional body param on `POST /{phone_number_id}/messages`. Should be sent whenever the token can send through more than one Messaging account on the number. Required on the newest version in Phase 2 and on all versions in Phase 3. `paid_messaging_account_id` is a deprecated alias (migrate by Dec 31, 2026). | Added automatically to every send when the number has more than one linked Messaging account. Sends are refused when the account is ambiguous. Any legacy `paid_messaging_account_id` is rewritten. |
| Cloud API PIN | For eligible numbers WhatsApp Manager no longer shows a *Two-step verification* tab. `/register` still **requires** a 6-digit `pin`, but Meta does not validate it. | The admin states whether the tab is shown; see below. |

Phone-number-ID endpoints keep working until Phase 3 (H1 2028). Nothing in
this change replaces them.

## Registration (`POST /{phone_number_id}/register`)

**There is no documented API signal for PIN eligibility.** `GET
/{phone_number_id}` has no such field. The only documented signal is whether
the Two-step verification tab appears in WhatsApp Manager. Settings
therefore asks the admin explicitly (`cloud_api_pin_mode`):

- **Tab not shown → `pin_deprecated`.** Vachat sends a freshly generated
  6-digit `pin` parameter. Meta ignores the value. It is never stored or
  logged, and the admin is never asked to create or reset a PIN.
- **Tab shown → `legacy_pin`.** The admin enters the existing PIN. It is used
  once and never stored or logged. Without a PIN Vachat refuses and calls
  nothing.
- **Don't register now.** Saves the credentials only, for example for Meta
  test numbers.
- **Not answered (`unknown`, every existing row).** Saves the credentials and
  does not register. A blank PIN field is never taken to mean "deprecated".

Registration runs only when it is needed: a new or changed number, a number
that was never registered, or an explicit "Register this number again". An
already-registered number is never touched on save.

Meta allows **10 calls per number per 72 hours**; error 133016 blocks the
number for 72 hours. Vachat:

- records each attempt in `registration_attempts`;
- stops locally at 9 attempts;
- stores `registration_blocked_until` when Meta returns 133016;
- never retries automatically.

If a number marked `pin_deprecated` gets a PIN error (133005/133008/133009),
the admin is told the number is not eligible yet and should pick "tab is
shown".

Two-step verification in the WhatsApp / WhatsApp Business phone apps is
unrelated and unchanged; the UI says so.

## Webhooks and routing

- Each `messages` change is resolved by `metadata.phone_number_id`, never by
  "first number under the account". Then `entry[].id` (the Messaging account)
  is checked:
  - **Linked to the number's tenant:** routed.
  - **Linked to a different tenant on this instance:** dropped. This is
    tenant isolation.
  - **Unknown to every tenant** (legacy row with a missing or mistyped WABA
    ID): routed by number, with a warning logged, so working integrations
    keep working.
- Senders are paired with `contacts[]` by `wa_id`/`from` or
  `user_id`/`from_user_id`, not by array index. Customers who send only a
  BSUID (username adopters, no phone) get a contact keyed by
  `contacts.whatsapp_user_id`.
- Signatures (`X-Hub-Signature-256`) are verified as before. Inbound
  duplicates are deduplicated by the `(conversation_id, message_id)` upsert
  (unchanged).
- `last_webhook_at` and `inbound_verified_at` are stamped per number.

## Delivery statuses

Status updates are scoped to the tenant that owns the receiving number
(Meta message IDs are not unique across numbers).

- **Order:** statuses only move forward (sending → sent → delivered → read).
  `failed` is accepted only before delivery, and a late `sent` never
  overwrites `failed`.
- **Atomicity:** each update is conditional on the status that was read.
- **Duplicates:** do not re-notify subscribers.
- **Failures:** `messages.status_error` and
  `broadcast_recipients.error_message` keep a redacted
  `{code, title, message, details}`.
- **Outbound verification:** the first delivered/read receipt stamps
  `outbound_verified_at`.

## Diagnostics (`GET /api/whatsapp/config/verify-registration`, read-only)

Settings shows "Registered with Cloud API" separately from "Inbound verified
in Vachat" and "Outbound delivery verified". The **Verify with Meta** button
checks:

- token validity (error 190);
- `whatsapp_business_messaging` and `whatsapp_business_management`
  permissions;
- that **our** app ID is subscribed on each linked Messaging account (any
  subscribed app no longer counts);
- webhook overrides on the phone number or Messaging account that point
  somewhere else;
- an ambiguous Messaging account;
- registration state and rate-limit blocks;
- "registered and subscribed for over an hour, but no webhook ever received".

It changes nothing on Meta's side.

## Known limitations

1. **PIN eligibility** relies on the admin reading WhatsApp Manager; Meta
   exposes no API field. If an admin wrongly picks "tab not shown" for a
   legacy number, Meta rejects the attempt (133005) and the UI explains.
   One attempt is spent against the 10/72h budget.
2. **"PIN not reset" response:** Meta says re-registering a shared,
   pre-registered number returns "an API response clearly denoting when the
   PIN is not reset", but documents no field name. Vachat does not parse it.
3. **Inbound split across Messaging accounts:** Meta does not document how
   inbound `messages` are split between several Messaging accounts on one
   number. Vachat routes by `phone_number_id` within the owning tenant.
4. **One tenant per number:** `UNIQUE(phone_number_id)` and
   `UNIQUE(account_id)` stay in place. Two numbers under one Messaging
   account must belong to two Vachat accounts (tenants), which is how the
   two production numbers are expected to be set up.
5. **Sending to BSUID-only customers** (no phone) is not implemented. Their
   inbound messages are stored, but replies need a phone number.
6. **Webhook ACK timing** is unchanged: processing finishes before the 200
   is returned, because self-hosted proxies drop `after()` work. Very large
   batches could approach Meta's timeout.
7. **The migration was not executed locally** (no Docker/Postgres on the
   build machine). CI (`.github/workflows/migrations.yml`) replays it on a
   clean database.

## Staging verification checklist (both numbers)

Use a staging Vachat with two tenants: **A** = +91 88912 45100 (no
Two-step verification tab) and **B** = +91 91431 47100. Both are on the same
Messaging account. Use test handsets, not customers.

1. Apply migration 118 to staging. Confirm `whatsapp_messaging_accounts` has
   one default row per existing number and that `waba_id` is unchanged.
2. **Tenant A → Settings → WhatsApp.** Choose "No Two-step verification tab
   is shown" and save. Expect `registered: true` and no PIN prompt.
   - If A was already registered, expect **no** `/register` call. Check the
     server logs for `/register` and look at `registration_attempts`.
3. **Tenant B.** Check WhatsApp Manager:
   - If the tab is shown, choose "tab is shown" and enter the existing PIN.
   - Otherwise do the same as step 2.
4. Click **Verify with Meta** for each tenant. Expect token OK, permissions
   OK, "app subscribed" on the shared Messaging account, no webhook
   override, and not ambiguous.
5. **Inbound.** Send "A-1" from handset X to number A, and "B-1" from handset
   Y to number B.
   - A's inbox shows only "A-1"; B's inbox shows only "B-1".
   - `inbound_verified_at` is set on both rows.
6. **Cross-message.** Handset X messages number B. The conversation appears
   in tenant B only, and tenant A gets no new conversation.
7. **Outbound.** Reply from A's inbox to X and from B's inbox to Y.
   - X receives the reply from number A; Y receives it from number B.
   - The server request log shows `/{PN_A}/messages` and `/{PN_B}/messages`,
     with no `messaging_account_id` while each number has a single
     Messaging account.
8. **Delivery receipts.** Each sent message moves to delivered, then read, in
   its own inbox only. `outbound_verified_at` is set per number.
   - Replaying a captured status webhook (signed with the staging secret)
     changes nothing and does not trigger a second `message.status_updated`.
9. **Failure detail.** Send to an invalid or unreachable number. Expect the
   status to be failed and `messages.status_error` to show the Meta code and
   title, with no token in it.
10. **Multiple Messaging accounts** (only if a second partner account exists
    for a number). Link it under Messaging accounts.
    - Sends now include `messaging_account_id` = the default.
    - Remove the default: sending pauses with the "choose a Messaging
      account" message.
11. **Signature.** POST a webhook with a wrong signature. Expect 401 and
    nothing stored.

## Deployment

1. **Merge.** Deploy the app and the migration together. The app tolerates
   the migration lagging: it writes migration-118 columns separately and
   falls back when they are missing.
2. **Migrate.** Apply `supabase/migrations/118_whatsapp_account_model.sql`
   (idempotent, additive; it backfills `whatsapp_messaging_accounts` from
   `waba_id`).
3. **Restart.** Restart the web app and the worker (`pm2` / container).
   Routing caches expire after 60 s.
4. **Tell admins.** Existing numbers stay registered. Admins only need to
   answer the Two-step verification question when a number is (re)connected.
5. **Monitor.** For 24 hours watch the logs for these strings:
   - `[webhook] change not routed:`
   - `Messaging account not linked`
   - `[status] … failed`
   - `/register failed`

## Rollback

- **App:** redeploy the previous build. It ignores the new columns and table.
  Do this first.
- **Schema (only if needed):** run the `DROP` statements in the header of
  migration 118. No other object depends on them.
  - Data lost: Messaging-account links beyond `waba_id`, PIN-mode answers,
    verification timestamps, and status error details. `waba_id`, tokens and
    registrations are untouched.
- **Meta side:** this change makes no lasting changes on Meta's side.
  Subscriptions and registrations made through Settings are the same calls
  as before.
