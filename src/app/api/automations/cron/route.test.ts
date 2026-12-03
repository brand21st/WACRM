import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const drainDueConversationFollowUps = vi.fn()
const resumePendingExecution = vi.fn()
const from = vi.fn()

vi.mock('@/lib/automations/admin-client', () => ({
  supabaseAdmin: () => ({ from }),
}))

vi.mock('@/lib/ai/follow-up', () => ({
  drainDueConversationFollowUps: (...args: unknown[]) =>
    drainDueConversationFollowUps(...args),
}))

const drainDueAddressReminders = vi.fn()
vi.mock('@/lib/orders/reminders', () => ({
  drainDueAddressReminders: (...args: unknown[]) => drainDueAddressReminders(...args),
}))

vi.mock('@/lib/orders/fulfillment', () => ({
  runOrderFulfillment: vi.fn(async () => ({ enqueued: 1, ran: 1, polled: 0 })),
}))
vi.mock('@/lib/orders/confirm', () => ({
  whatsappOrderMessenger: () => ({}),
}))

vi.mock('@/lib/automations/engine', () => ({
  resumePendingExecution: (...args: unknown[]) => resumePendingExecution(...args),
}))

import { GET } from './route'

const ORIGINAL = process.env.AUTOMATION_CRON_SECRET

function pendingQuery(result: { data: unknown[] | null; error: unknown }) {
  return {
    select: () => ({
      eq: () => ({
        lte: () => ({
          order: () => ({
            limit: () => Promise.resolve(result),
          }),
        }),
      }),
    }),
  }
}

beforeEach(() => {
  drainDueConversationFollowUps.mockResolvedValue({ processed: 1 })
  drainDueAddressReminders.mockResolvedValue({ due: 2, sent: 2, cancelled: 0, failed: 0 })
  resumePendingExecution.mockResolvedValue(undefined)
  from.mockReturnValue(pendingQuery({ data: [], error: null }))
})

afterEach(() => {
  if (ORIGINAL === undefined) delete process.env.AUTOMATION_CRON_SECRET
  else process.env.AUTOMATION_CRON_SECRET = ORIGINAL
})

describe('GET /api/automations/cron', () => {
  it('returns 503 when the cron secret is not configured', async () => {
    delete process.env.AUTOMATION_CRON_SECRET
    const res = await GET(new Request('https://app.test/api/automations/cron'))
    expect(res.status).toBe(503)
    expect(drainDueConversationFollowUps).not.toHaveBeenCalled()
  })

  it('drains due follow-ups even when no automation waits are due', async () => {
    process.env.AUTOMATION_CRON_SECRET = 'expected-secret'
    const res = await GET(
      new Request('https://app.test/api/automations/cron', {
        headers: { 'x-cron-secret': 'expected-secret' },
      }),
    )
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      processed: 0,
      followUps: 1,
      orderReminders: 2,
      orderFulfillment: { enqueued: 1, ran: 1, polled: 0 },
    })
    expect(drainDueAddressReminders).toHaveBeenCalled()
    expect(drainDueConversationFollowUps).toHaveBeenCalled()
    expect(resumePendingExecution).not.toHaveBeenCalled()
  })
})
