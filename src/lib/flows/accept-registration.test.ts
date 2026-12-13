import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';

vi.mock('@/lib/queue/enqueue', () => ({
  enqueueIntegrationOutboxJob: vi.fn(async () => true),
}));

import { enqueueIntegrationOutboxJob } from '@/lib/queue/enqueue';
import { acceptTalentRegistration } from './accept-registration';

function db(options: { engageId?: string | null; hooks?: Array<{ id: string }> }) {
  const rpc = vi.fn(async () => ({
    data: { submission_id: 'sub-1', outbox_ids: ['evt-1'] },
    error: null,
  }));
  const client = {
    rpc,
    from(table: string) {
      if (table === 'engage_connections') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: options.engageId ? { id: options.engageId } : null,
                error: null,
              }),
            }),
          }),
        };
      }
      return {
        select: () => ({
          eq: () => ({
            eq: () => ({
              contains: async () => ({ data: options.hooks ?? [], error: null }),
            }),
          }),
        }),
      };
    },
  };
  return { client: client as unknown as SupabaseClient, rpc };
}

beforeEach(() => {
  vi.mocked(enqueueIntegrationOutboxJob).mockClear();
  vi.stubGlobal('fetch', vi.fn(() => {
    throw new Error('registration must not POST during acceptance');
  }));
});

describe('acceptTalentRegistration', () => {
  it('persists the submission before any HTTP delivery', async () => {
    const { client, rpc } = db({ engageId: 'eng-1' });
    const accepted = await acceptTalentRegistration(client, {
      accountId: 'acct-1',
      flowRunId: 'run-1',
      nodeKey: 'submit',
      idempotencyKey: 'flow.submitted:run-1:submit',
      occurredAt: '2026-12-13T04:00:00.000Z',
      data: { provider_event_id: 'run-1' },
    });
    expect(accepted).toEqual({ submissionId: 'sub-1', outboxIds: ['evt-1'] });
    expect(rpc).toHaveBeenCalledWith(
      'accept_integration_flow_submission',
      expect.objectContaining({
        p_account_id: 'acct-1',
        p_idempotency_key: 'flow.submitted:run-1:submit',
        p_targets: [
          {
            integration_id: 'eng-1',
            endpoint_kind: 'engage_connection',
            endpoint_id: 'eng-1',
          },
        ],
      })
    );
    expect(enqueueIntegrationOutboxJob).toHaveBeenCalledWith('evt-1', 'a0');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('fails closed when nobody is subscribed to the submission', async () => {
    const { client, rpc } = db({ engageId: null, hooks: [] });
    await expect(
      acceptTalentRegistration(client, {
        accountId: 'acct-1',
        flowRunId: 'run-1',
        nodeKey: 'submit',
        idempotencyKey: 'flow.submitted:run-1:submit',
        occurredAt: '2026-12-13T04:00:00.000Z',
        data: {},
      })
    ).rejects.toThrow('engage_connection_missing');
    expect(rpc).not.toHaveBeenCalled();
  });
});
