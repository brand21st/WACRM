import { beforeEach, describe, expect, it, vi } from 'vitest'

const requestSmbAppData = vi.fn()
vi.mock('@/lib/whatsapp/meta-api', () => ({
  requestSmbAppData: (...args: unknown[]) => requestSmbAppData(...args),
}))

import {
  COEXISTENCE_SYNC_WINDOW_MS,
  coexistenceSyncWindowOpen,
  startCoexistenceSync,
} from './sync'
import { createFakeDb, opArgs } from './test-db'

const NOW = Date.parse('2026-11-30T10:00:00Z')
const ONBOARDED = new Date(NOW - 60_000).toISOString()

describe('coexistenceSyncWindowOpen', () => {
  it('is open within 24h of onboarding and closed after', () => {
    expect(coexistenceSyncWindowOpen(ONBOARDED, NOW)).toBe(true)
    expect(
      coexistenceSyncWindowOpen(
        new Date(NOW - COEXISTENCE_SYNC_WINDOW_MS - 1).toISOString(),
        NOW,
      ),
    ).toBe(false)
    expect(coexistenceSyncWindowOpen(null, NOW)).toBe(false)
  })
})

describe('startCoexistenceSync', () => {
  beforeEach(() => requestSmbAppData.mockReset())

  it('requests contacts then history and saves both request ids', async () => {
    requestSmbAppData
      .mockResolvedValueOnce({ requestId: 'req-contacts' })
      .mockResolvedValueOnce({ requestId: 'req-history' })
    const { db, calls } = createFakeDb(() => ({}))

    const outcome = await startCoexistenceSync({
      db: db as never,
      accountId: 'acct-1',
      phoneNumberId: 'pn-1',
      accessToken: 'tok',
      row: {
        coexistence_onboarded_at: ONBOARDED,
        contacts_sync_requested_at: null,
        history_sync_requested_at: null,
      },
      now: NOW,
    })

    expect(requestSmbAppData.mock.calls.map((c) => (c[0] as { syncType: string }).syncType)).toEqual([
      'smb_app_state_sync',
      'history',
    ])
    expect(outcome).toMatchObject({
      contactsRequested: true,
      historyRequested: true,
      errors: [],
    })
    const patch = opArgs(calls[0], 'update')?.[0] as Record<string, unknown>
    expect(patch).toMatchObject({
      contacts_sync_request_id: 'req-contacts',
      history_sync_request_id: 'req-history',
      history_sync_status: 'requested',
    })
  })

  it('never re-requests a sync that already went through', async () => {
    requestSmbAppData.mockResolvedValue({ requestId: 'req-history' })
    const { db } = createFakeDb(() => ({}))

    await startCoexistenceSync({
      db: db as never,
      accountId: 'acct-1',
      phoneNumberId: 'pn-1',
      accessToken: 'tok',
      row: {
        coexistence_onboarded_at: ONBOARDED,
        contacts_sync_requested_at: ONBOARDED,
        history_sync_requested_at: null,
      },
      now: NOW,
    })

    expect(requestSmbAppData).toHaveBeenCalledTimes(1)
    expect(requestSmbAppData.mock.calls[0][0]).toMatchObject({ syncType: 'history' })
  })

  it('records a failed history request without blocking contacts', async () => {
    requestSmbAppData
      .mockResolvedValueOnce({ requestId: 'req-contacts' })
      .mockRejectedValueOnce(new Error('boom'))
    const { db, calls } = createFakeDb(() => ({}))

    const outcome = await startCoexistenceSync({
      db: db as never,
      accountId: 'acct-1',
      phoneNumberId: 'pn-1',
      accessToken: 'tok',
      row: {
        coexistence_onboarded_at: ONBOARDED,
        contacts_sync_requested_at: null,
        history_sync_requested_at: null,
      },
      now: NOW,
    })

    expect(outcome.contactsRequested).toBe(true)
    expect(outcome.historyRequested).toBe(false)
    expect(outcome.errors).toEqual(['History sync: boom'])
    const patch = opArgs(calls[0], 'update')?.[0] as Record<string, unknown>
    expect(patch).toMatchObject({
      history_sync_status: 'failed',
      history_sync_error: 'boom',
    })
    expect(patch).not.toHaveProperty('history_sync_requested_at')
  })

  it('does nothing once the 24h window has passed', async () => {
    const { db, calls } = createFakeDb(() => ({}))
    const outcome = await startCoexistenceSync({
      db: db as never,
      accountId: 'acct-1',
      phoneNumberId: 'pn-1',
      accessToken: 'tok',
      row: {
        coexistence_onboarded_at: new Date(
          NOW - COEXISTENCE_SYNC_WINDOW_MS - 1000,
        ).toISOString(),
        contacts_sync_requested_at: null,
        history_sync_requested_at: null,
      },
      now: NOW,
    })
    expect(outcome.windowExpired).toBe(true)
    expect(requestSmbAppData).not.toHaveBeenCalled()
    expect(calls).toHaveLength(0)
  })
})
