import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/ai/admin-client'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { discoverAccountPatterns } from '@/lib/ai/intelligence/discover-patterns'

export async function POST() {
  try {
    const { accountId, userId } = await requireRole('admin')
    const limit = checkRateLimit(
      `ai-discover:${userId}`,
      RATE_LIMITS.adminAction,
    )
    if (!limit.success) return rateLimitResponse(limit)
    const result = await discoverAccountPatterns(supabaseAdmin(), accountId)
    return NextResponse.json({
      wrote: result.wrote,
      stale_updated: result.staleUpdated,
      skipped: result.skipped,
      reason: result.reason ?? null,
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}
