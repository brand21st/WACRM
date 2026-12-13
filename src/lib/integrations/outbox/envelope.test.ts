import { describe, expect, it } from 'vitest';

import { verifySignatureHeader } from '@/lib/webhooks/sign';
import {
  buildIntegrationEventBody,
  INTEGRATION_EVENT_SCHEMA_VERSION,
  signIntegrationEvent,
} from './envelope';
import { messageStatusEvent } from './status';
import {
  INTEGRATION_OUTBOX_EVENTS,
  WEBHOOK_EVENTS,
} from '@/lib/webhooks/events';

describe('integration event envelope', () => {
  it('signs a versioned body that keeps a stable event id', () => {
    const body = buildIntegrationEventBody({
      id: 'evt-1',
      event: 'flow.submitted',
      schema_version: INTEGRATION_EVENT_SCHEMA_VERSION,
      occurred_at: '2026-12-13T03:30:00.000Z',
      account_id: 'acct-1',
      integration_id: 'int-1',
      data: { provider_event_id: 'run-1' },
    });
    const signed = signIntegrationEvent(body, 'topsecret-value-1', 1_700_000_000);
    expect(verifySignatureHeader(signed, body, 'topsecret-value-1', 1_700_000_100)).toBe(
      true
    );
    expect(JSON.parse(body)).toEqual({
      id: 'evt-1',
      event: 'flow.submitted',
      schema_version: 1,
      occurred_at: '2026-12-13T03:30:00.000Z',
      account_id: 'acct-1',
      integration_id: 'int-1',
      data: { provider_event_id: 'run-1' },
    });
  });

  it('keeps the legacy partner events and adds the versioned ones', () => {
    expect(WEBHOOK_EVENTS).toEqual(
      expect.arrayContaining([
        'message.received',
        'message.status_updated',
        'conversation.created',
        ...INTEGRATION_OUTBOX_EVENTS,
      ])
    );
    expect(messageStatusEvent('delivered')).toBe('message.delivered');
    expect(messageStatusEvent('queued')).toBe('message.queued');
    expect(messageStatusEvent('played')).toBeNull();
  });
});
