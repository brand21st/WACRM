# Vachat × Engage OS — Phase 01 System Audit

**Status:** read-only audit. No production code, live Flows, Meta templates, or migrations were changed.  
**Product:** Vachat (this repository, package `wacrm` v0.8.0).  
**Date:** 2026-12-13.  
**First production campaign (Engage OS, not Vachat):** Sulthan Bathery Festival 2027 — treated as a *use case*, not as a product fork.

Classification used throughout:

| Label | Meaning |
| --- | --- |
| **Existing** | Production path exists and matches the requested capability |
| **Partial** | Subset, different product, or needs hardening |
| **Missing** | Not implemented |
| **Blocked** | Constrained by Meta / provider policy, not by Vachat code |

---

## 0. Executive summary

Vachat is a **self-hosted WhatsApp CRM**: Next.js App Router UI + Route Handlers, **Supabase Postgres** (auth, RLS, storage, realtime), **BullMQ/Redis** workers, **Meta Cloud API v21.0**. Tenancy is **`accounts`** (one WhatsApp number per account historically; messaging-account rows added in migration 118).

**Two different “Flows” exist.** Almost all of `src/lib/flows` is Vachat’s **in-app conversational graph** (interactive buttons/lists/text). It is **not** Meta’s **WhatsApp Flows** product (Flow JSON, `flow_token`, encrypted data exchange). Meta FLOW template buttons are explicitly dropped on template sync.

Engage OS already has a **thin, campaign-specific stub**:

- Settings card `engage-os` (`src/lib/integrations/catalog.ts`)
- Table `engage_connections` (one webhook URL + encrypted secret per account)
- Talent registration **Flow template** with **hardcoded** challenge list and `campaign_code: "BF2027"`
- HMAC POST of a canonical JSON body when the `http_fetch` node runs (`source: "whatsapp_flow"` is a label, not Meta Flows)

That stub is **not** a reusable external-application layer. Public REST (`/api/v1`) can send messages and register outbound webhooks, but has **no** Flows API, **no** template list, **no** idempotency keys on send, **no** durable webhook outbox, **no** message sequences.

**Recommended direction (awaiting approval):** extend the existing public API, webhook, API-key, PostBus, and Flows engines — do not build a parallel “Engage-only” stack. Do **not** implement Meta WhatsApp Flows unless product explicitly accepts the Meta crypto/endpoint work; the festival journey can ship on Vachat Flows + templates today.

---

## 1. Architecture (verified)

`AGENTS.md` still describes **InsForge**. Runtime code uses **Supabase** (`@supabase/ssr`, `@supabase/supabase-js`). There is **no** `@insforge/sdk` and no `.insforge/project.json`. Treat InsForge as documentation drift.

### 1.1 Topology

| Area | Path | Role |
| --- | --- | --- |
| Web app | repo root, `src/app` | Dashboard + API |
| Worker | `src/worker.ts` | BullMQ processors |
| Mobile | `vachat-app/` (Expo), `mobile/` (Flutter) | Agent clients |
| MCP | `mcp-server/` | Calls `/api/v1` |
| DB | `supabase/migrations/` (~120 SQL files) | Postgres via hosted Supabase |
| Deploy | `Dockerfile`, `docker-compose.yml`, `docs/coolify.md` | nginx + app (PM2: Next + worker) + Redis |

### 1.2 Frontend

- Next.js **16**, React **19**, App Router, TypeScript
- Route groups: `(dashboard)`, `(auth)`, `(marketing)`, `(legal)`, `(super-admin)`
- UI: Tailwind v4, shadcn (`components.json`), `@base-ui/react`, lucide
- Flows canvas: `@xyflow/react`
- Inbox realtime: `src/hooks/use-realtime.ts` (Supabase Realtime)
- i18n: next-intl (`messages/`)
- Host routing: `src/middleware.ts`

### 1.3 Backend

- Next.js Route Handlers under `src/app/api/**/route.ts` (~173 routes)
- Domain libraries under `src/lib/**` — **no ORM** (Supabase query builder + SQL)
- Session auth: cookies + RLS (`src/lib/supabase/server.ts`, `src/lib/auth/account.ts`)
- Machine auth: API keys (`src/lib/auth/api-context.ts`)
- Webhooks / cron: listed in `PUBLIC_API_PREFIXES` in `src/middleware.ts`

### 1.4 Auth, tenants, secrets

| Mechanism | Evidence |
| --- | --- |
| Humans | Supabase Auth, `@supabase/ssr`, `src/middleware.ts` |
| Mobile | Bearer JWT → `supabase.auth.getUser` |
| Dashboard RBAC | `owner` > `admin` > `agent` > `viewer` (`src/lib/auth/roles.ts`) |
| Public API | `Authorization: Bearer wacrm_live_…`, SHA-256 in `api_keys` (`026_api_keys.sql`) |
| Super-admin | `user.app_metadata.is_platform_admin` |
| Token at rest | AES-256-GCM `ENCRYPTION_KEY` (`src/lib/whatsapp/encryption.ts`) |

**Tenant = `accounts`.** Domain tables use `account_id` + RLS `is_account_member`. One `whatsapp_config` row per account (`UNIQUE(account_id)`). API keys and outbound webhooks are **account-scoped**, not user-scoped.

### 1.5 WhatsApp / Meta

| Concern | Files |
| --- | --- |
| Graph client | `src/lib/whatsapp/meta-api.ts` (Graph **v21.0**) |
| Send core | `src/lib/whatsapp/send-message.ts` |
| Inbound webhook | `src/app/api/whatsapp/webhook/route.ts` + `after()` |
| Signature | `src/lib/whatsapp/webhook-signature.ts` |
| Routing / messaging accounts | `webhook-routing.ts`, `send-routing.ts`, migration `118_whatsapp_account_model.sql` |
| Templates | `submit-template-for-account.ts`, `template-send-builder.ts`, `template-webhook.ts` |
| Embedded signup / coexistence | `src/lib/whatsapp/coexistence/`, `/api/whatsapp/embedded-signup` |
| Pages/IG (separate channel) | `src/lib/meta/*`, `/api/meta/webhook` |

### 1.6 Redis / BullMQ

Queue names (`src/lib/queue/names.ts`): `ai-chat-reply`, `ai-voice-inbound`, `call-recording`, `knowledge-scrape`, `catalog-meta-sync`, `catalog-embed`, `ai-conversation-follow-up`, `whatsapp-history-import`, plus learning queues.

**There is no queue for outbound partner webhooks, message sequences, or Flow event delivery.** Worker groups: `all` | `customer` | `learning`. HTTP crons remain as fallbacks when Redis is down.

### 1.7 Environment (keys only)

Primary template: `.env.local.example`.

Required: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `ENCRYPTION_KEY`, `META_APP_SECRET`.

Important optional: `REDIS_URL`, `WHATSAPP_WEBHOOK_VERIFY_TOKEN`, `META_APP_ID`, `AUTOMATION_CRON_SECRET`, Razorpay, FCM, Google Sheets OAuth.

### 1.8 Logging / monitoring

No central logger, no Sentry/PostHog in app code. `GET /api/health` is liveness-only. Queue heartbeats in Redis. Client: Clarity + GA4. CSP report-only in `next.config.ts`.

### 1.9 Current architecture diagram

```mermaid
flowchart TB
  subgraph clients [Clients]
    Web[Dashboard App Router]
    Mobile[Expo / Flutter]
    Partner[Public API /api/v1]
    EngageStub[Engage OS webhook]
  end

  subgraph edge [Coolify]
    Nginx[nginx]
    PM2[PM2: Next + worker]
    Redis[(Redis BullMQ)]
  end

  subgraph data [Supabase]
    PG[(Postgres + RLS)]
    Auth[Auth]
    Storage[chat-media / flow-media]
    RT[Realtime]
  end

  Meta[Meta Cloud API + webhooks]

  Web --> Nginx --> PM2
  Mobile --> Nginx
  Partner --> Nginx
  Meta -->|POST /api/whatsapp/webhook| Nginx
  PM2 --> PG
  PM2 --> Redis
  PM2 -->|Graph v21| Meta
  PM2 -->|HMAC POST talent payload| EngageStub
  Web --> RT
  PM2 --> Storage
```

---

## 2. Capability matrix — platform

| Feature | Existing | Partial | Missing | File reference | Required action |
| --- | --- | --- | --- | --- | --- |
| Next.js dashboard | Existing | | | `src/app/(dashboard)` | Reuse; add Integrations pages |
| Multi-tenant accounts + RLS | Existing | | | `017_account_sharing.sql`, `src/lib/auth/account.ts` | Keep; never skip `account_id` |
| WhatsApp Cloud API send | Existing | | | `src/lib/whatsapp/meta-api.ts`, `send-message.ts` | Reuse for Engage sends |
| Phone / WABA config | Existing | | | `whatsapp_config`, migration 118 | Map integrations to this number |
| Messaging accounts | Existing | Partial (Flows ignore routing) | | `messaging-accounts.ts`, `flows/meta-send.ts` | Pass `messagingAccountId` from Flows |
| Inbound Meta webhook | Existing | | | `src/app/api/whatsapp/webhook/route.ts` | Fast persist; fan-out already `after()` |
| Public API `/api/v1` | Existing | | | `docs/public-api.md`, `src/app/api/v1/*` | **Extend** rather than `/api/v1/integrations/*` duplicate |
| API keys + scopes | Existing | | | `026_api_keys.sql`, `src/lib/api-keys/scopes.ts` | Add scopes (`templates:read`, `flows:read`, …) |
| Outbound webhooks HMAC + SSRF | Existing | Partial (no retry queue) | | `src/lib/webhooks/deliver.ts`, `ssrf.ts`, `028_webhook_endpoints.sql` | Outbox + BullMQ |
| Settings → Integrations catalog | Existing | | | `src/lib/integrations/catalog.ts` | Add generic “external app” or deepen Engage card |
| Engage OS connection | Partial | | | `119_engage_connections.sql`, `/api/engage/config` | Replace one-URL stub with reusable integration records |
| Redis / BullMQ | Existing | | | `src/worker.ts`, `src/lib/queue/` | New queues: webhooks, sequences |
| Rate limit | | Partial (in-memory) | | `src/lib/rate-limit.ts` | Redis limiter for festival burst |
| Structured logging / APM | | | Missing | console only | Add before load tests |
| ORM / generated DB types | | | Missing | hand types in `src/types` | Optional |
| InsForge backend | | | Missing | `AGENTS.md` drift | Ignore for this work |

---

## 3. WhatsApp Flows audit (critical)

### 3.1 Product mismatch

| Product | In Vachat? |
| --- | --- |
| **Vachat Flows** — node graph, interactive messages, `flow_runs` | **Yes** |
| **Meta WhatsApp Flows** — Flow JSON, `flow_token`, encrypted data-exchange, dynamic screens | **No** |

Evidence:

- No `flow_token` in the repository.
- Template sync comment: FLOW buttons out of scope (`src/app/api/whatsapp/templates/sync/route.ts`).
- `nfm_reply` is handled only for **commerce `address_message`** (`webhook/route.ts`), not generic Flow completions.
- `source: "whatsapp_flow"` in `src/lib/flows/http-fetch.ts` is a payload label.

### 3.2 Vachat Flows capabilities

| Feature | Status | Evidence | Notes |
| --- | --- | --- | --- |
| Create / edit Flows | Existing | `/api/flows`, `/api/flows/[id]`, `flow-builder.tsx` | |
| Publish | Partial | `POST /api/flows/[id]/activate` sets `status=active` | Not Meta publish |
| Flow JSON (Meta) | Missing | — | Blocked until Meta Flows are built |
| Graph JSONB | Existing | `flow_nodes.config` (`010_flows.sql`) | |
| Dynamic Meta screens | Missing | Engine walks a static graph (`engine.ts` `advanceFromNodeKey`) | Dynamic challenges must come from HTTP fetch *before* list node, or a new node |
| Interactive buttons | Existing | `send_buttons` → `sendInteractiveButtons` | Max 3 buttons (Meta) |
| Interactive lists | Existing | `send_list` | One pick per step |
| Flow buttons (Meta CTA) | Missing | — | |
| Flow token | Missing | — | |
| Encrypted data exchange | Missing | — | |
| Data-exchange endpoint | Missing | — | |
| Completion webhooks (Meta) | Missing | — | |
| Run storage | Partial | `flow_runs.vars`, `flow_run_events` | Not a partner-facing submission store |
| Sender ID | Partial | Phone from contact (`contactPhone`); not user-typed | Correct for Engage; Flows send path does not use messaging-account routing |
| Runtime input validation | Partial | `collect_input` accepts any non-empty text; regex unused | Harden for names / consent |
| External HTTP | Partial | `http_fetch` + Engage talent mode | One retry on 5xx, 12s timeout, **sync on the inbound path** |
| Dynamic challenge list | Partial | Hardcoded `CHALLENGE_ROWS` in `templates.ts` | **Must not ship festival as-is** |
| Multi-select | Partial | `append_var` + “Add another” loop | No native multi-select widget |
| Conditional screens | Partial | `condition` nodes | Graph branching only |
| Consent | Partial | I agree button; payload always `consent: true` at submit | Bind to the agree tap |
| Versioning | Missing | PUT delete+insert nodes | |
| External read of submissions | Partial | Engage POST only; `GET /api/flows/[id]/runs` is session UI; public API roadmap lists Flows as unscheduled | |

### 3.3 Existing talent registration journey (evidence)

Template `talent_registration` in `src/lib/flows/templates.ts`:

1. Keywords `register` / `challenge`
2. Register Now button
3. Collect name → `vars.name`
4. List of **hardcoded** challenge IDs (`DANCE`, `SING`, …)
5. Add another / continue
6. Terms buttons
7. `http_fetch` `mode: talent_registration`, `campaign_code: "BF2027"`
8. POST to `engage_connections.webhook_url`

Canonical body (`canonicalTalentRegistration`):

```json
{
  "provider_event_id": "<flow_run.id>",
  "campaign_code": "BF2027",
  "participant_name": "…",
  "whatsapp_number": "<from contact>",
  "challenge_codes": ["DANCE"],
  "consent": true,
  "consent_at": "ISO-8601",
  "source": "whatsapp_flow"
}
```

Signature: `engage-signature: t=<unix>,v1=<HMAC-SHA256(secret, t.body)>` — same construction as public webhooks (`src/lib/webhooks/sign.ts`).

**Gaps vs requested `flow.submitted` contract:** no `event_id` separate from run id, no `schema_version`, no `workspace_id`/`integration_id`/`flow_id`/`flow_token`, no `campaign_reference` UUID, no durable outbox, replay = Meta webhook replay (run id is stable; Engage must dedupe `provider_event_id`). If Engage is down, `http_fetch` **fails the node** (user-facing error path exists) but there is **no later replay** of the accepted run.

---

## 4. Messaging audit

| Feature | Status | File reference | Required action |
| --- | --- | --- | --- |
| Text | Existing | `sendTextMessage`, `POST /api/v1/messages` | Reuse |
| Approved templates + body vars | Existing | `sendTemplateMessage`, `template-send-builder.ts` | Reuse; validate mapping before queue |
| Header / button params | Existing (dashboard/v1 with structured `params`) | `template-send-builder.ts` | Automations path is weaker (params only) |
| Interactive buttons | Existing | `interactive.ts`, `meta-api.ts` | Reuse for Register Now |
| List messages | Existing | same | Challenge picker |
| Meta Flow messages | Missing | template sync drops FLOW | Product decision |
| Image | Existing | `sendMediaMessage` kind `image`, URL `link` | PNG overlay **as image** is the supported path |
| Document | Existing | kind `document` + `filename` | PDF / Office only per Meta |
| **PNG as document** | **Blocked** | Meta [Supported media types](https://developers.facebook.com/documentation/business-messaging/whatsapp/business-phone-numbers/media/) | Document MIME list: txt, xls(x), doc(x), ppt(x), **pdf**. **No `image/png` as document.** PNG is **Image**: JPEG/PNG/WebP, **5 MB**, 8-bit RGB or RGBA. Do **not** convert overlay to JPEG. Options: (1) `type: image` PNG URL; (2) PDF document wrapping the PNG (loses “file is a PNG”); (3) host PNG + send link in a template. |
| Media upload to Meta (`POST /{phone}/media`) | Partial | Resumable upload for **template creation** only | Add send-time upload if URL fetch is unreliable |
| Media IDs inbound | Existing | `getMediaUrl`, `/api/whatsapp/media/[mediaId]` | |
| URL-based outbound media | Existing | `sendMediaMessage` requires public HTTPS `link` | Engage overlay URL must be public or Vachat-hosted |
| Document-header templates | Existing | `buildHeaderComponent` document | |
| Schedule 1:1 | Partial | Broadcast schedule + automation `wait` | Sequence API needed |
| Sequencing | Partial | Broadcast batches; Flow reply-driven; no ordered 1:1 sequence with per-item status | New |
| Delivery / read / failed status | Existing | `status-update.ts`, webhook `message.status_updated` | Map to Engage events |
| Failed 1:1 retry | Partial | Broadcast resume + 429 batch; inbox/API no resend | Sequence retry policy |
| 24h customer window | Partial | Tracked (`098_conversation_service_window.sql`, `session-window.ts`); **UI only** | Enforce on API: session text vs template |
| Idempotency on send | Partial | PostBus `external_ref`; inbound Meta upsert; **not** `/api/v1/messages` | Add `Idempotency-Key` / `external_ref` |
| Rate limit / Meta throttle | Partial | In-memory 120/min per API key; broadcast pacing | Redis + per-phone Cloud API budget |

**PNG overlay conclusion (Meta, 2026 docs):** sending `BatheryFestival2027_DanceChallenge_Overlay.png` as a **document** is **not a supported Cloud API type**. Sending it as an **image** (`image/png`, ≤5 MB, RGBA allowed) is supported. WhatsApp clients may still display/compress images; transparency is allowed at upload but **not guaranteed** in every client. Do not silently JPEG-encode. Festival ops should treat “downloadable original PNG” as **best-effort via image message + filename is not available on images** (filename only on documents). If a true downloadable file is required, wrap in **PDF** (`application/pdf`) without rasterizing to JPEG.

---

## 5. Existing API inventory (partner-relevant)

### 5.1 Public API (`/api/v1`) — reuse first

| Method | Path | Scope | Notes |
| --- | --- | --- | --- |
| GET | `/api/v1/me` | (none) | Health-ish; account + scopes |
| POST | `/api/v1/messages` | `messages:send` | text / template / media URL / interactive_payload; **no GET by id** |
| GET | `/api/v1/conversations/{id}/messages` | `messages:read` | Status polling |
| GET/POST | `/api/v1/contacts` | read/write | |
| GET/PATCH | `/api/v1/contacts/{id}` | | |
| GET | `/api/v1/conversations` | `conversations:read` | |
| POST/GET | `/api/v1/broadcasts` | `broadcasts:send` | Not a 1:1 sequence |
| CRUD | `/api/v1/webhooks` | `webhooks:manage` | HMAC, SSRF, auto-disable after 15 failures |

**Not present (proposed Engage table vs reality):** `/api/v1/integrations/*`, flows list/send, templates list, media upload, batch sequence, webhook test, message GET by id.

### 5.2 Dashboard / internal

| Path | Role |
| --- | --- |
| `/api/whatsapp/send` | Session agent send |
| `/api/whatsapp/templates/*` | Submit / sync (session) |
| `/api/flows*` | Flow CRUD / activate / runs |
| `/api/engage/config` | Engage webhook URL |
| `/api/postbus/notifications` | **Pattern to copy:** `external_ref` idempotency |

### 5.3 Outbound webhook events today

`message.received` | `message.status_updated` | `conversation.created`

Missing vs requested: `flow.submitted`, `message.queued` / `sent` / `delivered` / `read` / `failed` as separate types (status is one event), `template.status_changed`, `integration.connected` / `disconnected`.

---

## 6. Database entities (relevant)

```mermaid
erDiagram
  accounts ||--o| whatsapp_config : has
  accounts ||--o{ whatsapp_messaging_accounts : has
  accounts ||--o{ api_keys : has
  accounts ||--o{ webhook_endpoints : has
  accounts ||--o| engage_connections : has
  accounts ||--o{ flows : has
  flows ||--o{ flow_nodes : contains
  flows ||--o{ flow_runs : executes
  flow_runs ||--o{ flow_run_events : logs
  accounts ||--o{ contacts : has
  contacts ||--o{ conversations : has
  conversations ||--o{ messages : has
  accounts ||--o{ message_templates : has
```

| Table | Migration | Role |
| --- | --- | --- |
| `accounts` | 017 | Tenant |
| `whatsapp_config` | 001 + 102 + 117 + 118 | WABA / phone / tokens |
| `whatsapp_messaging_accounts` | 118 | Multi Messaging account |
| `messages` / `conversations` / `contacts` | 001 + 098 + 118 | Inbox |
| `message_templates` | 001 | Meta template mirror |
| `flows` / `flow_nodes` / `flow_runs` / `flow_run_events` | 010 | Conversational Flows |
| `automations*` | 006 | Keyword / wait automations |
| `api_keys` | 026 | Partner auth |
| `webhook_endpoints` | 028 | Outbound HMAC |
| `engage_connections` | 119 | **One** Engage webhook per account |
| PostBus notification tables | 113–116 | External_ref pattern |

**Do not duplicate** messages, contacts, flows, or templates. New tables should hang off `accounts` and *reference* existing rows.

---

## 7. Integration gaps (Engage OS vs Vachat)

| Need | Today | Gap |
| --- | --- | --- |
| Reusable external apps | One `engage_connections` row | Multi-app registry, permissions, phone/flow mapping |
| Dynamic challenges from Engage | Hardcoded in `templates.ts` | Fetch + cache; fail closed if Engage down |
| Versioned `flow.submitted` | Talent JSON, HMAC | Schema version, integration id, durable outbox |
| Engage requests messages | Use `/api/v1/messages` | Sequence, idempotency, campaign/registration refs |
| Overlay PNG document | Media URL document | **Meta blocks PNG documents** |
| Dashboard for partners | Engage dialog (URL + secret) | Credentials, logs, replay, mappings |
| Isolation | Account RLS + API key account_id | Integration-scoped keys; no cross-tenant |
| Festival copy in Vachat | `BF2027` in template | Remove hardcoding; Engage supplies copy via templates |

---

## 8. Security risks

| Risk | Severity | Evidence | Mitigation (later phases) |
| --- | --- | --- | --- |
| Engage POST is best-effort, no outbox | High for registrations | `http_fetch` in engine; webhook `deliver.ts` single attempt | Transactional outbox + queue |
| Duplicate `/api/v1/messages` sends | High | No idempotency key | `external_ref` unique per account (PostBus model) |
| 24h window not enforced server-side | Medium | UI only | Reject session messages when expired; require template |
| In-memory rate limits | Medium | `rate-limit.ts` | Redis |
| Consent always true at submit | Medium | `canonicalTalentRegistration` | Set only after agree node |
| Challenge list hardcoded | Medium | `CHALLENGE_ROWS` | External config |
| SSRF residual DNS rebinding | Low | Documented in `ssrf.ts` | Pin IP if tightening |
| Service-role API client | Accepted | `api-context.ts` | Keep mandatory `account_id` filters + tests |
| Webhook secret stored encrypted, shown once | Existing good | 028 | Same for new integration secrets |
| Flows HMAC vs public webhook header names | Low | `engage-signature` vs `X-Wacrm-Signature` | Unify on public envelope |

---

## 9. Performance bottlenecks

| Bottleneck | Evidence | Festival impact |
| --- | --- | --- |
| `http_fetch` to Engage runs **inside Flow engine** on inbound webhook `after()` | `engine.ts` ~745–776, 12s timeout + one 5xx retry | p95 ack to Meta can suffer; burst 1k concurrent registrations will stall workers |
| Outbound webhooks not queued | `deliver.ts` 5s timeout in `after()` | Lost delivery statuses |
| No Redis cache for Engage challenge catalog | — | Every list render would hit Engage if naively added |
| In-memory rate limit | multi-instance Coolify | Weak under burst |
| N+1 risk | Flow engine loads config per send | Audit queries when adding sequence jobs |
| BullMQ unused for partner I/O | queues are AI/catalog | Need dedicated queues + bounded concurrency per `phone_number_id` |

Engineering **targets** (not measured): Meta webhook persist p95 &lt; 200 ms; cached config p95 &lt; 50 ms; registration event **accept** p95 &lt; 300 ms. Meta send latency is out of process.

---

## 10. Recommended architecture (approval required — not implemented)

### 10.1 Responsibility split (confirm)

**Vachat:** WhatsApp connectivity, Flows (Vachat graph unless Meta Flows is later funded), inbound, templates, outbound send, media, delivery statuses, 24h window, automations.

**Engage OS:** campaigns, challenges, participants, registration numbers, rules, Instagram captions, overlay assets, analytics. **Source of truth for registrations.**

### 10.2 Do not invent a parallel `/api/v1/integrations` tree unless needed

Prefer **extending `/api/v1`** so any campaign platform can integrate:

| Proposed | Adapt to |
| --- | --- |
| Health | `GET /api/v1/me` (+ optional `GET /api/v1/health` with WhatsApp configured flag) |
| Send text/template/document | `POST /api/v1/messages` + `external_ref`, `idempotency_key`, `campaign_ref`, `registration_ref` |
| List templates | **New** `GET /api/v1/templates` (`templates:read`) |
| List / send Flows | **New** `GET /api/v1/flows`, send = interactive payload already on messages **or** Flow trigger API |
| Batch sequence | **New** `POST /api/v1/message-sequences` |
| Message status | `GET /api/v1/messages/{id}` **new** (today: conversation messages list) |
| Media | **New** `POST /api/v1/media` → Storage public URL (Meta link send) |
| Webhooks | Existing `/api/v1/webhooks` + new event types |
| Test webhook | `POST /api/v1/webhooks/{id}/test` |

Keep **generic** `external_integrations` (or evolve `engage_connections`) so Bathery is an Engage *instance*, not a Vachat module.

### 10.3 Registration journey (without Meta Flows)

Reuse Vachat Flow template, but:

1. Replace `CHALLENGE_ROWS` with a `http_fetch` (GET) to Engage **challenge catalog** with Redis TTL; on failure send a user-safe “registration temporarily unavailable”.
2. Persist submission to `integration_webhook_events` (outbox) **before** HTTP to Engage.
3. Worker delivers `flow.submitted` with HMAC, retries, DLQ.
4. Engage creates registration, then calls Vachat sequence API (confirmation, rules, caption, overlay).
5. Each sequence item is a normal `messages` row; statuses fan out as webhook events. Successful items are never resent.

`flow_token` in the suggested payload can be an **opaque Vachat token** (signed run/context) — not Meta’s Flow token — unless Meta Flows are implemented.

### 10.4 Suggested additive schema (backward compatible)

Reuse `api_keys`, `webhook_endpoints`, `messages`, `flows`. Add (names indicative):

- `external_integrations` — app name, account_id, status, permissions[], event types[], rate limits
- `integration_credentials` — hashed keys or pointer to `api_keys`
- `integration_phone_numbers` / `integration_flow_mappings` — FKs to existing WhatsApp/flow ids
- `integration_webhook_events` — outbox (event_id unique, payload jsonb, status)
- `integration_webhook_deliveries` — attempts, response code, for dashboard replay
- `external_message_references` — `(account_id, external_ref)` unique → `messages.id`
- `idempotency_keys` — optional if unique `external_ref` covers send
- `integration_audit_logs`

`engage_connections` can be migrated into `external_integrations` with `provider = 'engage_os'` or kept as a view during transition.

### 10.5 Queues to add (same Redis)

- `integration-webhook-deliver`
- `message-sequence`
- optional `integration-flow-catalog-refresh`

### 10.6 Implementation phases (after approval)

| Phase | Scope | Depends on |
| --- | --- | --- |
| **A** | Schema + outbox + BullMQ webhook delivery; new events including `flow.submitted`; unify HMAC envelope | — |
| **B** | Public API: idempotency, GET message, templates list, media upload, sequence | A |
| **C** | Dynamic catalog in talent Flow; remove `BF2027` / challenge hardcoding; fail closed | A |
| **D** | Dashboard: integration detail, webhook logs, message logs, credential rotation | A–B |
| **E** | Security: Redis rate limit, server-side 24h window, consent binding, tests 1–24 | B–D |
| **F** | Docs pack (ARCHITECTURE, API_REFERENCE, OpenAPI, Postman, clients) | B |
| **G** | Load test 10k registrations / 1k burst; report in TEST_REPORT | E |

**Out of default scope unless explicitly approved:** Meta WhatsApp Flows (RSA data-exchange endpoint, Flow JSON publish, `flow_token`). Estimate: a separate epic.

**Never without explicit approval:** production deploy, live Flow edits, Meta template submit, real participant messages, destructive migrations.

---

## 11. Festival 2027 mapping (configuration, not code)

| Item | Owner | Vachat |
| --- | --- | --- |
| Organizer, dates, official number +91 88912 45100 | Engage / ops | Bind workspace WhatsApp config for that number |
| Challenge categories | Engage catalog API | Flow list node options |
| Confirmation / rules / caption copy | Engage + **approved Meta templates** | `POST /api/v1/messages` type template |
| Overlay PNG | Engage asset URL | Send as **image/png** (or PDF if downloadable file required) |

---

## 12. Audit sign-off

Phase 01 complete. **No application code was modified.** This file is the only new artifact.

**Waiting for approval before Phases 02–12 implementation**, including:

1. Confirm **Vachat Flows + templates** (not Meta WhatsApp Flows) for Bathery 2027.
2. Confirm **extend `/api/v1`** rather than a separate integrations API prefix.
3. Confirm **PNG overlay as image** (Meta limitation) vs PDF wrap.
4. Confirm outbox + BullMQ as the webhook reliability model.
5. Confirm additive migrations on the existing Supabase project (non-destructive).
