# Vachat × Engage OS — Phase 02 checklist

Approved direction: Vachat Flows (buttons, lists, text), extend `/api/v1`, transactional outbox on Redis/BullMQ, additive Supabase migrations. Engage OS owns campaign and registration data. No Meta WhatsApp Flows, NestJS, or InsForge in Vachat.

Do not deploy, edit live Meta templates, send participant messages, or run this migration on production until that step is explicitly approved.

## Stage A — Transactional outbox

- [x] Additive migration `120_integration_outbox.sql` (submissions, outbox, attempts, RLS, service-role functions)
- [x] `engage_connections.id` so an Engage connection has a stable integration id
- [x] Accept a talent-registration Flow submission in Postgres before the node advances
- [x] Stop the synchronous Engage POST inside the Flow runner
- [x] BullMQ queue `integration-webhook-deliver`
- [x] Exponential backoff with full jitter, attempt limit, dead letter
- [x] Claim token so two workers cannot deliver the same row
- [x] Recovery sweep after worker start and on an interval for rows left by a Redis restart
- [x] HMAC `X-Wacrm-Signature` plus `engage-signature` over the same bytes
- [x] SSRF check and no redirect following, shared with existing webhooks
- [x] Versioned events: `flow.submitted`, `message.queued`, `message.sent`, `message.delivered`, `message.read`, `message.failed`, `sequence.completed`, `sequence.failed`
- [x] Legacy `message.received`, `message.status_updated`, and `conversation.created` stay on the existing single-attempt path
- [x] Manual replay: `POST /api/v1/webhooks/outbox/{id}/replay`
- [ ] Apply the migration to the hosted Supabase project (needs approval)

## Stage B — External messaging API

- [ ] Idempotency-Key persistence and payload mismatch rejection
- [ ] Text, template, buttons, list, image, and supported document sends on `/api/v1`
- [ ] Template list and message status reads
- [ ] Ordered sequence create/status endpoints
- [ ] Server-side customer service window
- [ ] Uncertain Meta responses are not blindly resent

## Stage C — Dynamic campaign registration

- [ ] Remove hardcoded challenges and `BF2027` from reusable Flow logic
- [ ] Engage campaign catalog with Redis cache, timeout, and circuit breaker
- [ ] WhatsApp registration journey through pending, not false success
- [ ] Register another challenge, with Engage-side duplicate prevention
- [ ] Interactive list limits and pagination

## Stage D — Message sequence engine

- [ ] One API request submits the four registration messages
- [ ] Independent message statuses, ordered dispatch, retry only failed steps
- [ ] Template parameter checks
- [ ] Original PNG preserved; WhatsApp preview plus a secure download URL
- [ ] Provider-aware rate limits and per-recipient concurrency

## Stage E — Integration dashboard

- [ ] Connection, credentials, mappings, subscriptions, test, and rotation
- [ ] Delivery, queue, and latency monitoring
- [ ] Search, history, retry, replay, sanitized errors
- [ ] No secrets in logs or API responses

## Stage F — Database and security

- [ ] Confirm new tables are only where existing ones cannot carry the data
- [ ] Tenant filters on every service-role query
- [ ] Cross-account tests
- [ ] Retention and audit coverage for the new tables

## Stage G — Engage OS handover

- [ ] API reference, webhook events, Flow integration, sequences, security, deployment, test report
- [ ] OpenAPI, Postman, TypeScript client, NestJS adapter, HMAC example
- [ ] Contracts match the implemented routes

## Stage H — Performance and testing

- [ ] Mocked-provider load test with p50, p95, p99, throughput, queue lag, and failure rate
- [ ] Crash, replay, downtime, window, template, PNG, and PostBus regression cases
- [ ] No performance claim without the measured report
