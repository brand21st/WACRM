import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  requireRole: vi.fn(),
  loadQueueOperationsHealth: vi.fn(),
}))

vi.mock('@/lib/auth/account', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/auth/account')>()
  return { ...actual, requireRole: mocks.requireRole }
})

vi.mock('@/lib/queue/queue-health', () => ({
  loadQueueOperationsHealth: mocks.loadQueueOperationsHealth,
}))

import { ForbiddenError } from '@/lib/auth/account'
import { GET } from './route'

function contextFor(isPlatformAdmin: boolean) {
  return {
    accountId: 'acct-1',
    userId: 'u1',
    supabase: {
      auth: {
        getUser: vi.fn().mockResolvedValue({
          data: {
            user: {
              id: 'u1',
              app_metadata: isPlatformAdmin ? { is_platform_admin: true } : {},
            },
          },
        }),
      },
    },
  }
}

const HEALTH = {
  available: true,
  scope: 'deployment',
  checked_at: '2026-09-11T00:00:00.000Z',
  worker_heartbeats: [
    {
      group: 'ai',
      queue_names: ['ai-conversation-analyze'],
      last_seen_at: '2026-09-11T00:00:00.000Z',
      age_seconds: 3,
      healthy: true,
    },
  ],
  queues: [
    {
      name: 'ai-conversation-analyze',
      group: 'ai',
      counts: { waiting: 42, active: 1, delayed: 0, failed: 0, completed: 9 },
      oldest_age_seconds: { waiting: 5, active: 1, delayed: null, failed: null },
    },
  ],
}

beforeEach(() => {
  mocks.requireRole.mockReset()
  mocks.loadQueueOperationsHealth.mockReset()
})

describe('GET /api/ai/intelligence/operations', () => {
  it('rejects non-admin callers before reading Redis', async () => {
    mocks.requireRole.mockRejectedValue(new ForbiddenError())

    const response = await GET()

    expect(response.status).toBe(403)
    expect(mocks.loadQueueOperationsHealth).not.toHaveBeenCalled()
  })

  it('hides deployment-wide queue counts from merchant admins', async () => {
    mocks.requireRole.mockResolvedValue(contextFor(false))
    mocks.loadQueueOperationsHealth.mockResolvedValue(HEALTH)

    const response = await GET()
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(body.account_id).toBe('acct-1')
    expect(body.queue_detail_visible).toBe(false)
    expect(body.queues).toEqual([])
    expect(body.worker_heartbeats).toEqual([
      { group: 'ai', queue_names: [], age_seconds: 3, healthy: true },
    ])
    expect(JSON.stringify(body)).not.toMatch(/payload|redis_url|42/i)
  })

  it('shows full queue detail to platform admins', async () => {
    mocks.requireRole.mockResolvedValue(contextFor(true))
    mocks.loadQueueOperationsHealth.mockResolvedValue(HEALTH)

    const response = await GET()
    const body = await response.json()

    expect(body.queue_detail_visible).toBe(true)
    expect(body.queues).toHaveLength(1)
    expect(body.queues[0].counts.waiting).toBe(42)
    expect(body.worker_heartbeats[0].queue_names).toEqual([
      'ai-conversation-analyze',
    ])
  })
})
