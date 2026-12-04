import { NextResponse } from 'next/server'

import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { isPlatformAdminUser } from '@/lib/auth/platform-flag'
import { loadQueueOperationsHealth } from '@/lib/queue/queue-health'

/**
 * Queue health is deployment-wide (BullMQ queues are shared by every
 * tenant). Merchant admins only see whether the learning workers are
 * alive; per-queue job counts — which reflect other tenants' traffic —
 * are reserved for platform admins.
 */
export async function GET() {
  try {
    const { accountId, supabase } = await requireRole('admin')
    const {
      data: { user },
    } = await supabase.auth.getUser()
    const platformAdmin = isPlatformAdminUser(user)
    const operations = await loadQueueOperationsHealth()
    return NextResponse.json(
      {
        account_id: accountId,
        ...operations,
        worker_heartbeats: operations.worker_heartbeats.map((heartbeat) => ({
          group: heartbeat.group,
          queue_names: platformAdmin ? heartbeat.queue_names : [],
          age_seconds: heartbeat.age_seconds,
          healthy: heartbeat.healthy,
        })),
        queues: platformAdmin ? operations.queues : [],
        queue_detail_visible: platformAdmin,
      },
      { headers: { 'Cache-Control': 'private, no-store' } },
    )
  } catch (error) {
    return toErrorResponse(error)
  }
}
