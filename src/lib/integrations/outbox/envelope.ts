import { buildSignatureHeader } from '@/lib/webhooks/sign';

export const INTEGRATION_EVENT_SCHEMA_VERSION = 1;

export interface IntegrationEventEnvelope {
  id: string;
  event: string;
  schema_version: number;
  occurred_at: string;
  account_id: string;
  integration_id: string;
  data: unknown;
}

export function stableTimestamp(value: string): string {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return parsed.toISOString();
}

/** Canonical bytes that HMAC covers. Key order is part of the contract. */
export function buildIntegrationEventBody(
  event: IntegrationEventEnvelope
): string {
  return JSON.stringify({
    id: event.id,
    event: event.event,
    schema_version: event.schema_version,
    occurred_at: stableTimestamp(event.occurred_at),
    account_id: event.account_id,
    integration_id: event.integration_id,
    data: event.data,
  });
}

export function signIntegrationEvent(
  rawBody: string,
  secret: string,
  timestampSeconds: number
): string {
  return buildSignatureHeader(rawBody, secret, timestampSeconds);
}
