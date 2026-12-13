import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';

vi.mock('@/lib/whatsapp/encryption', () => ({
  decrypt: (value: string) => {
    if (value === 'bad') throw new Error('decrypt');
    return value;
  },
}));

vi.mock('@/lib/webhooks/ssrf', () => ({
  isDeliverableUrl: vi.fn(async () => true),
}));

vi.mock('@/lib/queue/enqueue', () => ({
  enqueueIntegrationOutboxJob: vi.fn(async () => true),
}));

import { enqueueIntegrationOutboxJob } from '@/lib/queue/enqueue';
import { verifySignatureHeader } from '@/lib/webhooks/sign';
import { isDeliverableUrl } from '@/lib/webhooks/ssrf';
import { processIntegrationOutboxJob, type OutboxRow } from './process';

const NOW = Date.parse('2026-12-13T04:00:00.000Z');

function row(overrides: Partial<OutboxRow> = {}): OutboxRow {
  return {
    id: 'evt-1',
    account_id: 'acct-1',
    integration_id: 'hook-1',
    endpoint_kind: 'webhook_endpoint',
    endpoint_id: 'hook-1',
    event_type: 'flow.submitted',
    schema_version: 1,
    occurred_at: '2026-12-13T03:00:00.000Z',
    payload: { provider_event_id: 'run-1' },
    attempt_count: 1,
    max_attempts: 8,
    ...overrides,
  };
}

function db(options: {
  claimed?: OutboxRow | null;
  endpoint?: Record<string, unknown> | null;
}) {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const client = {
    rpc: async (name: string, args: Record<string, unknown>) => {
      calls.push({ name, args });
      if (name === 'claim_integration_outbox') {
        return { data: options.claimed ? [options.claimed] : [], error: null };
      }
      return { data: null, error: null };
    },
    from: (table: string) => {
      const builder = {
        select: () => builder,
        eq: () => builder,
        update: () => builder,
        maybeSingle: async () => ({
          data: table === 'webhook_endpoints' || table === 'engage_connections'
            ? (options.endpoint ?? null)
            : null,
          error: null,
        }),
      };
      return builder;
    },
  };
  return { client: client as unknown as SupabaseClient, calls };
}

beforeEach(() => {
  vi.mocked(isDeliverableUrl).mockResolvedValue(true);
  vi.mocked(enqueueIntegrationOutboxJob).mockClear();
});

describe('processIntegrationOutboxJob', () => {
  it('signs the stored event id and does not follow redirects', async () => {
    const fetchImpl = vi.fn(async () => new Response('ok', { status: 200 }));
    const { client, calls } = db({
      claimed: row(),
      endpoint: { url: 'https://engage.example/hook', secret: 'topsecret-value-1', is_active: true },
    });

    const outcome = await processIntegrationOutboxJob('evt-1', {
      db: client,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      now: () => NOW,
      random: () => 0,
    });

    expect(outcome).toBe('delivered');
    const [, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(init.redirect).toBe('manual');
    const headers = init.headers as Record<string, string>;
    expect(headers['engage-signature']).toBe(headers['X-Wacrm-Signature']);
    expect(
      verifySignatureHeader(
        headers['X-Wacrm-Signature'],
        String(init.body),
        'topsecret-value-1',
        Math.floor(NOW / 1000)
      )
    ).toBe(true);
    expect(JSON.parse(String(init.body)).id).toBe('evt-1');
    expect(calls.some((call) => call.name === 'complete_integration_outbox')).toBe(true);
    expect(enqueueIntegrationOutboxJob).not.toHaveBeenCalled();
  });

  it('schedules a jittered retry and dead-letters at the attempt limit', async () => {
    const fetchImpl = vi.fn(async () => new Response('no', { status: 503 }));
    const retry = db({
      claimed: row({ attempt_count: 2 }),
      endpoint: { url: 'https://engage.example/hook', secret: 's', is_active: true },
    });
    await processIntegrationOutboxJob('evt-1', {
      db: retry.client,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      now: () => NOW,
      random: () => 1,
    });
    const retryCall = retry.calls.find((call) => call.name === 'fail_integration_outbox');
    expect(retryCall?.args.p_dead).toBe(false);
    expect(enqueueIntegrationOutboxJob).toHaveBeenCalledWith('evt-1', 'a2', 30_000);

    vi.mocked(enqueueIntegrationOutboxJob).mockClear();
    const dead = db({
      claimed: row({ attempt_count: 8 }),
      endpoint: { url: 'https://engage.example/hook', secret: 's', is_active: true },
    });
    const outcome = await processIntegrationOutboxJob('evt-1', {
      db: dead.client,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      now: () => NOW,
      random: () => 1,
    });
    expect(outcome).toBe('dead');
    expect(
      dead.calls.find((call) => call.name === 'fail_integration_outbox')?.args.p_dead
    ).toBe(true);
    expect(enqueueIntegrationOutboxJob).not.toHaveBeenCalled();
  });

  it('does not resend when the claim loses a race', async () => {
    const fetchImpl = vi.fn();
    const { client } = db({ claimed: null });
    const outcome = await processIntegrationOutboxJob('evt-1', {
      db: client,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(outcome).toBe('skipped');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('treats a private URL and a 409 as terminal outcomes', async () => {
    vi.mocked(isDeliverableUrl).mockResolvedValue(false);
    const blocked = db({
      claimed: row(),
      endpoint: { url: 'http://127.0.0.1/hook', secret: 's', is_active: true },
    });
    expect(
      await processIntegrationOutboxJob('evt-1', {
        db: blocked.client,
        fetchImpl: vi.fn() as unknown as typeof fetch,
      })
    ).toBe('dead');

    vi.mocked(isDeliverableUrl).mockResolvedValue(true);
    const duplicate = db({
      claimed: row(),
      endpoint: { url: 'https://engage.example/hook', secret: 's', is_active: true },
    });
    const outcome = await processIntegrationOutboxJob('evt-1', {
      db: duplicate.client,
      fetchImpl: (async () => new Response('dup', { status: 409 })) as unknown as typeof fetch,
    });
    expect(outcome).toBe('delivered');
  });
});
