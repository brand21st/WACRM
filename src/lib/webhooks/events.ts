// ============================================================
// Outbound webhook event vocabulary — pure, no I/O.
//
// An endpoint subscribes to one or more of these. Adding an event is
// one entry here plus a publisher at the source. Legacy events use
// `dispatchWebhookEvent`. Versioned integration events use the outbox.
// The DB stores subscriptions as a free `text[]`, so no migration is
// needed — same model as API scopes.
// ============================================================

/**
 * Versioned events delivered through the transactional outbox.
 * Legacy partner events stay on the synchronous webhook path
 * so existing PostBus subscriptions keep their current payload.
 */
export const INTEGRATION_OUTBOX_EVENTS = [
  'flow.submitted',
  'message.queued',
  'message.sent',
  'message.delivered',
  'message.read',
  'message.failed',
  'sequence.completed',
  'sequence.failed',
] as const;

export type IntegrationOutboxEvent = (typeof INTEGRATION_OUTBOX_EVENTS)[number];

export const WEBHOOK_EVENTS = [
  'message.received', // an inbound WhatsApp message landed
  'message.status_updated', // a sent message advanced (sent/delivered/read)
  'conversation.created', // a new conversation was opened for a contact
  ...INTEGRATION_OUTBOX_EVENTS,
] as const;

export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

/** Human-readable descriptions (surfaced in docs / a future UI). */
export const WEBHOOK_EVENT_DESCRIPTIONS: Record<WebhookEvent, string> = {
  'message.received': 'An inbound message was received from a contact',
  'message.status_updated':
    'A message you sent changed delivery status (sent/delivered/read/failed)',
  'conversation.created': 'A new conversation was opened',
  'flow.submitted':
    'A WhatsApp Flow submission was accepted and queued for delivery',
  'message.queued': 'An outbound message was accepted into the send queue',
  'message.sent': 'Meta accepted an outbound message',
  'message.delivered': 'An outbound message was delivered',
  'message.read': 'An outbound message was read',
  'message.failed': 'An outbound message failed',
  'sequence.completed': 'Every message in a sequence reached a terminal success',
  'sequence.failed': 'A message sequence stopped because a step failed permanently',
};

export function isIntegrationOutboxEvent(
  value: unknown
): value is IntegrationOutboxEvent {
  return (
    typeof value === 'string' &&
    (INTEGRATION_OUTBOX_EVENTS as readonly string[]).includes(value)
  );
}

/** Type-narrow an unknown value into a valid `WebhookEvent`. */
export function isWebhookEvent(value: unknown): value is WebhookEvent {
  return (
    typeof value === 'string' &&
    (WEBHOOK_EVENTS as readonly string[]).includes(value)
  );
}

/**
 * Validate + de-duplicate a caller-supplied event list. Returns the
 * cleaned list, or `null` if any entry is unknown (callers turn that
 * into a 400). An empty list is rejected as `null` too — an endpoint
 * subscribed to nothing is almost certainly a mistake.
 */
export function normalizeEvents(input: unknown): WebhookEvent[] | null {
  if (!Array.isArray(input) || input.length === 0) return null;
  const out: WebhookEvent[] = [];
  for (const entry of input) {
    if (!isWebhookEvent(entry)) return null;
    if (!out.includes(entry)) out.push(entry);
  }
  return out;
}
